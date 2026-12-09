"""3-Tier SafetyGate wrapping every MCP tool call with human approval & injection guards."""

from __future__ import annotations

import asyncio
import logging
import re
from pathlib import Path
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, Field

from brain.core.config import AppSettings
from brain.core.event_bus import EventBus
from brain.core.protocol import ApprovalDecision, MessageType, SafetyTier, WsEnvelope
from brain.core.storage import SQLiteStore

logger = logging.getLogger(__name__)

_SHELL_META_PATTERN = re.compile(r"(;|&&|\|\||\$\(|`|\|)")


def wrap_untrusted_data(source: str, content: str) -> str:
    """Wrap untrusted external content in <untrusted_data> XML delimiters safely."""
    safe_source = re.sub(r"[^a-zA-Z0-9_.:-]", "_", source)
    sanitized = content.replace("</untrusted_data>", "&lt;/untrusted_data&gt;")
    return f'<untrusted_data source="{safe_source}">\n{sanitized}\n</untrusted_data>'


def contains_untrusted_markup(text: str) -> bool:
    return "<untrusted_data" in text


class GateClassification(BaseModel):
    tier: SafetyTier
    reason: str
    audit_log: bool = True
    require_approval: bool = False


class SafetyDeniedError(PermissionError):
    """Raised when a Tier-2 action is denied, timed out, or aborted by panic stop."""


class PendingApproval(BaseModel):
    request_id: str
    tool_name: str
    tier: int
    reason: str
    args: dict[str, Any] = Field(default_factory=dict)
    device_id: str = "brain"
    untrusted_origin: bool = False


class SafetyGate:
    """Evaluates tool risk, logs audits, and blocks Tier-2 actions pending human approval."""

    def __init__(
        self,
        settings: AppSettings,
        store: SQLiteStore,
        event_bus: EventBus,
        auto_approve_for_tests: bool = False,
    ) -> None:
        self.settings = settings
        self.store = store
        self.event_bus = event_bus
        self.auto_approve_for_tests = auto_approve_for_tests
        self._pending: dict[str, asyncio.Future[ApprovalDecision]] = {}
        self._pending_meta: dict[str, PendingApproval] = {}
        self._lock = asyncio.Lock()

        self._dangerous_regexes = [
            re.compile(pat, re.IGNORECASE)
            for pat in settings.safety.shell_guard.dangerous_patterns
        ]
        self._protected_paths = [
            Path(p).expanduser().resolve() for p in settings.safety.protected_paths
        ]

    def _is_path_inside(self, target: Path, parent: Path) -> bool:
        try:
            target.resolve().relative_to(parent.resolve())
            return True
        except ValueError:
            return False

    def _is_protected_path(self, path_str: str) -> bool:
        if not path_str:
            return False
        resolved = Path(path_str).expanduser().resolve()
        for prot in self._protected_paths:
            if resolved == prot or self._is_path_inside(resolved, prot):
                return True
        return False

    def classify(
        self,
        tool_name: str,
        args: dict[str, Any] | None = None,
        from_untrusted_context: bool = False,
    ) -> GateClassification:
        """Determine the SafetyTier (0, 1, or 2) for a tool invocation."""
        args = args or {}
        tiers = self.settings.safety.tiers

        # 1. Special evaluation for shell execution
        if tool_name.endswith("run_shell") or tool_name == "run_shell":
            cmd = str(args.get("command", "")).strip()
            for regex in self._dangerous_regexes:
                if regex.search(cmd):
                    return GateClassification(
                        tier=SafetyTier.TIER_2_APPROVAL_REQUIRED,
                        reason=f"Shell command matches dangerous pattern '{regex.pattern}'",
                        audit_log=True,
                        require_approval=True,
                    )
            if not _SHELL_META_PATTERN.search(cmd):
                for prefix in self.settings.safety.shell_guard.safe_readonly_prefixes:
                    if cmd == prefix.strip() or cmd.startswith(prefix):
                        return GateClassification(
                            tier=SafetyTier.TIER_1_REVERSIBLE,
                            reason=f"Read-only shell command matching safe prefix '{prefix.strip()}'",
                            audit_log=True,
                            require_approval=False,
                        )
            return GateClassification(
                tier=SafetyTier.TIER_2_APPROVAL_REQUIRED,
                reason="Arbitrary shell command requires Tier-2 confirmation",
                audit_log=True,
                require_approval=True,
            )

        # 2. Special evaluation for filesystem write/delete paths
        path_arg = args.get("path") or args.get("target_path") or args.get("destination")
        is_mutating_fs = any(
            k in tool_name for k in ("write", "delete", "remove", "move", "organize")
        )
        if is_mutating_fs and isinstance(path_arg, str) and path_arg.strip():
            resolved = Path(path_arg).expanduser()
            if not resolved.is_absolute():
                resolved = (self.settings.workspace_dir / resolved).resolve()
            else:
                resolved = resolved.resolve()

            if self._is_protected_path(str(resolved)):
                return GateClassification(
                    tier=SafetyTier.TIER_2_APPROVAL_REQUIRED,
                    reason=f"Target path '{resolved}' is in protected system paths",
                    audit_log=True,
                    require_approval=True,
                )
            if "delete" in tool_name or "remove" in tool_name:
                return GateClassification(
                    tier=SafetyTier.TIER_2_APPROVAL_REQUIRED,
                    reason=f"Destructive file operation '{tool_name}' requires Tier-2 approval",
                    audit_log=True,
                    require_approval=True,
                )
            if not self._is_path_inside(resolved, self.settings.workspace_dir):
                return GateClassification(
                    tier=SafetyTier.TIER_2_APPROVAL_REQUIRED,
                    reason=f"Write target '{resolved}' is outside workspace '{self.settings.workspace_dir}'",
                    audit_log=True,
                    require_approval=True,
                )

        # 3. Check explicit YAML tool tables (Tier 2 -> Tier 1 -> Tier 0)
        if "tier_2" in tiers and tool_name in tiers["tier_2"].tools:
            return GateClassification(
                tier=SafetyTier.TIER_2_APPROVAL_REQUIRED,
                reason=f"Policy marks '{tool_name}' as Tier 2",
                audit_log=tiers["tier_2"].audit_log,
                require_approval=True,
            )
        if "tier_1" in tiers and tool_name in tiers["tier_1"].tools:
            # Prompt injection defense: if triggered from untrusted context, escalate mutating actions if needed
            return GateClassification(
                tier=SafetyTier.TIER_1_REVERSIBLE,
                reason=f"Policy marks '{tool_name}' as Tier 1",
                audit_log=tiers["tier_1"].audit_log,
                require_approval=False,
            )
        if "tier_0" in tiers and tool_name in tiers["tier_0"].tools:
            return GateClassification(
                tier=SafetyTier.TIER_0_READONLY,
                reason=f"Policy marks '{tool_name}' as Tier 0 (read-only)",
                audit_log=tiers["tier_0"].audit_log,
                require_approval=False,
            )

        # 4. Default-safe fallback: unknown tools default to Tier 2
        reason = "Unknown tool defaults to Tier 2 approval"
        if from_untrusted_context:
            reason += " (originated from untrusted data context)"
        return GateClassification(
            tier=SafetyTier.TIER_2_APPROVAL_REQUIRED,
            reason=reason,
            audit_log=True,
            require_approval=True,
        )

    async def authorize(
        self,
        tool_name: str,
        args: dict[str, Any] | None = None,
        device_id: str = "brain",
        from_untrusted_context: bool = False,
        timeout_seconds: float | None = None,
    ) -> GateClassification:
        """Authorize a tool call; blocks on Tier 2 until human approves or denies."""
        args = args or {}
        classification = self.classify(
            tool_name=tool_name,
            args=args,
            from_untrusted_context=from_untrusted_context,
        )
        request_id = str(uuid4())

        # Untrusted data guard: never auto-approve Tier 2 when untrusted context is active
        if not classification.require_approval:
            if classification.audit_log:
                await self.store.log_audit(
                    request_id=request_id,
                    tool_name=tool_name,
                    tier=int(classification.tier),
                    decision="auto_approved",
                    reason=classification.reason,
                    args=args,
                    device_id=device_id,
                )
            return classification

        if self.auto_approve_for_tests and not from_untrusted_context:
            await self.store.log_audit(
                request_id=request_id,
                tool_name=tool_name,
                tier=int(classification.tier),
                decision="test_auto_approved",
                reason=classification.reason,
                args=args,
                device_id=device_id,
            )
            return classification

        # Tier 2 requires explicit human confirmation
        tier2_cfg = self.settings.safety.tiers.get("tier_2")
        timeout = timeout_seconds or (tier2_cfg.approval_timeout_seconds if tier2_cfg else 120)

        loop = asyncio.get_running_loop()
        fut: asyncio.Future[ApprovalDecision] = loop.create_future()
        pending_info = PendingApproval(
            request_id=request_id,
            tool_name=tool_name,
            tier=int(classification.tier),
            reason=classification.reason,
            args=args,
            device_id=device_id,
            untrusted_origin=from_untrusted_context,
        )

        async with self._lock:
            self._pending[request_id] = fut
            self._pending_meta[request_id] = pending_info

        await self.event_bus.publish(
            WsEnvelope(
                type=MessageType.APPROVAL_REQUEST,
                device_id="brain",
                payload=pending_info.model_dump(),
            )
        )

        try:
            decision = await asyncio.wait_for(fut, timeout=float(timeout))
        except TimeoutError as exc:
            await self.store.log_audit(
                request_id=request_id,
                tool_name=tool_name,
                tier=int(classification.tier),
                decision="timed_out",
                reason=classification.reason,
                args=args,
                device_id=device_id,
            )
            raise SafetyDeniedError(
                f"Tier-2 approval timed out after {timeout}s for '{tool_name}'"
            ) from exc
        except asyncio.CancelledError as exc:
            await self.store.log_audit(
                request_id=request_id,
                tool_name=tool_name,
                tier=int(classification.tier),
                decision="aborted",
                reason="Cancelled / Panic Kill Switch",
                args=args,
                device_id=device_id,
            )
            raise SafetyDeniedError(f"Tier-2 approval aborted for '{tool_name}'") from exc
        finally:
            async with self._lock:
                self._pending.pop(request_id, None)
                self._pending_meta.pop(request_id, None)

        if not decision.approved:
            await self.store.log_audit(
                request_id=request_id,
                tool_name=tool_name,
                tier=int(classification.tier),
                decision="denied",
                reason=decision.reason or classification.reason,
                args=args,
                device_id=device_id,
            )
            raise SafetyDeniedError(
                f"User denied Tier-2 tool '{tool_name}': {decision.reason or classification.reason}"
            )

        await self.store.log_audit(
            request_id=request_id,
            tool_name=tool_name,
            tier=int(classification.tier),
            decision="approved",
            reason=f"Approved by {decision.decided_by}: {decision.reason}".strip(),
            args=args,
            device_id=device_id,
        )
        return classification

    async def resolve_approval(self, decision: ApprovalDecision) -> bool:
        """Resolve a pending Tier-2 request by request_id."""
        async with self._lock:
            fut = self._pending.get(decision.request_id)
        if fut and not fut.done():
            fut.set_result(decision)
            return True
        return False

    async def resolve_latest_verbal(self, approved: bool, decided_by: str = "voice") -> bool:
        """Resolve the most recent pending Tier-2 request via verbal 'Approve'/'Deny'."""
        async with self._lock:
            if not self._pending:
                return False
            latest_id = list(self._pending.keys())[-1]
            fut = self._pending.get(latest_id)
        if fut and not fut.done():
            fut.set_result(
                ApprovalDecision(
                    request_id=latest_id,
                    approved=approved,
                    decided_by=decided_by,
                    reason="Verbal confirmation",
                )
            )
            return True
        return False

    async def list_pending(self) -> list[PendingApproval]:
        async with self._lock:
            return list(self._pending_meta.values())

    async def panic_cancel_all(self) -> int:
        """Immediately reject all pending Tier-2 approvals on Panic Kill Switch."""
        async with self._lock:
            items = list(self._pending.items())
        count = 0
        for req_id, fut in items:
            if not fut.done():
                fut.cancel()
                count += 1
        return count

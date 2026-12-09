"""Interactive & one-shot CLI client for testing the OpenAgentOS Brain directly."""

from __future__ import annotations

import argparse
import asyncio
import json

from brain.core.config import load_settings
from brain.core.protocol import MessageType, PromptRequest, WsEnvelope
from brain.main import BrainKernel


async def _run_cli(prompt: str | None, auto_approve: bool, mode: str) -> int:
    settings = load_settings()
    kernel = BrainKernel(
        settings=settings,
        mcp_servers_filter=["linux_os_mcp", "scheduler_events_mcp"],
        enable_mdns=False,
    )

    async def _on_event(env: WsEnvelope) -> None:
        if env.type == MessageType.TOOL_EVENT:
            p = env.payload
            if p.get("stage") == "started":
                print(f"  [Tool -> {p.get('tool_name')} (Tier {p.get('tier')})] args={json.dumps(p.get('args'))}")
        elif env.type == MessageType.APPROVAL_REQUEST:
            p = env.payload
            print(f"\n[TIER-2 APPROVAL REQUIRED] {p.get('tool_name')} — {p.get('reason')}")
            print(f"  Args: {p.get('args')}")
            if auto_approve:
                print("  Auto-approving (--yes).")
                await kernel.safety_gate.resolve_latest_verbal(True, decided_by="cli-auto")
            else:
                ans = input("  Approve? [y/N]: ").strip().lower()
                await kernel.safety_gate.resolve_latest_verbal(ans in ("y", "yes"), decided_by="cli-user")

    await kernel.event_bus.subscribe(MessageType.TOOL_EVENT, _on_event)
    await kernel.event_bus.subscribe(MessageType.APPROVAL_REQUEST, _on_event)
    await kernel.start()

    try:
        if prompt:
            resp = await kernel.orchestrator.handle_prompt(
                PromptRequest(text=prompt, source="cli", mode=mode)
            )
            print(f"\n[Loop: {resp.loop_used}] {resp.reply}")
            return 0

        print("OpenAgentOS CLI ready. Type 'exit' to quit.")
        while True:
            try:
                line = input("\nopenagent> ").strip()
            except EOFError:
                break
            if not line or line in ("exit", "quit"):
                break
            resp = await kernel.orchestrator.handle_prompt(
                PromptRequest(text=line, source="cli", mode=mode)
            )
            print(f"\n[{resp.loop_used}] {resp.reply}")
    finally:
        await kernel.stop()
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description="OpenAgentOS Phase 1 CLI Runner")
    parser.add_argument("--prompt", "-p", type=str, default=None, help="One-shot prompt to execute")
    parser.add_argument("--yes", "-y", action="store_true", help="Auto-approve Tier-2 prompts")
    parser.add_argument("--mode", choices=["auto", "fast", "deep"], default="auto")
    args = parser.parse_args()
    raise SystemExit(asyncio.run(_run_cli(args.prompt, args.yes, args.mode)))


if __name__ == "__main__":
    main()

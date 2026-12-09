"""Configuration loader for OpenAgentOS (.env + config/*.yaml|json)."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

import yaml
from dotenv import load_dotenv
from pydantic import BaseModel, Field

ROOT_DIR = Path(__file__).resolve().parents[2]
CONFIG_DIR = ROOT_DIR / "config"

_ENV_VAR_PATTERN = re.compile(r"\$\{([A-Za-z0-9_]+)(?::-([^}]*))?\}")


def _expand_env_vars(value: Any) -> Any:
    """Recursively expand ${VAR:-default} expressions in loaded YAML/JSON dicts."""
    if isinstance(value, str):
        def _replacer(match: re.Match[str]) -> str:
            var_name = match.group(1)
            default = match.group(2) if match.group(2) is not None else ""
            env_val = os.environ.get(var_name)
            return env_val if env_val not in (None, "") else default

        return _ENV_VAR_PATTERN.sub(_replacer, value)
    if isinstance(value, list):
        return [_expand_env_vars(item) for item in value]
    if isinstance(value, dict):
        return {k: _expand_env_vars(v) for k, v in value.items()}
    return value


class ModelSlotConfig(BaseModel):
    model: str
    temperature: float = 0.2
    max_tokens: int = 1024
    num_ctx: int = 4096
    description: str = ""
    fallback_models: list[str] = Field(default_factory=list)


class EmbeddingSlotConfig(BaseModel):
    model: str = "nomic-embed-text"
    dimensions: int = 768
    description: str = ""


class ProviderConfig(BaseModel):
    type: str = "ollama"
    base_url: str = "http://127.0.0.1:11434/v1"
    api_key: str = "ollama"
    timeout_seconds: int = 120


class ModelsConfig(BaseModel):
    hardware_profile: dict[str, Any] = Field(default_factory=dict)
    provider: ProviderConfig = Field(default_factory=ProviderConfig)
    slots: dict[str, ModelSlotConfig | EmbeddingSlotConfig] = Field(default_factory=dict)
    voice: dict[str, Any] = Field(default_factory=dict)


class TierRule(BaseModel):
    name: str
    audit_log: bool = True
    require_approval: bool = False
    approval_timeout_seconds: int = 120
    tools: list[str] = Field(default_factory=list)


class ShellGuardConfig(BaseModel):
    dangerous_patterns: list[str] = Field(default_factory=list)
    safe_readonly_prefixes: list[str] = Field(default_factory=list)


class SafetyPolicyConfig(BaseModel):
    tiers: dict[str, TierRule] = Field(default_factory=dict)
    shell_guard: ShellGuardConfig = Field(default_factory=ShellGuardConfig)
    protected_paths: list[str] = Field(default_factory=list)
    prompt_injection_guard: dict[str, Any] = Field(default_factory=dict)


class McpServerEntry(BaseModel):
    command: str
    args: list[str] = Field(default_factory=list)
    transport: str = "stdio"
    enabled: bool = True
    description: str = ""
    env: dict[str, str] = Field(default_factory=dict)


class AppSettings(BaseModel):
    root_dir: Path = ROOT_DIR
    host: str = "0.0.0.0"
    port: int = 8420
    token: str = "change-me-local-dev-token"
    workspace_dir: Path = ROOT_DIR / "workspace"
    db_path: Path = ROOT_DIR / "data" / "openagent.db"
    chroma_path: Path = ROOT_DIR / "data" / "chroma"
    openai_compat_base_url: str = ""
    openai_compat_api_key: str = ""
    mdns_service_name: str = "openagent-brain"
    voice_default_state: str = "STANDBY"
    models: ModelsConfig = Field(default_factory=ModelsConfig)
    safety: SafetyPolicyConfig = Field(default_factory=SafetyPolicyConfig)
    mcp_servers: dict[str, McpServerEntry] = Field(default_factory=dict)
    ui_themes: dict[str, Any] = Field(default_factory=dict)


def load_settings(env_file: Path | None = None) -> AppSettings:
    """Load environment variables and all config files into AppSettings."""
    target_env = env_file or (ROOT_DIR / ".env")
    if target_env.exists():
        load_dotenv(target_env, override=False)
    elif (ROOT_DIR / ".env.example").exists():
        load_dotenv(ROOT_DIR / ".env.example", override=False)

    models_raw: dict[str, Any] = {}
    models_path = CONFIG_DIR / "models.yaml"
    if models_path.exists():
        models_raw = _expand_env_vars(yaml.safe_load(models_path.read_text(encoding="utf-8")) or {})

    # Parse slots carefully (embedding vs LLM slots)
    parsed_slots: dict[str, ModelSlotConfig | EmbeddingSlotConfig] = {}
    for slot_name, slot_data in (models_raw.get("slots") or {}).items():
        if slot_name == "embedding":
            parsed_slots[slot_name] = EmbeddingSlotConfig(**slot_data)
        else:
            parsed_slots[slot_name] = ModelSlotConfig(**slot_data)
    models_cfg = ModelsConfig(
        hardware_profile=models_raw.get("hardware_profile", {}),
        provider=ProviderConfig(**(models_raw.get("provider") or {})),
        slots=parsed_slots,
        voice=models_raw.get("voice", {}),
    )

    safety_raw: dict[str, Any] = {}
    safety_path = CONFIG_DIR / "safety_policy.yaml"
    if safety_path.exists():
        safety_raw = yaml.safe_load(safety_path.read_text(encoding="utf-8")) or {}
    safety_cfg = SafetyPolicyConfig(**safety_raw)

    mcp_raw: dict[str, Any] = {}
    mcp_path = CONFIG_DIR / "mcp_servers.json"
    if mcp_path.exists():
        mcp_raw = json.loads(mcp_path.read_text(encoding="utf-8"))
    mcp_servers = {
        name: McpServerEntry(**entry)
        for name, entry in (mcp_raw.get("servers") or {}).items()
    }

    themes_raw: dict[str, Any] = {}
    themes_path = CONFIG_DIR / "ui_themes.json"
    if themes_path.exists():
        themes_raw = json.loads(themes_path.read_text(encoding="utf-8"))

    workspace_dir = Path(os.environ.get("OPENAGENT_WORKSPACE", str(ROOT_DIR / "workspace"))).expanduser().resolve()
    db_path = Path(os.environ.get("OPENAGENT_DB_PATH", str(ROOT_DIR / "data" / "openagent.db"))).expanduser().resolve()
    chroma_path = Path(os.environ.get("OPENAGENT_CHROMA_PATH", str(ROOT_DIR / "data" / "chroma"))).expanduser().resolve()

    workspace_dir.mkdir(parents=True, exist_ok=True)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    chroma_path.mkdir(parents=True, exist_ok=True)

    return AppSettings(
        root_dir=ROOT_DIR,
        host=os.environ.get("OPENAGENT_HOST", "0.0.0.0"),
        port=int(os.environ.get("OPENAGENT_PORT", "8420")),
        token=os.environ.get("OPENAGENT_TOKEN", "change-me-local-dev-token"),
        workspace_dir=workspace_dir,
        db_path=db_path,
        chroma_path=chroma_path,
        openai_compat_base_url=os.environ.get("OPENAI_COMPAT_BASE_URL", ""),
        openai_compat_api_key=os.environ.get("OPENAI_COMPAT_API_KEY", ""),
        mdns_service_name=os.environ.get("MDNS_SERVICE_NAME", "openagent-brain"),
        voice_default_state=os.environ.get("VOICE_DEFAULT_STATE", "STANDBY"),
        models=models_cfg,
        safety=safety_cfg,
        mcp_servers=mcp_servers,
        ui_themes=themes_raw,
    )

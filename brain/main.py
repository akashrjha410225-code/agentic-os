"""OpenAgentOS Central Brain Daemon (FastAPI + WebSocket Hub + mDNS + MCP Host)."""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import socket
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import (
    Depends,
    FastAPI,
    Header,
    HTTPException,
    Query,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from zeroconf import ServiceInfo, Zeroconf

from brain.core.config import AppSettings, load_settings
from brain.core.device_registry import DeviceRegistry
from brain.core.event_bus import EventBus
from brain.core.protocol import (
    ApprovalDecision,
    ListenerState,
    MessageType,
    PromptRequest,
    WsEnvelope,
)
from brain.core.session import SessionManager
from brain.core.storage import SQLiteStore
from brain.llm.router import ModelRouter
from brain.mcp_host.manager import McpHost
from brain.memory.engine import MemoryEngine
from brain.orchestrator.coordinator import Orchestrator
from brain.osd import mount as mount_osd
from brain.osd import start as start_osd
from brain.osd import stop as stop_osd
from brain.safety.gate import SafetyGate
from brain.scheduler.engine import SchedulerEngine
from brain.voice.audio_io import AudioDeviceIO
from brain.voice.pipeline import VoicePipeline

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("openagent.brain")


class BrainKernel:
    """Holds all singleton subsystems for the OpenAgentOS Brain daemon."""

    def __init__(
        self,
        settings: AppSettings | None = None,
        mcp_servers_filter: list[str] | None = None,
        enable_mdns: bool = True,
        enable_voice: bool = True,
    ) -> None:
        self.settings = settings or load_settings()
        self.mcp_servers_filter = mcp_servers_filter
        self.enable_mdns = enable_mdns
        self.enable_voice = enable_voice
        self.listener_state = ListenerState(self.settings.voice_default_state)

        self.store = SQLiteStore(self.settings.db_path)
        self.event_bus = EventBus()
        self.device_registry = DeviceRegistry()
        self.router = ModelRouter(self.settings)
        self.safety_gate = SafetyGate(
            settings=self.settings,
            store=self.store,
            event_bus=self.event_bus,
        )
        self.mcp_host = McpHost(
            settings=self.settings,
            safety_gate=self.safety_gate,
            event_bus=self.event_bus,
        )
        self.session_mgr = SessionManager(self.store)
        self.memory_engine = MemoryEngine(
            settings=self.settings,
            store=self.store,
            router=self.router,
        )
        self.orchestrator = Orchestrator(
            router=self.router,
            mcp_host=self.mcp_host,
            safety_gate=self.safety_gate,
            session_mgr=self.session_mgr,
            store=self.store,
            event_bus=self.event_bus,
            memory_engine=self.memory_engine,
        )
        self.scheduler_engine = SchedulerEngine(
            db_path=self.settings.db_path,
            prompt_callback=self.orchestrator.handle_prompt,
        )
        self.voice_pipeline = VoicePipeline(
            settings=self.settings,
            event_bus=self.event_bus,
            prompt_handler=self.orchestrator.handle_prompt,
        )
        self._zeroconf: Zeroconf | None = None
        self._mdns_info: ServiceInfo | None = None
        self._ws_clients: set[WebSocket] = set()

    async def start(self) -> None:
        await self.event_bus.subscribe(None, self._forward_event_to_websockets)
        await self.event_bus.subscribe(MessageType.VOICE_STATE, self._sync_listener_state)
        await self.mcp_host.start(server_names=self.mcp_servers_filter)
        asyncio.create_task(self.orchestrator.warmup())  # non-blocking: first request is never a cold start
        await self.scheduler_engine.start()
        await start_osd(self)
        if self.enable_voice:
            await self.voice_pipeline.start()
        if self.enable_mdns:
            self._start_mdns()
        logger.info(
            "OpenAgentOS Brain started on %s:%s (%d MCP tools loaded)",
            self.settings.host,
            self.settings.port,
            len(self.mcp_host.list_tools()),
        )

    async def stop(self) -> None:
        if self.enable_voice:
            await self.voice_pipeline.stop()
        await stop_osd(self)
        await self.scheduler_engine.stop()
        await self.mcp_host.stop()
        self._stop_mdns()
        self.store.close()
        logger.info("OpenAgentOS Brain stopped cleanly.")

    async def _sync_listener_state(self, envelope: WsEnvelope) -> None:
        state_val = envelope.payload.get("state")
        if state_val:
            try:
                self.listener_state = ListenerState(state_val)
            except ValueError:
                pass

    async def _forward_event_to_websockets(self, envelope: WsEnvelope) -> None:
        if not self._ws_clients:
            return
        payload = envelope.model_dump_json()
        stale: list[WebSocket] = []
        for ws in list(self._ws_clients):
            try:
                await ws.send_text(payload)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self._ws_clients.discard(ws)

    def _start_mdns(self) -> None:
        try:
            hostname = socket.gethostname()
            local_ip = socket.gethostbyname(hostname)
            self._mdns_info = ServiceInfo(
                "_openagent._tcp.local.",
                f"{self.settings.mdns_service_name}._openagent._tcp.local.",
                addresses=[socket.inet_aton(local_ip)],
                port=self.settings.port,
                properties={"version": "0.1.0", "name": "OpenAgentOS Brain"},
            )
            self._zeroconf = Zeroconf()
            self._zeroconf.register_service(self._mdns_info)
            logger.info("mDNS service registered at %s:%s", local_ip, self.settings.port)
        except Exception as exc:
            logger.debug("mDNS registration skipped/unavailable: %s", exc)

    def _stop_mdns(self) -> None:
        if self._zeroconf and self._mdns_info:
            try:
                self._zeroconf.unregister_service(self._mdns_info)
                self._zeroconf.close()
            except Exception:
                pass
        self._zeroconf = None
        self._mdns_info = None


def create_app(kernel: BrainKernel | None = None) -> FastAPI:
    active_kernel = kernel or BrainKernel()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await active_kernel.start()
        try:
            yield
        finally:
            await active_kernel.stop()

    app = FastAPI(
        title="OpenAgentOS Central Brain",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.state.kernel = active_kernel

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def verify_bearer(authorization: str | None = Header(default=None)) -> None:
        expected = f"Bearer {active_kernel.settings.token}"
        if not authorization or not hmac.compare_digest(authorization, expected):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or missing OPENAGENT_TOKEN",
            )

    mount_osd(app, active_kernel, verify_bearer)

    @app.get("/health")
    async def health() -> dict[str, Any]:
        ollama_ok = await active_kernel.router.is_healthy()
        return {
            "status": "ok",
            "ollama_connected": ollama_ok,
            "listener_state": active_kernel.listener_state.value,
            "mcp_tools": len(active_kernel.mcp_host.list_tools()),
        }

    @app.get("/api/status", dependencies=[Depends(verify_bearer)])
    async def get_status() -> dict[str, Any]:
        devices = await active_kernel.device_registry.list_devices()
        models = await active_kernel.router.list_available_models()
        pending = await active_kernel.safety_gate.list_pending()
        return {
            "listener_state": active_kernel.listener_state.value,
            "devices": [d.model_dump() for d in devices],
            "available_models": models,
            "mcp_tools": [t.full_name for t in active_kernel.mcp_host.list_tools()],
            "pending_approvals": [p.model_dump() for p in pending],
        }

    @app.post("/api/prompt", dependencies=[Depends(verify_bearer)])
    async def post_prompt(req: PromptRequest) -> dict[str, Any]:
        resp = await active_kernel.orchestrator.handle_prompt(req)
        return resp.model_dump()

    @app.get("/api/approvals", dependencies=[Depends(verify_bearer)])
    async def list_approvals() -> list[dict[str, Any]]:
        pending = await active_kernel.safety_gate.list_pending()
        return [p.model_dump() for p in pending]

    @app.post("/api/approvals/{request_id}", dependencies=[Depends(verify_bearer)])
    async def decide_approval(request_id: str, decision: ApprovalDecision) -> dict[str, Any]:
        ok = await active_kernel.safety_gate.resolve_approval(
            ApprovalDecision(
                request_id=request_id,
                approved=decision.approved,
                decided_by=decision.decided_by,
                reason=decision.reason,
            )
        )
        if not ok:
            raise HTTPException(status_code=404, detail="Pending approval not found")
        return {"status": "resolved", "request_id": request_id, "approved": decision.approved}

    @app.get("/api/tasks", dependencies=[Depends(verify_bearer)])
    async def list_tasks(limit: int = 30) -> list[dict[str, Any]]:
        return await active_kernel.store.list_tasks(limit=limit)

    @app.get("/api/audit", dependencies=[Depends(verify_bearer)])
    async def list_audit(limit: int = 50) -> list[dict[str, Any]]:
        return await active_kernel.store.get_audit_logs(limit=limit)

    @app.get("/api/skills", dependencies=[Depends(verify_bearer)])
    async def list_skills() -> list[dict[str, Any]]:
        return await active_kernel.store.list_skills()

    @app.post("/api/memory", dependencies=[Depends(verify_bearer)])
    async def add_memory(body: dict[str, Any]) -> dict[str, Any]:
        mem_id = await active_kernel.memory_engine.add_memory(
            text=str(body.get("text", "")),
            user_id=str(body.get("user_id", "default")),
            category=str(body.get("category", "preference")),
        )
        return {"id": mem_id, "status": "stored"}

    @app.get("/api/memory/search", dependencies=[Depends(verify_bearer)])
    async def search_memory(q: str, user_id: str = "default", limit: int = 5) -> list[dict[str, Any]]:
        return await active_kernel.memory_engine.search_memories(query=q, user_id=user_id, limit=limit)

    @app.get("/api/themes", dependencies=[Depends(verify_bearer)])
    async def get_themes() -> dict[str, Any]:
        return active_kernel.settings.ui_themes

    @app.get("/api/telemetry", dependencies=[Depends(verify_bearer)])
    async def get_telemetry() -> dict[str, Any]:
        import psutil

        vm = psutil.virtual_memory()
        disk = psutil.disk_usage(str(active_kernel.settings.workspace_dir))
        batt = psutil.sensors_battery()
        return {
            "cpu_percent": psutil.cpu_percent(interval=0.05),
            "cpu_cores": psutil.cpu_count(logical=True),
            "ram_used_gb": round(vm.used / (1024**3), 2),
            "ram_total_gb": round(vm.total / (1024**3), 2),
            "ram_percent": vm.percent,
            "disk_free_gb": round(disk.free / (1024**3), 2),
            "disk_percent": disk.percent,
            "battery_percent": round(batt.percent, 1) if batt else None,
            "battery_plugged": bool(batt.power_plugged) if batt else None,
        }

    @app.get("/api/workspace/files", dependencies=[Depends(verify_bearer)])
    async def list_workspace_files(subpath: str = "") -> dict[str, Any]:
        base = active_kernel.settings.workspace_dir
        target = (base / subpath).resolve()
        try:
            target.relative_to(base)
        except ValueError as exc:
            raise HTTPException(status_code=403, detail="Path outside workspace") from exc
        if not target.exists() or not target.is_dir():
            return {"path": str(target), "entries": []}
        entries = [
            {
                "name": item.name,
                "type": "dir" if item.is_dir() else "file",
                "size": item.stat().st_size if item.is_file() else 0,
            }
            for item in sorted(target.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower()))
        ]
        return {"path": str(target), "entries": entries[:100]}

    @app.get("/api/workspace/read", dependencies=[Depends(verify_bearer)])
    async def read_workspace_file(path: str) -> dict[str, Any]:
        base = active_kernel.settings.workspace_dir
        target = (base / path).resolve()
        try:
            target.relative_to(base)
        except ValueError as exc:
            raise HTTPException(status_code=403, detail="Path outside workspace") from exc
        if not target.exists() or target.is_dir():
            raise HTTPException(status_code=404, detail="File not found")
        return {"path": path, "content": target.read_bytes()[:131072].decode("utf-8", errors="replace")}

    @app.post("/api/workspace/write", dependencies=[Depends(verify_bearer)])
    async def write_workspace_file_api(body: dict[str, Any]) -> dict[str, Any]:
        path = str(body.get("path", "")).strip()
        content = str(body.get("content", ""))
        if not path:
            raise HTTPException(status_code=400, detail="Missing path")
        res = await active_kernel.mcp_host.call_tool(
            "linux_os_mcp.write_workspace_file",
            {"path": path, "content": content},
            device_id="laptop-desktop",
        )
        return res

    @app.post("/api/workspace/mkdir", dependencies=[Depends(verify_bearer)])
    async def mkdir_workspace(body: dict[str, Any]) -> dict[str, Any]:
        subpath = str(body.get("path", "")).strip()
        if not subpath:
            raise HTTPException(status_code=400, detail="Missing path")
        base = active_kernel.settings.workspace_dir
        target = (base / subpath).resolve()
        try:
            target.relative_to(base)
        except ValueError as exc:
            raise HTTPException(status_code=403, detail="Path outside workspace") from exc
        target.mkdir(parents=True, exist_ok=True)
        return {"status": "created", "path": subpath}

    @app.post("/api/terminal/exec", dependencies=[Depends(verify_bearer)])
    async def terminal_exec(body: dict[str, Any]) -> dict[str, Any]:
        command = str(body.get("command", "")).strip()
        cwd = body.get("cwd")
        if not command:
            raise HTTPException(status_code=400, detail="Empty command")
        try:
            res = await active_kernel.mcp_host.call_tool(
                "linux_os_mcp.run_shell",
                {"command": command, **({"cwd": str(cwd)} if cwd else {})},
                device_id="laptop-desktop",
            )
            return json.loads(res["output"])
        except Exception as exc:
            return {"exit_code": -1, "cwd": cwd or str(active_kernel.settings.workspace_dir), "stdout": "", "stderr": str(exc)}

    @app.post("/api/browser/action", dependencies=[Depends(verify_bearer)])
    async def browser_action(body: dict[str, Any]) -> dict[str, Any]:
        """Legacy shell contract; the shared browser session lives in brain/osd/ext_c_browser.py."""
        from brain.osd import ext_c_browser

        return await ext_c_browser.legacy_action(active_kernel, body)

    @app.get("/api/apps/installed", dependencies=[Depends(verify_bearer)])
    async def list_installed_apps() -> list[dict[str, str]]:
        """Scan all Linux .desktop entries (apt, snap, flatpak, local) so every Ubuntu app is supported."""
        import configparser
        import shlex

        dirs = [
            Path("/usr/share/applications"),
            Path("/usr/local/share/applications"),
            Path("/var/lib/snapd/desktop/applications"),
            Path("/var/lib/flatpak/exports/share/applications"),
            Path.home() / ".local/share/flatpak/exports/share/applications",
            Path.home() / ".local/share/applications",
        ]
        apps: dict[str, dict[str, str]] = {}
        for d in dirs:
            if not d.exists():
                continue
            for desktop_file in d.glob("*.desktop"):
                cp = configparser.ConfigParser(interpolation=None)
                try:
                    cp.read(desktop_file, encoding="utf-8")
                    if "Desktop Entry" not in cp:
                        continue
                    sec = cp["Desktop Entry"]
                    if sec.get("NoDisplay", "").lower() == "true" or sec.get("Hidden", "").lower() == "true":
                        continue
                    if sec.get("Type", "") != "Application":
                        continue
                    name = sec.get("Name", "").strip()
                    exec_cmd = sec.get("Exec", "").strip()
                    if not name or not exec_cmd:
                        continue
                    parts = [p for p in shlex.split(exec_cmd) if not p.startswith("%")]
                    if not parts:
                        continue
                    apps[name.lower()] = {
                        "name": name,
                        "exec": shlex.join(parts),
                        "category": sec.get("Categories", "").split(";")[0] or "App",
                    }
                except Exception:
                    continue
        return sorted(apps.values(), key=lambda x: x["name"].lower())[:300]

    @app.post("/api/apps/launch", dependencies=[Depends(verify_bearer)])
    async def launch_installed_app(body: dict[str, Any]) -> dict[str, Any]:
        exec_cmd = str(body.get("exec", "")).strip()
        if not exec_cmd:
            raise HTTPException(status_code=400, detail="Missing exec command")
        res = await active_kernel.mcp_host.call_tool(
            "linux_os_mcp.launch_app",
            {"app_command": exec_cmd},
            device_id="laptop-desktop",
        )
        return res

    @app.post("/api/system/volume", dependencies=[Depends(verify_bearer)])
    async def set_system_volume(body: dict[str, Any]) -> dict[str, Any]:
        pct = max(0, min(100, int(body.get("percent", 50))))
        res = await active_kernel.mcp_host.call_tool(
            "linux_os_mcp.set_volume",
            {"percent": pct},
            device_id="laptop-desktop",
        )
        return res

    @app.get("/api/system/controls", dependencies=[Depends(verify_bearer)])
    async def get_system_controls() -> dict[str, Any]:
        import os
        import platform
        import re
        import shutil
        import subprocess

        vol = 50
        muted = False
        audio_sink = "default"
        audio_source = "default"
        if shutil.which("pactl"):
            p_v = subprocess.run(["pactl", "get-sink-volume", "@DEFAULT_SINK@"], capture_output=True, text=True, check=False)
            m_v = re.search(r"(\d+)%", p_v.stdout)
            if m_v:
                vol = int(m_v.group(1))
            p_m = subprocess.run(["pactl", "get-sink-mute", "@DEFAULT_SINK@"], capture_output=True, text=True, check=False)
            muted = "yes" in p_m.stdout.lower()
            p_sk = subprocess.run(["pactl", "get-default-sink"], capture_output=True, text=True, check=False)
            if p_sk.returncode == 0 and p_sk.stdout.strip():
                audio_sink = p_sk.stdout.strip()
            p_sr = subprocess.run(["pactl", "get-default-source"], capture_output=True, text=True, check=False)
            if p_sr.returncode == 0 and p_sr.stdout.strip():
                audio_source = p_sr.stdout.strip()

        brightness = 80
        bl_dirs = list(Path("/sys/class/backlight").glob("*")) if Path("/sys/class/backlight").exists() else []
        if bl_dirs:
            try:
                cur_b = int((bl_dirs[0] / "brightness").read_text().strip())
                max_b = int((bl_dirs[0] / "max_brightness").read_text().strip())
                brightness = round(cur_b * 100 / max(1, max_b))
            except OSError:
                pass

        net_ifaces: list[str] = []
        if shutil.which("ip"):
            p_ip = subprocess.run(["ip", "-br", "addr"], capture_output=True, text=True, check=False)
            net_ifaces = [line.strip() for line in p_ip.stdout.splitlines() if line.strip() and not line.startswith("lo ")]

        active_connections: list[str] = []
        if shutil.which("nmcli"):
            p_nm = subprocess.run(
                ["nmcli", "-t", "-f", "NAME,TYPE,DEVICE,STATE", "connection", "show", "--active"],
                capture_output=True,
                text=True,
                check=False,
            )
            active_connections = [line.strip() for line in p_nm.stdout.splitlines() if line.strip()]

        power_profile = "balanced"
        if shutil.which("powerprofilesctl"):
            p_pp = subprocess.run(["powerprofilesctl", "get"], capture_output=True, text=True, check=False)
            if p_pp.returncode == 0 and p_pp.stdout.strip():
                power_profile = p_pp.stdout.strip()

        battery: dict[str, Any] = {"present": False}
        bat_dirs = sorted(Path("/sys/class/power_supply").glob("BAT*")) if Path("/sys/class/power_supply").exists() else []
        if bat_dirs:
            try:
                cap = int((bat_dirs[0] / "capacity").read_text().strip())
                st = (bat_dirs[0] / "status").read_text().strip()
                battery = {"present": True, "percent": cap, "status": st}
            except OSError:
                pass

        cpu_model = platform.processor() or "x86_64"
        try:
            for line in Path("/proc/cpuinfo").read_text().splitlines():
                if line.startswith("model name"):
                    cpu_model = line.split(":", 1)[1].strip()
                    break
        except OSError:
            pass

        mem_total_gb = 0.0
        mem_avail_gb = 0.0
        try:
            mem_map: dict[str, int] = {}
            for line in Path("/proc/meminfo").read_text().splitlines():
                parts = line.split()
                if len(parts) >= 2:
                    mem_map[parts[0].rstrip(":")] = int(parts[1])
            mem_total_gb = round(mem_map.get("MemTotal", 0) / (1024 * 1024), 1)
            mem_avail_gb = round(mem_map.get("MemAvailable", 0) / (1024 * 1024), 1)
        except OSError:
            pass

        du = shutil.disk_usage("/")
        distro = "Linux"
        try:
            for line in Path("/etc/os-release").read_text().splitlines():
                if line.startswith("PRETTY_NAME="):
                    distro = line.split("=", 1)[1].strip().strip('"')
                    break
        except OSError:
            pass

        cameras = sorted(str(p) for p in Path("/dev").glob("video*"))

        os_info: dict[str, Any] = {}
        try:
            os_res = await active_kernel.mcp_host.call_tool("linux_os_mcp.get_os_components", {}, device_id="laptop-desktop")
            os_info = json.loads(os_res["output"])
        except Exception:
            pass

        return {
            "volume": vol,
            "muted": muted,
            "audio_sink": audio_sink,
            "audio_source": audio_source,
            "brightness": brightness,
            "display_session": os.environ.get("XDG_SESSION_TYPE", "unknown"),
            "network_interfaces": net_ifaces,
            "active_connections": active_connections,
            "power_profile": power_profile,
            "battery": battery,
            "hardware": {
                "hostname": platform.node(),
                "distro": distro,
                "kernel": platform.release(),
                "arch": platform.machine(),
                "cpu": cpu_model,
                "cpu_cores": os.cpu_count() or 1,
                "ram_total_gb": mem_total_gb,
                "ram_available_gb": mem_avail_gb,
                "disk_total_gb": round(du.total / (1024**3), 1),
                "disk_free_gb": round(du.free / (1024**3), 1),
                "cameras": cameras,
            },
            "os_components": os_info,
        }

    @app.post("/api/system/power-profile", dependencies=[Depends(verify_bearer)])
    async def set_power_profile(body: dict[str, Any]) -> dict[str, Any]:
        import shutil
        import subprocess

        profile = str(body.get("profile", "balanced"))
        if profile not in {"power-saver", "balanced", "performance"}:
            raise HTTPException(status_code=400, detail="Invalid power profile")
        if shutil.which("powerprofilesctl"):
            p = subprocess.run(["powerprofilesctl", "set", profile], capture_output=True, text=True, check=False)
            return {"power_profile": profile, "ok": p.returncode == 0, "error": p.stderr.strip()}
        return {"power_profile": profile, "ok": False, "error": "powerprofilesctl not installed"}

    @app.post("/api/system/mute", dependencies=[Depends(verify_bearer)])
    async def set_system_mute(body: dict[str, Any]) -> dict[str, Any]:
        import shutil
        import subprocess

        mute_val = "1" if body.get("muted") else "0"
        if shutil.which("pactl"):
            subprocess.run(["pactl", "set-sink-mute", "@DEFAULT_SINK@", mute_val], check=False)
        return {"muted": bool(body.get("muted"))}

    @app.post("/api/system/brightness", dependencies=[Depends(verify_bearer)])
    async def set_system_brightness(body: dict[str, Any]) -> dict[str, Any]:
        import shutil
        import subprocess

        pct = max(5, min(100, int(body.get("percent", 80))))
        if shutil.which("brightnessctl"):
            subprocess.run(["brightnessctl", "set", f"{pct}%"], check=False)
            return {"brightness": pct, "backend": "brightnessctl"}
        bl_dirs = list(Path("/sys/class/backlight").glob("*")) if Path("/sys/class/backlight").exists() else []
        if bl_dirs:
            try:
                max_b = int((bl_dirs[0] / "max_brightness").read_text().strip())
                val = max(1, int(max_b * pct / 100))
                (bl_dirs[0] / "brightness").write_text(str(val))
                return {"brightness": pct, "backend": "sysfs"}
            except OSError as exc:
                return {"brightness": pct, "error": str(exc)}
        return {"brightness": pct, "backend": "unavailable"}

    @app.get("/api/workspace/image", dependencies=[Depends(verify_bearer)])
    async def read_workspace_image(path: str) -> dict[str, Any]:
        import base64

        base = active_kernel.settings.workspace_dir
        target = (base / path).resolve()
        try:
            target.relative_to(base)
        except ValueError as exc:
            raise HTTPException(status_code=403, detail="Path outside workspace") from exc
        if not target.exists() or target.is_dir():
            raise HTTPException(status_code=404, detail="Image not found")
        ext = target.suffix.lower().lstrip(".") or "png"
        mime = "jpeg" if ext in ("jpg", "jpeg") else ext
        b64 = base64.b64encode(target.read_bytes()).decode("ascii")
        return {"path": path, "mime": f"image/{mime}", "data_b64": b64}

    @app.post("/api/camera/snap", dependencies=[Depends(verify_bearer)])
    async def camera_snap() -> dict[str, Any]:
        import base64
        import shutil
        import subprocess

        if not shutil.which("ffmpeg"):
            return {"source": "unavailable", "error": "ffmpeg is not installed."}

        out_path = active_kernel.settings.workspace_dir / "camera_snap.jpg"
        devices = sorted(str(p) for p in Path("/dev").glob("video*"))
        if not devices:
            return {"source": "unavailable", "error": "No /dev/video* camera devices found."}

        last_err = ""
        for dev in devices:
            try:
                proc = subprocess.run(
                    ["ffmpeg", "-y", "-f", "video4linux2", "-i", dev, "-frames:v", "1", str(out_path)],
                    capture_output=True,
                    timeout=8,
                    check=False,
                )
                if proc.returncode == 0 and out_path.exists():
                    return {
                        "source": "webcam",
                        "device": dev,
                        "path": "camera_snap.jpg",
                        "data_b64": base64.b64encode(out_path.read_bytes()).decode("ascii"),
                    }
                last_err = proc.stderr.decode("utf-8", errors="ignore").strip().splitlines()[-1:] or [""]
                last_err = f"{dev}: {last_err[0]}" if isinstance(last_err, list) else str(last_err)
            except Exception as exc:
                last_err = f"{dev}: {exc}"
        return {"source": "unavailable", "error": last_err or "Camera capture failed on all /dev/video* devices."}

    @app.get("/api/devices", dependencies=[Depends(verify_bearer)])
    async def list_devices() -> list[dict[str, Any]]:
        devices = await active_kernel.device_registry.list_devices()
        return [d.model_dump() for d in devices]

    @app.post("/api/devices/{device_id}/command", dependencies=[Depends(verify_bearer)])
    async def send_device_command(device_id: str, body: dict[str, Any]) -> dict[str, Any]:
        command = str(body.get("command", ""))
        args = dict(body.get("args") or {})
        timeout = float(body.get("timeout", 20.0))
        if not command:
            raise HTTPException(status_code=400, detail="Missing command")
        try:
            return await active_kernel.device_registry.request_device_command(
                device_id=device_id,
                command=command,
                args=args,
                timeout=timeout,
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail="Device command timed out") from exc

    @app.get("/api/voice/diagnostics", dependencies=[Depends(verify_bearer)])
    async def voice_diagnostics() -> dict[str, Any]:
        return {
            "state": active_kernel.voice_pipeline.state.value,
            "mic_open": active_kernel.voice_pipeline.audio_io.is_mic_open,
            "is_speaking": active_kernel.voice_pipeline.is_speaking,
            "barge_in_count": active_kernel.voice_pipeline.barge_in_count,
            "audio_devices": AudioDeviceIO.get_diagnostics(),
        }

    @app.post("/api/voice/state", dependencies=[Depends(verify_bearer)])
    async def set_voice_state(body: dict[str, str]) -> dict[str, Any]:
        new_state = ListenerState(body.get("state", "OFF"))
        await active_kernel.voice_pipeline.set_state(new_state, trigger="rest_api")
        active_kernel.listener_state = new_state
        return {"state": new_state.value, "mic_open": active_kernel.voice_pipeline.audio_io.is_mic_open}

    @app.post("/api/voice/barge-in", dependencies=[Depends(verify_bearer)])
    async def voice_barge_in() -> dict[str, Any]:
        interrupted = await active_kernel.voice_pipeline.cancel_speaking(reason="barge_in")
        return {"interrupted": interrupted, "barge_in_count": active_kernel.voice_pipeline.barge_in_count}

    @app.post("/api/panic", dependencies=[Depends(verify_bearer)])
    async def panic_stop() -> dict[str, Any]:
        await active_kernel.voice_pipeline.set_state(ListenerState.OFF, trigger="panic_stop")
        active_kernel.listener_state = ListenerState.OFF
        res = await active_kernel.orchestrator.panic_stop()
        return {"status": "halted", "listener_state": active_kernel.listener_state.value, **res}

    @app.websocket("/ws")
    async def websocket_endpoint(
        websocket: WebSocket,
        token: str | None = Query(default=None),
        authorization: str | None = Header(default=None),
    ) -> None:
        provided = token
        if not provided and authorization and authorization.startswith("Bearer "):
            provided = authorization.removeprefix("Bearer ").strip()

        if not provided or not hmac.compare_digest(provided, active_kernel.settings.token):
            await websocket.close(code=1008, reason="Unauthorized")
            return

        await websocket.accept()
        active_kernel._ws_clients.add(websocket)
        registered_device_id: str | None = None

        async def send_to_this_ws(env: WsEnvelope) -> None:
            await websocket.send_text(env.model_dump_json())

        try:
            while True:
                raw = await websocket.receive_text()
                env = WsEnvelope.model_validate_json(raw)

                if env.type == MessageType.PING:
                    await send_to_this_ws(WsEnvelope(type=MessageType.PONG, payload={}))

                elif env.type == MessageType.DEVICE_REGISTER:
                    dev_id = env.payload.get("device_id") or env.device_id
                    registered_device_id = dev_id
                    info = await active_kernel.device_registry.register(
                        device_id=dev_id,
                        device_type=env.payload.get("device_type", "laptop"),
                        name=env.payload.get("name", dev_id),
                        capabilities=env.payload.get("capabilities", []),
                        sender=send_to_this_ws,
                        metadata=env.payload.get("metadata", {}),
                    )
                    await send_to_this_ws(
                        WsEnvelope(
                            type=MessageType.DEVICE_REGISTER,
                            device_id="brain",
                            payload={"status": "registered", "device": info.model_dump()},
                        )
                    )

                elif env.type == MessageType.PROMPT:
                    req = PromptRequest(**env.payload)
                    asyncio.create_task(active_kernel.orchestrator.handle_prompt(req))

                elif env.type == MessageType.APPROVAL_RESPONSE:
                    dec = ApprovalDecision(**env.payload)
                    await active_kernel.safety_gate.resolve_approval(dec)

                elif env.type == MessageType.VOICE_STATE:
                    new_state = ListenerState(env.payload.get("state", "OFF"))
                    await active_kernel.voice_pipeline.set_state(new_state, trigger="websocket")
                    active_kernel.listener_state = new_state

                elif env.type == MessageType.DEVICE_RESULT:
                    req_id = env.payload.get("request_id", "")
                    await active_kernel.device_registry.resolve_device_result(req_id, env.payload)

                elif env.type == MessageType.DEVICE_EVENT:
                    ev_type = str(env.payload.get("event_type", ""))
                    ev_text = str(env.payload.get("text", ""))
                    await active_kernel.event_bus.publish(env)
                    if ev_type and ev_text:
                        await active_kernel.scheduler_engine.evaluate_cross_device_event(ev_type, ev_text)

                elif env.type == MessageType.PANIC_STOP:
                    await active_kernel.voice_pipeline.set_state(ListenerState.OFF, trigger="panic_stop")
                    active_kernel.listener_state = ListenerState.OFF
                    await active_kernel.orchestrator.panic_stop()

        except WebSocketDisconnect:
            pass
        finally:
            active_kernel._ws_clients.discard(websocket)
            if registered_device_id:
                await active_kernel.device_registry.unregister(registered_device_id)

    return app


app = create_app()


if __name__ == "__main__":
    cfg = load_settings()
    # loop="asyncio": uvloop's subprocess spawn runs Python at-fork hooks in the child, which deadlocks
    # (child stuck before exec, event loop frozen) once the ML/DB libraries have started their threads.
    uvicorn.run("brain.main:app", host=cfg.host, port=cfg.port, reload=False, loop="asyncio")

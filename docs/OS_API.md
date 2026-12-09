# AgenticOS — OS Services API contract (v1)

All REST routes live under `/api/os/*`, require `Authorization: Bearer <OPENAGENT_TOKEN>`.
WebSockets take `?token=<OPENAGENT_TOKEN>`. All JSON. Errors: `{"detail": "..."}` with proper HTTP status.
Every service degrades gracefully (missing `nmcli`, `pactl`, `bluetoothctl`, `upower`… -> `{"available": false, ...}`, never a 500).
Code lives in `brain/osd/` (one module per service, each exposing `router = APIRouter()`), mounted by `brain/osd/__init__.py:mount(app, kernel, verify_bearer)`.

## Live events (real-time push)
Main brain WS `/ws` already forwards every `WsEnvelope` from the event bus. New type `os_event`
(`MessageType.OS_EVENT`), payload always `{ "kind": str, ... }`:
| kind | payload | emitted when |
|---|---|---|
| `notification` | `{notification: Notification}` | a notification is created |
| `notification_update` | `{id, read?, dismissed?}` / `{cleared: true}` | read/dismiss/clear |
| `ui_command` | `{action: "open_app"\|"close_app"\|"focus_app"\|"snap"\|"toast"\|"lock"\|"switch_workspace", app?, args?, text?, level?}` | agent / API asks the shell to act |
| `fs_change` | `{path, event: "created"\|"modified"\|"deleted"\|"moved"}` | watched dir changes (watchdog) |
| `reminder` | `{kind_of: "task"\|"event", id, title}` | reminder due (also creates a notification) |
| `process_event` | `{pid, name, event: "killed"\|"signalled", signal}` | process signalled via API |

## System (live)
- `GET /api/os/system/info` -> `{hostname, os, kernel, arch, cpu_model, cpu_cores, cpu_threads, ram_total, boot_time, uptime_s, user, shell, display_server, python}`
- `WS /ws/os/stream` -> 1 message/sec `{t, cpu:{percent, per_core:[...], freq_mhz, load:[1,5,15]}, mem:{total,used,available,percent,swap_total,swap_used}, disk:{partitions:[{mount,device,fstype,total,used,percent}], io:{read_bps,write_bps}}, net:{rx_bps,tx_bps,ifaces:[{name,up,ip,rx_bps,tx_bps}]}, temps:[{label,current}], battery:{percent,plugged,secs_left}|null, top:[{pid,name,cpu,mem,user}] (8 rows)}`
- `GET /api/os/processes?sort=cpu|mem|pid|name&limit=200&q=` -> `{processes:[{pid,ppid,name,user,status,cpu,mem_percent,rss,threads,cmdline,started,nice}], total}`
- `POST /api/os/processes/{pid}/signal` body `{signal:"TERM"|"KILL"|"STOP"|"CONT"|"HUP"}` — refuse pid 1, brain's own pid, and processes of other users. Audit-log via `kernel.store`/safety audit.
- `POST /api/os/processes/{pid}/renice` body `{nice:int}`
- `GET /api/os/services?scope=user|system` -> `{units:[{name,description,load,active,sub,enabled}]}` (systemctl); `POST /api/os/services/{unit}/{start|stop|restart|enable|disable}?scope=user` (system scope -> 403 "requires approval via agent").

## Files (virtual root = real FS, but only under allowed roots: `$HOME`, workspace, `/tmp`; anything else 403; resolve symlinks before checking)
- `GET /api/os/fs/places` -> `[{id:"home|desktop|documents|downloads|pictures|music|videos|workspace|trash", name, path, icon}]` (only existing)
- `GET /api/os/fs/list?path=&hidden=0|1` -> `{path, parent, entries:[{name,path,type:"dir"|"file"|"link",size,mtime,mode,mime,hidden,is_image,is_text}]}` dirs first, natural sort.
- `GET /api/os/fs/stat?path=`; `GET /api/os/fs/read?path=&max=2097152` -> `{path,content,encoding:"utf-8",truncated,size,mtime}` (415 for binary); `GET /api/os/fs/raw?path=` streams bytes with correct `Content-Type` and Range support (also accepts `?token=` query for `<img>/<video>/<audio>` tags).
- `POST /api/os/fs/write` `{path,content,create_parents?:bool}`; `/mkdir` `{path}`; `/rename` `{path,new_name}`; `/copy` `{src,dest}`; `/move` `{src,dest}`; `/delete` `{paths:[...], permanent?:false}` (default moves to `~/.local/share/Trash` w/ trashinfo); `/upload` multipart `path`+`file`; `GET /api/os/fs/download?path=` (attachment).
- `GET /api/os/fs/search?q=&root=&limit=100` (name glob/substring, bounded time 2s), `GET /api/os/fs/grep?q=&root=&limit=50` (content, text files only, bounded)
- `GET /api/os/fs/trash` -> entries; `POST /api/os/fs/trash/restore` `{names:[]}`; `POST /api/os/fs/trash/empty`
- `GET /api/os/fs/usage?path=` -> `{total,used,free}`

## Terminal
- `WS /ws/os/pty?token=&cols=80&rows=24&cwd=&shell=` real PTY (`pty.fork`/`os.openpty`), binary frames = raw bytes both ways; text frame JSON `{type:"resize",cols,rows}`. Closing the socket kills the child process group. Cap 8 concurrent PTYs.
- `GET /api/os/pty/shells` -> list from `/etc/shells`.

## Network / Bluetooth / Audio / Display / Power
- `GET /api/os/network` -> `{available, wifi_enabled, connectivity, active:[{name,type,device,ip,gateway,dns:[]}], wifi:[{ssid,signal,security,in_use,bssid}], devices:[{device,type,state}]}`
- `POST /api/os/network/wifi/toggle` `{enabled}`; `/network/wifi/connect` `{ssid,password?}`; `/network/disconnect` `{name}`; `POST /api/os/network/ping` `{host}` (public hosts only; SSRF-safe).
- `GET /api/os/bluetooth` -> `{available, powered, devices:[{address,name,paired,connected,type}]}`; `POST /bluetooth/power` `{on}`, `/bluetooth/connect` `{address,connect:bool}`, `/bluetooth/scan` (5s).
- `GET /api/os/audio` -> `{available, output:{volume,muted,sink}, input:{volume,muted,source}, sinks:[{name,description,default}], sources:[...]}`; `POST /audio/volume` `{target:"output"|"input",percent}`; `/audio/mute` `{target,muted}`; `/audio/default` `{sink}`.
- `GET /api/os/display` -> `{available, brightness_percent, resolution, server, night_light?}`; `POST /display/brightness` `{percent}`.
- `GET /api/os/power` -> `{battery:{percent,plugged,state,secs_left,health?}|null, profile, profiles:[...], uptime_s}`; `POST /power/profile` `{profile}`; `POST /power/action` `{action:"lock"|"suspend"|"reboot"|"poweroff"|"logout", confirm:true}` — reboot/poweroff/suspend require `confirm:true` AND create a Tier-2 approval request via `kernel.safety_gate` unless `settings.power_actions_enabled`; default: refuse with 403 + hint. Always audit-log.
(existing `/api/system/*` endpoints stay for backward compat.)

## Notifications (persistent, SQLite table `os_notifications`)
`Notification = {id, app, title, body, level:"info"|"success"|"warning"|"error"|"agent", created_at, read, dismissed, actions:[{label,action,args}], icon?}`
- `GET /api/os/notifications?unread=0|1&limit=100`; `POST /api/os/notifications` `{title,body?,app?,level?,actions?}` -> created + os_event; `POST /notifications/{id}/read`; `POST /notifications/{id}/dismiss`; `POST /notifications/read-all`; `DELETE /api/os/notifications` (clear).
- Python helper for other modules: `from brain.osd.notifications import push_notification` (`async def push_notification(kernel, title, body="", app="system", level="info", actions=None)`).

## Personal data (SQLite, tables prefixed `os_`)
- Notes: `GET/POST /api/os/notes`, `GET/PUT/DELETE /api/os/notes/{id}` — `{id,title,body(markdown),tags:[],pinned,color,created_at,updated_at}`; `?q=` full-text-ish search.
- Tasks: `GET/POST /api/os/tasks`, `PUT/DELETE /api/os/tasks/{id}` — `{id,title,notes,done,priority:0-3,due_at|null,list,created_at,completed_at}`.
- Calendar: `GET/POST /api/os/calendar/events` (`?start=ISO&end=ISO`), `PUT/DELETE /api/os/calendar/events/{id}` — `{id,title,description,start,end,all_day,color,location,remind_minutes|null,recurrence:null|"daily"|"weekly"|"monthly"}`.
- Reminder loop (asyncio task in kernel lifespan) fires due task/event reminders -> notification + `reminder` os_event.
- Clipboard history is frontend-only.

## Prefs / Auth / Search / UI control
- `GET /api/os/prefs` -> `{prefs:{...}}`; `PUT /api/os/prefs` `{prefs:{...}}` shallow-merge persist (SQLite). Keys used by shell: `wallpaper`, `dock_pinned`, `workspaces`, `accent`, `shortcuts`, `window_state`, `user_name`, `avatar`, `idle_lock_minutes`, `launcher_recent`.
- `GET /api/os/auth/status` -> `{pin_set, locked_by_default}`; `POST /auth/set-pin` `{pin, current_pin?}` (pbkdf2-hmac-sha256, 200k iters, salt; 4–12 digits); `POST /auth/verify` `{pin}` -> `{ok}`; rate-limit 5 fails/min -> 429; `POST /auth/clear-pin` `{pin}`.
- `GET /api/os/search?q=&limit=8` -> `{apps:[{id,name,exec}], files:[...], notes:[...], tasks:[...], processes:[...], memory:[...], commands:[...]}` (apps from `/api/apps/installed` logic; memory via `kernel.memory_engine`).
- `POST /api/os/ui/command` `{action,app?,args?,text?,level?}` -> broadcasts `ui_command` os_event. `GET /api/os/apps` desktop-entry apps (same as /api/apps/installed but with `icon` path + `categories` + `comment`), `GET /api/os/apps/icon?name=` serves icon file (png/svg) found in icon theme dirs.
- `GET /api/os/packages/search?q=&source=apt|flatpak|snap` and `GET /api/os/packages/installed?q=` (read-only, bounded, `apt-cache`, `dpkg-query`, `flatpak list`, `snap list`); `POST /api/os/packages/install|remove` `{name, source}` -> NEVER executes directly: creates a Tier-2 approval through `kernel.safety_gate` then runs `apt-get`/`flatpak` only if approved (see `brain/safety/gate.py`).
- `GET /api/os/agent/overview` -> `{tasks, approvals_pending, audit_recent:[...], mcp_servers:[{name,tools,status}], skills:[...], models:[...], memory_count}`; `GET /api/os/agent/audit?limit=200&q=`.

## Agent <-> OS bridge
New MCP server `mcp_servers/os_shell_mcp/` (stdio, FastMCP like the others) registered in `config/mcp_servers.json` + tiered in `config/safety_policy.yaml`:
`open_app(app,args)`, `close_app`, `notify(title,body,level)`, `toast(text)`, `list_processes(q)`, `signal_process(pid,signal)` (Tier 2), `get_system_snapshot()`, `set_volume`, `set_brightness`, `get_network_status`, `create_note`, `create_task`, `create_event`, `list_tasks`, `search_files`, `lock_screen`. They call the brain's own REST API (`/api/os/*`) using OPENAGENT_TOKEN and `OPENAGENT_BRAIN_URL`.

## Frontend SDK (Next.js, `desktop_client/src/os/`)
- `os/api.ts`: `useApi()` -> `{get<T>(path), post<T>(path, body), put, del, url(path)->absolute URL w/ ?token for <img>, wsUrl(path)}`; `getConn()` -> `{brainUrl, token}`.
- `os/events.ts`: `useOsEvents(handler)` subscribe to `os_event`s; `useSystemStream()` -> latest stream snapshot + short history (60 pts) from the shared `/ws/os/stream` socket (ref-counted singleton).
- `os/wm.ts`: zustand store of windows (`open(appId,args?)`, `close`, `focus`, `minimize`, `maximize`, `snap`, `move`, `resize`, `setTitle`, workspaces).
- `os/registry.ts`: app registry `{id,name,icon(lucide),category,component,defaultSize,singleton,keywords}`.
- `os/toast.ts`: `toast({title,body,level})`, `notify(...)` (posts to backend so it persists).
- App component contract: `export default function MyApp({ win, args }: AppProps)` where `AppProps = { win: WindowState; args?: Record<string,unknown> }`. Apps fill their window body (no chrome — the WM draws title bar). Style with CSS vars `--oa-*` and Tailwind; must be responsive to resizing (flex/overflow-auto, `min-h-0`). Use `useWm.getState().setTitle(win.id, "...")` to retitle.

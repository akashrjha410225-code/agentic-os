"""Spoken names for extra apps: app id -> (display name first, then synonyms). Wave-2 agents append here."""

EXTRA_APP_NAMES: dict[str, tuple[str, ...]] = {
    "clipboard": ("clipboard", "clipboard history", "clipboard manager"),
    "weather": ("weather", "forecast"),
    "capture": ("screenshot tool", "screen recorder", "capture", "screenshot"),
    "docs": ("document viewer", "pdf viewer", "pdf reader", "documents"),
    "archives": ("archive manager", "zip", "archives"),
    "diskusage": ("disk usage", "disk analyzer", "storage analyzer"),
    "recorder": ("voice recorder", "recorder", "sound recorder"),
    "whiteboard": ("whiteboard", "drawing", "sketch"),
    "automations": ("automations", "routines", "rules", "workflows"),
    "vault": ("password manager", "vault", "passwords"),
    "contacts": ("contacts", "address book", "people"),
    "mail": ("mail", "email", "inbox", "mail app"),
    "security": ("security center", "security", "firewall", "security scan"),
    "activity": ("screen time", "activity", "usage stats"),
}

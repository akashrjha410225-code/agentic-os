"use client";
import { BookUser, Hourglass, KeyRound, Mail, ShieldCheck, Zap } from "lucide-react";
import type { AppDef } from "./types";
import AutomationsApp from "@/apps/automations";
import VaultApp from "@/apps/vault";
import ContactsApp from "@/apps/contacts";
import MailApp from "@/apps/mail";
import SecurityApp from "@/apps/security";
import ActivityApp from "@/apps/activity";

/** Apps registered by wave-2 agent B (automations, vault, contacts, mail, security center, screen time). */
export const EXTRA_APPS_B: AppDef[] = [
  { id: "automations", name: "Automations", icon: Zap, tint: "from-amber-400 to-orange-600", category: "Productivity", component: AutomationsApp,
    defaultSize: { w: 980, h: 640 }, minSize: { w: 620, h: 420 }, singleton: true, keywords: ["routines", "rules", "workflows", "if this then that", "triggers", "schedule", "cron"],
    description: "If this, then that: let the OS and the agent act on schedules, system conditions, files and events." },
  { id: "vault", name: "Passwords", icon: KeyRound, tint: "from-emerald-500 to-teal-700", category: "Utilities", component: VaultApp,
    defaultSize: { w: 900, h: 600 }, minSize: { w: 600, h: 420 }, singleton: true, keywords: ["password manager", "vault", "passwords", "totp", "2fa", "secrets", "logins"],
    description: "Local encrypted password vault with a generator and one-time codes." },
  { id: "contacts", name: "Contacts", icon: BookUser, tint: "from-sky-500 to-indigo-600", category: "Productivity", component: ContactsApp,
    defaultSize: { w: 900, h: 600 }, minSize: { w: 560, h: 380 }, singleton: true, keywords: ["address book", "people", "vcard", "birthdays", "phone"],
    description: "Your address book with groups, birthdays, vCard import/export." },
  { id: "mail", name: "Mail", icon: Mail, tint: "from-blue-500 to-cyan-600", category: "Internet", component: MailApp,
    defaultSize: { w: 1040, h: 660 }, minSize: { w: 640, h: 420 }, singleton: true, keywords: ["email", "inbox", "imap", "smtp", "compose", "messages"],
    description: "Read and write email. Sending always asks for your approval." },
  { id: "security", name: "Security Center", icon: ShieldCheck, tint: "from-rose-500 to-red-700", category: "System", component: SecurityApp,
    defaultSize: { w: 980, h: 660 }, minSize: { w: 620, h: 420 }, singleton: true, keywords: ["firewall", "ports", "scan", "updates", "startup", "autostart", "privacy", "antivirus"],
    description: "Security score, open ports, firewall, updates and startup apps." },
  { id: "activity", name: "Screen Time", icon: Hourglass, tint: "from-violet-500 to-fuchsia-600", category: "System", component: ActivityApp,
    defaultSize: { w: 860, h: 600 }, minSize: { w: 520, h: 380 }, singleton: true, keywords: ["usage", "activity", "focus", "productivity", "time tracking"],
    description: "See where your time goes. Opt-in, local-only." },
];

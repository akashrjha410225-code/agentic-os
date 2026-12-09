"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { emitOsEvent } from "@/os/events";

export type ListenerState = "OFF" | "STANDBY" | "LIVE";

export interface AgentTaskCard {
  task_id: string;
  prompt: string;
  status: string;
  loop_used?: string;
  step_count?: number;
  steps?: Array<{ step?: number; phase?: string; planned_tools?: string[]; model?: string }>;
  detail?: string;
  result?: string;
}

export interface ApprovalRequest {
  request_id: string;
  tool_name: string;
  tier: number;
  reason: string;
  args: Record<string, unknown>;
  device_id: string;
  untrusted_origin?: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  source?: string;
  loop_used?: string;
  timings?: { path?: string; total_ms?: number; route_ms?: number };
  timestamp: string;
}

export interface SkillItem {
  name: string;
  description: string;
}

export interface ConnectedDevice {
  device_id: string;
  device_type: string;
  name: string;
}

interface WsEnvelope {
  id: string;
  type: string;
  device_id: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

const DEFAULT_BRAIN_URL = process.env.NEXT_PUBLIC_BRAIN_URL || "http://127.0.0.1:8420";
const DEFAULT_TOKEN = process.env.NEXT_PUBLIC_OPENAGENT_TOKEN || "change-me-local-dev-token";

export function useBrainSocket() {
  const [brainUrl, setBrainUrl] = useState(DEFAULT_BRAIN_URL);
  const [token, setToken] = useState(DEFAULT_TOKEN);
  const [connConfigLoaded, setConnConfigLoaded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [listenerState, setListenerState] = useState<ListenerState>("STANDBY");
  const [audioRms, setAudioRms] = useState(0);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [tasks, setTasks] = useState<Record<string, AgentTaskCard>>({});
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [lastToolEvent, setLastToolEvent] = useState<string>("");
  const [requestedWindow, setRequestedWindow] = useState<{ id: string; seq: number } | null>(null);
  const [browserRefreshSeq, setBrowserRefreshSeq] = useState(0);
  const [lastTranscript, setLastTranscript] = useState("");

  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    try {
      const savedUrl = localStorage.getItem("openagent_brain_url");
      const savedTok = localStorage.getItem("openagent_token");
      if (savedUrl) setBrainUrl(savedUrl);
      if (savedTok) setToken(savedTok);
    } catch {
      // ignore
    }
    setConnConfigLoaded(true);
  }, []);

  const refreshMetadata = useCallback(async () => {
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [statusRes, skillsRes, tasksRes] = await Promise.all([
        fetch(`${brainUrl}/api/status`, { headers }),
        fetch(`${brainUrl}/api/skills`, { headers }),
        fetch(`${brainUrl}/api/tasks?limit=12`, { headers }),
      ]);
      if (statusRes.ok) {
        const st = await statusRes.json();
        if (st.listener_state) setListenerState(st.listener_state);
        if (Array.isArray(st.devices)) setDevices(st.devices);
      }
      if (skillsRes.ok) {
        setSkills(await skillsRes.json());
      }
      if (tasksRes.ok) {
        const list: AgentTaskCard[] = await tasksRes.json();
        const mapped: Record<string, AgentTaskCard> = {};
        for (const item of list) mapped[item.task_id] = item;
        setTasks(mapped);
      }
    } catch {
      // Brain offline; socket reconnect handles retry
    }
  }, [brainUrl, token]);

  useEffect(() => {
    if (!connConfigLoaded) return; // wait for the saved brain URL so we never dial the default first
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (cancelled) return;
      const wsBase = brainUrl.replace(/^http/, "ws");
      const ws = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(token)}`);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        ws.send(
          JSON.stringify({
            type: "device_register",
            device_id: "laptop-desktop",
            payload: {
              device_id: "laptop-desktop",
              device_type: "laptop",
              name: "Linux Desktop Shell",
              capabilities: ["shell", "gui", "voice", "launcher"],
            },
          })
        );
        void refreshMetadata();
      };

      ws.onmessage = (ev) => {
        try {
          const env: WsEnvelope = JSON.parse(ev.data);
          if (env.type === "voice_state") {
            const st = env.payload.state as ListenerState | undefined;
            if (st) setListenerState(st);
            const transcript = env.payload.transcript as string | undefined;
            if (transcript && transcript.trim()) {
              setLastTranscript(transcript.trim());
              setMessages((prev) => [
                ...prev,
                {
                  id: `v-${Date.now()}`,
                  role: "user",
                  content: transcript.trim(),
                  source: "voice",
                  timestamp: env.timestamp,
                },
              ]);
            }
          } else if (env.type === "audio_rms") {
            setAudioRms(Number(env.payload.rms || 0));
            setIsSpeaking(Boolean(env.payload.speaking));
          } else if (env.type === "tool_event") {
            setLastToolEvent(`${env.payload.tool_name} (${env.payload.stage})`);
          } else if (env.type === "task_update") {
            const t = env.payload as unknown as AgentTaskCard;
            setTasks((prev) => ({ ...prev, [t.task_id]: { ...prev[t.task_id], ...t } }));
          } else if (env.type === "response") {
            const reply = String(env.payload.reply || "");
            const tid = String(env.payload.task_id || Date.now());
            const openWin = env.payload.open_window as string | undefined;
            if (openWin) {
              setRequestedWindow({ id: openWin, seq: Date.now() });
            }
            if (env.payload.browser_refresh) {
              setBrowserRefreshSeq((n) => n + 1);
            }
            if (reply) {
              setMessages((prev) => [
                ...prev,
                {
                  id: tid,
                  role: "assistant",
                  content: reply,
                  loop_used: String(env.payload.loop_used || "fast"),
                  timings: env.payload.timings as ChatMessage["timings"],
                  timestamp: env.timestamp,
                },
              ]);
            }
            setTasks((prev) => ({
              ...prev,
              [tid]: {
                ...(prev[tid] || { task_id: tid, prompt: "" }),
                status: env.payload.aborted ? "aborted" : "completed",
                result: reply,
              },
            }));
          } else if (env.type === "os_event") {
            emitOsEvent(env.payload as { kind: string });
          } else if (env.type === "approval_request") {
            setPendingApproval(env.payload as unknown as ApprovalRequest);
          } else if (env.type === "panic_stop") {
            setListenerState("OFF");
            setPendingApproval(null);
            setMessages((prev) => [
              ...prev,
              {
                id: `panic-${Date.now()}`,
                role: "system",
                content: "PANIC KILL SWITCH ACTIVATED — All tasks halted and listener set to OFF.",
                timestamp: env.timestamp,
              },
            ]);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (!cancelled) {
          timer = setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [brainUrl, token, refreshMetadata, connConfigLoaded]);

  const sendPrompt = useCallback(
    (text: string, targetDevice = "laptop", mode = "auto") => {
      const clean = text.trim();
      if (!clean) return;
      setMessages((prev) => [
        ...prev,
        {
          id: `u-${Date.now()}`,
          role: "user",
          content: clean,
          source: "text",
          timestamp: new Date().toISOString(),
        },
      ]);
      wsRef.current?.send(
        JSON.stringify({
          type: "prompt",
          device_id: "laptop-desktop",
          payload: {
            text: clean,
            session_id: "default",
            source: "text",
            target_device: targetDevice,
            mode,
          },
        })
      );
    },
    []
  );

  const cycleListenerState = useCallback(
    (next?: ListenerState) => {
      const order: ListenerState[] = ["OFF", "STANDBY", "LIVE"];
      const target = next ?? order[(order.indexOf(listenerState) + 1) % order.length];
      setListenerState(target);
      wsRef.current?.send(
        JSON.stringify({
          type: "voice_state",
          device_id: "laptop-desktop",
          payload: { state: target },
        })
      );
    },
    [listenerState]
  );

  const decideApproval = useCallback((requestId: string, approved: boolean) => {
    wsRef.current?.send(
      JSON.stringify({
        type: "approval_response",
        device_id: "laptop-desktop",
        payload: {
          request_id: requestId,
          approved,
          decided_by: "desktop-ui",
          reason: approved ? "User clicked Approve" : "User clicked Deny",
        },
      })
    );
    setPendingApproval(null);
  }, []);

  const triggerPanic = useCallback(() => {
    wsRef.current?.send(
      JSON.stringify({
        type: "panic_stop",
        device_id: "laptop-desktop",
        payload: {},
      })
    );
    setListenerState("OFF");
    setPendingApproval(null);
  }, []);

  const updateConnection = useCallback((url: string, tok: string) => {
    setBrainUrl(url);
    setToken(tok);
    try {
      localStorage.setItem("openagent_brain_url", url);
      localStorage.setItem("openagent_token", tok);
    } catch {
      // ignore
    }
  }, []);

  return {
    brainUrl,
    token,
    connected,
    listenerState,
    audioRms,
    isSpeaking,
    messages,
    tasks: Object.values(tasks),
    pendingApproval,
    skills,
    devices,
    lastToolEvent,
    requestedWindow,
    browserRefreshSeq,
    lastTranscript,
    sendPrompt,
    cycleListenerState,
    decideApproval,
    triggerPanic,
    updateConnection,
    refreshMetadata,
  };
}

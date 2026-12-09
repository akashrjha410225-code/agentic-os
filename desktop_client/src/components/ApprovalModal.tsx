"use client";

import React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, ShieldAlert, ShieldCheck, XOctagon } from "lucide-react";
import { ApprovalRequest } from "@/stores/useBrainSocket";

interface ApprovalModalProps {
  request: ApprovalRequest | null;
  onDecide: (requestId: string, approved: boolean) => void;
}

export function ApprovalModal({ request, onDecide }: ApprovalModalProps) {
  return (
    <Dialog.Root open={Boolean(request)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="oa-glass fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-lg -translate-x-1/2 -translate-y-1/2 p-6 focus:outline-none">
          {request && (
            <>
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300">
                  <ShieldAlert className="h-5 w-5" />
                </div>
                <div>
                  <Dialog.Title className="text-base font-semibold text-white">
                    Tier-2 Human Approval Required
                  </Dialog.Title>
                  <Dialog.Description className="mt-0.5 text-xs text-slate-300">
                    {request.reason}
                  </Dialog.Description>
                </div>
              </div>

              {request.untrusted_origin && (
                <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    Triggered while processing <code>&lt;untrusted_data&gt;</code>. Verify arguments carefully.
                  </span>
                </div>
              )}

              <div className="mt-4 rounded-xl border border-white/10 bg-black/40 p-3 font-mono text-xs text-slate-200">
                <div className="text-[11px] text-slate-400">Tool</div>
                <div className="font-semibold text-[var(--oa-accent)]">{request.tool_name}</div>
                <div className="mt-2 text-[11px] text-slate-400">Arguments</div>
                <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[11px] text-slate-300">
                  {JSON.stringify(request.args, null, 2)}
                </pre>
              </div>

              <div className="mt-5 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => onDecide(request.request_id, false)}
                  className="flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
                >
                  <XOctagon className="h-4 w-4" />
                  <span>Deny</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDecide(request.request_id, true)}
                  className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>Approve Action</span>
                </button>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

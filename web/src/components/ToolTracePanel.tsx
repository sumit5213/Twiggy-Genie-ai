'use client';

import React, { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Loader2, ShieldAlert, Wrench } from 'lucide-react';
import { ToolTrace } from '@/lib/types';

export function ToolTracePanel({ traces }: { traces: ToolTrace[] }) {
  const [open, setOpen] = useState(false);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);

  if (!traces || traces.length === 0) return null;

  const runningCount = traces.filter((t) => t.phase === 'start').length;
  const blockedCount = traces.filter((t) => t.isError).length;

  return (
    <div className="mb-2.5 rounded-xl border border-white/10 bg-[#0e1118] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full px-3 py-2 flex items-center justify-between text-xs hover:bg-white/[0.03] transition cursor-pointer"
      >
        <div className="flex items-center gap-2 text-zinc-300">
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          <Wrench className="w-3.5 h-3.5 text-orange-400" />
          <span className="font-medium">
            MCP Tool Trace ({traces.length} call{traces.length === 1 ? '' : 's'})
          </span>
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 text-amber-300">
              <Loader2 className="w-3 h-3 animate-spin" /> running
            </span>
          )}
          {blockedCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px]">
              {blockedCount} guardrail blocked
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {traces.map((t) => (
            <span
              key={t.toolCallId}
              className={`px-2 py-0.5 rounded-md font-mono text-[10px] ${
                t.phase === 'start'
                  ? 'bg-amber-500/15 text-amber-300'
                  : t.isError
                    ? 'bg-rose-500/15 text-rose-300'
                    : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {t.toolName}
            </span>
          ))}
        </div>
      </button>

      {open && (
        <div className="border-t border-white/10 divide-y divide-white/5">
          {traces.map((t, idx) => {
            const isExpanded = expandedIdx === idx;
            return (
              <div key={t.toolCallId} className="px-3 py-2 text-xs">
                <button
                  type="button"
                  onClick={() => setExpandedIdx(isExpanded ? null : idx)}
                  className="w-full flex items-center justify-between text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    {t.phase === 'start' ? (
                      <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin" />
                    ) : t.isError ? (
                      <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                    <span className="font-mono font-medium text-white">{t.toolName}</span>
                    <span className="text-zinc-500 truncate max-w-[260px]">
                      {JSON.stringify(t.args)}
                    </span>
                  </div>
                  {t.durationMs !== undefined && (
                    <span className="text-[11px] text-zinc-500 font-mono">{t.durationMs}ms</span>
                  )}
                </button>
                {isExpanded && (
                  <div className="mt-2 space-y-1.5">
                    <div className="text-[11px] text-zinc-400">Input:</div>
                    <pre className="p-2 rounded-lg bg-black/40 text-[11px] text-zinc-300 overflow-x-auto max-h-40">
                      {JSON.stringify(t.args, null, 2)}
                    </pre>
                    {t.result !== undefined && (
                      <>
                        <div className="text-[11px] text-zinc-400">Output:</div>
                        <pre className="p-2 rounded-lg bg-black/40 text-[11px] text-zinc-300 overflow-x-auto max-h-56">
                          {JSON.stringify(t.result, null, 2)}
                        </pre>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

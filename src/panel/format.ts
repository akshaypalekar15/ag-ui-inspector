import type { CapturedRun } from "../shared/types";

export function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

export function duration(run: CapturedRun): string {
  if (!run.endedAt) return run.imported ? "recorded" : "live";
  return `${Math.max(0, run.endedAt - run.startedAt)} ms`;
}

export function formatDurationMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${ms}ms`;
}

export function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value ?? null, null, 2);
}

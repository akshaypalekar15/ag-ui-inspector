import type { AgUiEvent } from "../lib/agui";

export type RunStatus = "running" | "finished" | "error" | "truncated" | "unsupported";
export type TransportKind = "sse" | "eventsource" | "unknown";

export interface CapturedEvent {
  id: string;
  requestId: string;
  seq: number;
  receivedAt: number;
  event: AgUiEvent;
  rawFrame: string;
}

export interface Diagnostic {
  id: string;
  requestId?: string;
  runId?: string;
  level: "info" | "warning" | "error";
  message: string;
  timestamp: number;
}

export interface CapturedRun {
  imported?: boolean;
  id: string;
  tabId: number;
  requestId: string;
  url: string;
  method: string;
  status?: number;
  contentType?: string;
  requestHeaders: Record<string, string>;
  input?: unknown;
  threadId?: string;
  runId?: string;
  protocolVersion?: string;
  transport: TransportKind;
  statusLabel: RunStatus;
  startedAt: number;
  endedAt?: number;
  events: CapturedEvent[];
  diagnostics: Diagnostic[];
  droppedEvents: number;
  dropWarned: boolean;
}

export interface InspectorState {
  tabId: number | null;
  attached: boolean;
  captureError?: string;
  runs: CapturedRun[];
  diagnostics: Diagnostic[];
  totalEvents: number;
  droppedEvents: number;
}

export type RunSummary = Omit<CapturedRun, "events" | "diagnostics">;

export interface StatePatchMeta {
  attached?: boolean;
  captureError?: string | null;
  totalEvents?: number;
  droppedEvents?: number;
}

export type StateDelta =
  | { type: "run-updated"; run: RunSummary; meta?: StatePatchMeta }
  | { type: "event-appended"; runId: string; events: CapturedEvent[]; meta?: StatePatchMeta }
  | { type: "diagnostics-appended"; diagnostics: Diagnostic[]; meta?: StatePatchMeta }
  | { type: "runs-removed"; runIds: string[]; meta?: StatePatchMeta }
  | { type: "meta-updated"; meta: StatePatchMeta };

export interface StoreChange {
  tabId: number;
  run?: RunSummary;
  runId?: string;
  events?: CapturedEvent[];
  diagnostics?: Diagnostic[];
  removedRunIds?: string[];
  reset?: boolean;
}

export type PanelToBackground =
  | { type: "record-chunks"; tabId: number; enabled: boolean }
  | { type: "export-chunks"; tabId: number; runId: string }
  | { type: "initialize"; tabId: number }
  | { type: "attach"; tabId: number }
  | { type: "detach"; tabId: number }
  | { type: "clear"; tabId: number }
  | { type: "dismiss-error"; tabId: number }
  | { type: "request-state"; tabId: number };

export type BackgroundToPanel =
  | { type: "recording"; enabled: boolean }
  | { type: "chunk-export"; jsonl: string }
  | { type: "chunk-error"; message: string }
  | { type: "state"; state: InspectorState }
  | StateDelta;

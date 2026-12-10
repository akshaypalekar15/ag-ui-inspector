import type { AgUiEvent } from "./agui";
import type { CapturedRun, Diagnostic, RunStatus, TransportKind } from "../shared/types";
import { redactHeaders, redactText, redactUrl, redactValue } from "../shared/redaction";

export const MAX_TRACE_BYTES = 10 * 1024 * 1024;
type RecordValue = Record<string, unknown>;

function record(value: unknown, path: string): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be an object.`);
  }
  return value as RecordValue;
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string") throw new Error(`${path} must be a string.`);
  return value;
}

function number(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${path} must be a non-negative finite number.`);
  }
  return value;
}

function list(value: unknown, path: string, limit: number): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array.`);
  if (value.length > limit) throw new Error(`${path} exceeds the limit of ${limit} items.`);
  return value;
}

function choice<T extends string>(value: unknown, choices: readonly T[], path: string): T {
  if (!choices.includes(value as T)) throw new Error(`${path} has an unsupported value.`);
  return value as T;
}

/** Import the existing InspectorState export format; never trusts attachment or tab metadata.
 * Raw SSE is rebuilt from redacted events so arbitrary raw text cannot bypass redaction.
 * The caller supplies a fresh namespace for every import, keeping live/imported IDs distinct.
 */
export function parseTraceImport(text: string, namespace: string): CapturedRun[] {
  if (new TextEncoder().encode(text).byteLength > MAX_TRACE_BYTES) {
    throw new Error("Trace files must be 10 MB or smaller.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { throw new Error("This file is not valid JSON."); }
  const root = record(parsed, "Trace");
  const runs = list(root.runs, "Trace runs", 100);
  if (!runs.length) throw new Error("This trace contains no runs.");

  return runs.map((value, index) => {
    const path = `Run ${index + 1}`;
    const run = record(value, path);
    const id = `import:${namespace}:${index}`;
    const requestId = `${id}:request`;
    const headers = record(run.requestHeaders, `${path} requestHeaders`);
    const safeHeaders = Object.fromEntries(Object.entries(headers).map(([key, value]) =>
      [key, string(value, `${path} header`)]));
    const optionalString = (key: string): string | undefined => run[key] === undefined
      ? undefined : redactText(string(run[key], `${path} ${key}`));
    const events = list(run.events, `${path} events`, 2000).map((value, eventIndex) => {
      const eventPath = `${path}, event ${eventIndex + 1}`;
      const captured = record(value, eventPath);
      const payload = record(captured.event, `${eventPath} payload`);
      if (!string(payload.type, `${eventPath} type`).trim()) throw new Error(`${eventPath} type is empty.`);
      if (payload.timestamp !== undefined && typeof payload.timestamp !== "string" && typeof payload.timestamp !== "number") {
        throw new Error(`${eventPath} timestamp must be a string or number.`);
      }
      const seq = number(captured.seq, `${eventPath} sequence`);
      if (!Number.isInteger(seq) || seq < 1) throw new Error(`${eventPath} sequence must be a positive integer.`);
      const event = redactValue(payload) as AgUiEvent;
      return {
        id: `${id}:event:${eventIndex}`, requestId, seq,
        receivedAt: number(captured.receivedAt, `${eventPath} receivedAt`),
        event, rawFrame: `data: ${JSON.stringify(event)}\n\n`
      };
    }).sort((a, b) => a.seq - b.seq);
    if (new Set(events.map(event => event.seq)).size !== events.length) {
      throw new Error(`${path} has duplicate event sequence numbers.`);
    }
    const runId = optionalString("runId");
    const diagnostics: Diagnostic[] = list(run.diagnostics, `${path} diagnostics`, 500).map((value, i) => {
      const diagnostic = record(value, `${path} diagnostic ${i + 1}`);
      return {
        id: `${id}:diagnostic:${i}`, requestId, runId,
        level: choice(diagnostic.level, ["info", "warning", "error"], `${path} diagnostic level`),
        message: redactText(string(diagnostic.message, `${path} diagnostic message`)),
        timestamp: number(diagnostic.timestamp, `${path} diagnostic timestamp`)
      };
    });
    const url = string(run.url, `${path} URL`);
    try { new URL(url); } catch { throw new Error(`${path} URL must be an absolute URL.`); }
    return {
      id, requestId, tabId: -1, imported: true,
      url: redactUrl(url), method: redactText(string(run.method, `${path} method`)),
      requestHeaders: redactHeaders(safeHeaders), input: redactValue(run.input),
      runId, threadId: optionalString("threadId"), protocolVersion: optionalString("protocolVersion"),
      contentType: optionalString("contentType"),
      status: run.status === undefined ? undefined : number(run.status, `${path} status`),
      transport: choice<TransportKind>(run.transport, ["sse", "eventsource", "unknown"], `${path} transport`),
      statusLabel: choice<RunStatus>(run.statusLabel, ["running", "finished", "error", "truncated", "unsupported"], `${path} status`),
      startedAt: number(run.startedAt, `${path} startedAt`),
      endedAt: run.endedAt === undefined ? undefined : number(run.endedAt, `${path} endedAt`),
      events, diagnostics, droppedEvents: number(run.droppedEvents, `${path} droppedEvents`),
      dropWarned: run.dropWarned === true
    };
  });
}

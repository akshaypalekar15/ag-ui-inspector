import {
  eventFamily,
  isTerminalEvent,
  validateEvent,
  validateStatefulEvent,
  type AgUiEvent
} from "../lib/agui";
import { parseAgUiFrame, SseStreamDecoder, type SseParseResult } from "../lib/sse";
import { ChunkRecorder, type ChunkInput } from "../lib/chunkTrace";
import { redactHeaders, redactRawFrame, redactUrl, redactValue } from "../shared/redaction";
import type {
  CapturedEvent,
  CapturedRun,
  Diagnostic,
  InspectorState,
  RunSummary,
  StatePatchMeta,
  StoreChange,
  TransportKind
} from "../shared/types";

const MAX_RUNS = 100;
const MAX_EVENTS_PER_RUN = 2000;
const MAX_DIAGNOSTICS = 500;
const MAX_SEEN_FRAME_KEYS = 5000;
const PERSIST_KEY = "agui-inspector:state";
const PERSIST_DELAY_MS = 250;

type InternalRun = CapturedRun & { key: string };
type FrameSource = "stream" | "eventsource";
type PublicMeta = NonNullable<StatePatchMeta>;

interface PersistedState {
  tabs: Record<string, InspectorState>;
}

interface TrackedRequest {
  key: string;
  requestId: string;
  sessionKey: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  hasPostData: boolean;
  pendingInput?: Promise<void>;
  input?: unknown;
  candidate: boolean;
  status?: number;
  contentType?: string;
  transport: TransportKind;
  streamStarted: boolean;
  finalized: boolean;
  currentRunKey?: string;
  decoder: SseStreamDecoder | null;
  frameKeysBySource: Record<FrameSource, Set<string>>;
}

interface TabState {
  recorder?: ChunkRecorder;
  tabId: number;
  attached: boolean;
  captureError?: string;
  requests: Map<string, TrackedRequest>;
  runs: InternalRun[];
  runByKey: Map<string, InternalRun>;
  diagnostics: Diagnostic[];
  totalEvents: number;
  droppedEvents: number;
  pendingRemovedRunIds: string[];
}

interface EmitOptions {
  run?: InternalRun;
  runId?: string;
  events?: CapturedEvent[];
  diagnostics?: Diagnostic[];
  removedRunIds?: string[];
  reset?: boolean;
}

interface ConsumeResult {
  run?: InternalRun;
  events: CapturedEvent[];
  diagnostics: Diagnostic[];
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

function requestKey(sessionKey: string, requestId: string): string {
  return `${sessionKey}::${requestId}`;
}

function headerValue(headers: Record<string, string>, name: string): string {
  const target = name.toLowerCase();
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === target);
  return entry?.[1] ?? "";
}

function parseJson(value: string | undefined): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function looksLikeRunInput(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  return (
    (typeof input.threadId === "string" || typeof input.runId === "string") &&
    Array.isArray(input.messages)
  );
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sessionStorage(): chrome.storage.StorageArea | undefined {
  if (typeof chrome === "undefined") return undefined;
  return chrome.storage?.session;
}

function toSummary(run: InternalRun): RunSummary {
  const { key: _key, events: _events, diagnostics: _diagnostics, ...summary } = run;
  return clone(summary);
}

export class InspectorStore {
  private readonly tabs = new Map<number, TabState>();
  private readonly onChange: (change: StoreChange) => void;
  private readonly readyPromise: Promise<void>;
  private readonly persistTimers = new Map<number, number>();

  constructor(onChange: (change: StoreChange) => void) {
    this.onChange = onChange;
    this.readyPromise = this.hydrate();
  }

  ready(): Promise<void> {
    return this.readyPromise;
  }

  async flush(): Promise<void> {
    for (const [tabId, timer] of this.persistTimers) {
      clearTimeout(timer);
      await this.persist(tabId);
    }
  }

  getMeta(tabId: number): PublicMeta {
    const tab = this.getTab(tabId);
    return {
      attached: tab.attached,
      captureError: tab.captureError ?? null,
      totalEvents: tab.totalEvents,
      droppedEvents: tab.droppedEvents
    };
  }

  setAttached(tabId: number, attached: boolean, captureError?: string): void {
    const tab = this.getTab(tabId);
    tab.attached = attached;
    tab.captureError = captureError;
    this.emit(tabId, {});
  }

  clearError(tabId: number): void {
    const tab = this.getTab(tabId);
    tab.captureError = undefined;
    this.emit(tabId, {});
  }

  reportError(tabId: number, message: string): void {
    const diagnostic = this.recordDiagnostic(tabId, "error", message);
    this.emit(tabId, { diagnostics: [diagnostic] });
  }

  trackRequest(
    tabId: number,
    sessionKey: string,
    requestId: string,
    init: {
      url: string;
      method: string;
      headers: Record<string, string>;
      postData?: string;
    }
  ): void {
    const tab = this.getTab(tabId);
    const input = parseJson(init.postData);
    const acceptsSse = headerValue(init.headers, "accept").includes("text/event-stream");
    const candidate = acceptsSse || (init.method === "POST" && looksLikeRunInput(input));

    const key = requestKey(sessionKey, requestId);
    const replaced = tab.requests.get(key);
    if (replaced) tab.recorder?.finish(replaced, false);
    tab.requests.set(key, {
      key,
      requestId,
      sessionKey,
      url: redactUrl(init.url),
      method: init.method,
      headers: redactHeaders(init.headers),
      hasPostData: Boolean(init.postData),
      input: input === undefined ? undefined : redactValue(input),
      candidate,
      transport: "unknown",
      streamStarted: false,
      finalized: false,
      decoder: null,
      frameKeysBySource: { stream: new Set<string>(), eventsource: new Set<string>() }
    });
  }

  private fillRequestPostData(tabId: number, request: TrackedRequest, postData: string): void {
    if (request.hasPostData) return;
    request.hasPostData = true;
    const input = parseJson(postData);
    request.input = input === undefined ? undefined : redactValue(input);
    if (looksLikeRunInput(input)) request.candidate = true;

    const run = request.currentRunKey && this.getTab(tabId).runByKey.get(request.currentRunKey);
    if (run) {
      run.input = request.input;
      this.emit(tabId, { run });
    }
  }

  async fillRequestPostDataFromCapture(
    tabId: number,
    sessionKey: string,
    requestId: string,
    load: () => Promise<string | undefined>
  ): Promise<void> {
    const request = this.getRequest(tabId, sessionKey, requestId);
    if (!request || request.hasPostData || request.method === "GET") return;

    const pending = load().then(postData => {
      if (postData && this.getRequest(tabId, sessionKey, requestId) === request) {
        this.fillRequestPostData(tabId, request, postData);
      }
    }).catch(() => undefined);
    // Only unknown requests need the body to decide whether to start decoding.
    request.pendingInput = pending;
    if (!request.candidate) await pending;
  }

  setRecording(tabId: number, enabled: boolean): void {
    const tab = this.getTab(tabId);
    if (enabled) tab.recorder ??= new ChunkRecorder();
    else tab.recorder = undefined;
  }

  exportChunks(tabId: number, runId: string): string {
    const tab = this.getTab(tabId);
    const run = tab.runs.find(item => item.id === runId);
    if (!tab.recorder || !run) throw new Error("Select a recorded live run to export.");
    return tab.recorder.export(run);
  }

  recordChunk(tabId: number, sessionKey: string, chunk: ChunkInput): void {
    const recorder = this.getTab(tabId).recorder;
    if (!recorder) return;
    const request = this.getRequest(tabId, sessionKey, chunk.requestId);
    if (request) recorder.append(request, chunk);
  }

  markResponse(
    tabId: number,
    sessionKey: string,
    requestId: string,
    status: number,
    contentType: string,
    startMs = performance.now()
  ): void {
    const request = this.getRequest(tabId, sessionKey, requestId);
    if (!request || !request.candidate || request.finalized) return;

    request.status = status;
    request.contentType = contentType;
    const diagnostics: Diagnostic[] = [];

    if (contentType.includes("text/event-stream")) {
      request.transport = "sse";
      if (status === 200) {
        request.streamStarted = true;
        this.getTab(tabId).recorder?.start(request, startMs);
        request.decoder = new SseStreamDecoder();
        this.emit(tabId, {});
        return;
      }

      const run = this.ensureRun(tabId, request);
      run.status = status;
      run.contentType = contentType;
      run.statusLabel = status >= 400 ? "error" : "unsupported";
      run.endedAt = Date.now();
      diagnostics.push(
        this.recordDiagnostic(
          tabId,
          status >= 400 ? "error" : "warning",
          `SSE response returned HTTP ${status}`,
          request,
          run
        )
      );
      this.emit(tabId, { run, diagnostics });
      return;
    }

    const run = this.ensureRun(tabId, request);
    run.status = status;
    run.contentType = contentType;

    if (contentType.includes("protobuf")) {
      request.transport = "unknown";
      run.transport = "unknown";
      run.statusLabel = "unsupported";
      run.endedAt = Date.now();
      diagnostics.push(
        this.recordDiagnostic(
          tabId,
          "warning",
          "Protobuf transport is not supported in the MVP",
          request,
          run
        )
      );
    } else if (status >= 400) {
      run.statusLabel = "error";
      run.endedAt = Date.now();
      diagnostics.push(
        this.recordDiagnostic(
          tabId,
          "error",
          `Agent request rejected with HTTP ${status}`,
          request,
          run
        )
      );
    } else {
      run.statusLabel = "unsupported";
      run.endedAt = Date.now();
      diagnostics.push(
        this.recordDiagnostic(
          tabId,
          "warning",
          `Unexpected content type: ${contentType || "none"}`,
          request,
          run
        )
      );
    }

    this.emit(tabId, { run, diagnostics });
  }

  ingestSseChunk(
    tabId: number,
    sessionKey: string,
    requestId: string,
    chunk: string
  ): void {
    const request = this.getRequest(tabId, sessionKey, requestId);
    if (!request?.decoder || !request.streamStarted) return;

    const consumed = this.consumeResult(tabId, request, request.decoder.push(chunk), "stream");
    this.emit(tabId, {
      run: consumed.run,
      runId: consumed.run?.id,
      events: consumed.events,
      diagnostics: consumed.diagnostics
    });
  }

  ingestEventSourceData(
    tabId: number,
    sessionKey: string,
    requestId: string,
    data: string
  ): void {
    const request = this.getRequest(tabId, sessionKey, requestId);
    if (!request?.candidate) return;

    request.transport = "eventsource";
    if (request.status === undefined) request.status = 200;

    const consumed = this.consumeResult(
      tabId,
      request,
      parseAgUiFrame({ data, raw: `data: ${data}` }),
      "eventsource"
    );
    this.emit(tabId, {
      run: consumed.run,
      runId: consumed.run?.id,
      events: consumed.events,
      diagnostics: consumed.diagnostics
    });
  }

  shouldReadResponseBody(tabId: number, sessionKey: string, requestId: string): boolean {
    const request = this.getRequest(tabId, sessionKey, requestId);
    return Boolean(request?.candidate && request.transport === "sse" && request.streamStarted);
  }

  hasCapturedEvents(tabId: number, sessionKey: string, requestId: string): boolean {
    const request = this.getRequest(tabId, sessionKey, requestId);
    if (!request?.currentRunKey) return false;
    return (this.getTab(tabId).runByKey.get(request.currentRunKey)?.events.length ?? 0) > 0;
  }

  endCapture(tabId: number): void {
    const tab = this.getTab(tabId);
    for (const request of tab.requests.values()) tab.recorder?.finish(request, false);
    tab.requests.clear();
    for (const run of tab.runs) {
      if (run.statusLabel !== "running") continue;
      run.statusLabel = "truncated";
      run.endedAt = Date.now();
      const diagnostic = this.recordDiagnostic(
        tabId, "warning", "Capture stopped before the run finished", undefined, run
      );
      this.emit(tabId, { run, diagnostics: [diagnostic] });
    }
  }

  async finalizeRequest(tabId: number, sessionKey: string, requestId: string, failed = false): Promise<void> {
    const request = this.getRequest(tabId, sessionKey, requestId);
    if (!request || request.finalized) return;
    if (request.pendingInput) {
      await request.pendingInput;
      if (this.getRequest(tabId, sessionKey, requestId) !== request || request.finalized) return;
    }

    request.finalized = true;
    const consumed = request.decoder
      ? this.consumeResult(tabId, request, request.decoder.flush(), "stream")
      : { events: [] as CapturedEvent[], diagnostics: [] as Diagnostic[] };
    const diagnostics = [...consumed.diagnostics];
    const events = [...consumed.events];
    const tab = this.getTab(tabId);
    tab.requests.delete(request.key);
    let run = consumed.run ?? this.findRunForRequest(tabId, request);

    if (!run && request.candidate && request.status !== undefined && request.transport !== "unknown") {
      run = this.ensureRun(tabId, request);
      run.statusLabel = "unsupported";
      run.endedAt = Date.now();
      diagnostics.push(
        this.recordDiagnostic(
          tabId,
          "warning",
          `${request.transport.toUpperCase()} stream closed without any AG-UI events`,
          request,
          run
        )
      );
    }

    if (!run) {
      tab.recorder?.finish(request, false);
      this.emit(tabId, { events, diagnostics });
      return;
    }

    if (run.statusLabel === "running") {
      if (run.events.length === 0) {
        run.statusLabel = "unsupported";
        run.endedAt = Date.now();
        diagnostics.push(
          this.recordDiagnostic(
            tabId,
            "warning",
            "Stream closed without any AG-UI events",
            request,
            run
          )
        );
      } else {
        run.statusLabel = "truncated";
        run.endedAt = Date.now();
        diagnostics.push(
          this.recordDiagnostic(
            tabId,
            "error",
            "Stream closed without RUN_FINISHED or RUN_ERROR",
            request,
            run
          )
        );
      }
    }

    const terminal = run.statusLabel === "finished" || run.statusLabel === "error";
    tab.recorder?.finish(request, !failed && terminal);
    this.emit(tabId, { run, events, diagnostics });
  }

  snapshot(tabId: number | null): InspectorState {
    if (tabId === null) {
      return {
        tabId: null,
        attached: false,
        runs: [],
        diagnostics: [],
        totalEvents: 0,
        droppedEvents: 0
      };
    }

    const tab = this.getTab(tabId);
    return {
      tabId,
      attached: tab.attached,
      captureError: tab.captureError,
      runs: tab.runs.map(({ key: _key, ...run }) => clone(run)),
      diagnostics: clone(tab.diagnostics),
      totalEvents: tab.totalEvents,
      droppedEvents: tab.droppedEvents
    };
  }

  clear(tabId: number): void {
    const tab = this.getTab(tabId);
    if (tab.recorder) tab.recorder = new ChunkRecorder();
    tab.requests.clear();
    tab.runs = [];
    tab.runByKey.clear();
    tab.diagnostics = [];
    tab.totalEvents = 0;
    tab.droppedEvents = 0;
    tab.pendingRemovedRunIds = [];
    this.emit(tabId, { reset: true });
  }

  private consumeResult(
    tabId: number,
    request: TrackedRequest,
    result: SseParseResult,
    source: FrameSource
  ): ConsumeResult {
    const diagnostics: Diagnostic[] = [];
    const events: CapturedEvent[] = [];
    let latestRun: InternalRun | undefined;

    for (const { event } of result.decoded) {
      const safeEvent = redactValue(event) as AgUiEvent;
      const payload = JSON.stringify(safeEvent);
      const safeFrame = `data: ${payload}\n\n`;
      const key = `frame|${safeEvent.type}|${payload}`;
      if (this.markSeen(request, key, source)) continue;

      const consumed = this.ingestEvent(tabId, request, safeEvent, safeFrame);
      latestRun = consumed.run;
      events.push(...consumed.events);
      diagnostics.push(...consumed.diagnostics);
    }

    for (const error of result.errors) {
      const key = `error|${error}`;
      if (this.markSeen(request, key, source)) continue;
      diagnostics.push(this.recordDiagnostic(tabId, "error", error, request, latestRun));
    }

    return { run: latestRun, events, diagnostics };
  }

  private ingestEvent(
    tabId: number,
    request: TrackedRequest,
    event: AgUiEvent,
    rawFrame: string
  ): ConsumeResult {
    const run = this.ensureRun(tabId, request, event);
    const position = run.events.length + 1;
    const events: CapturedEvent[] = [];
    const diagnostics: Diagnostic[] = [];

    const problems = [
      ...validateEvent(event, position),
      ...validateStatefulEvent(
        run.events.map((item) => item.event),
        event,
        position
      )
    ];
    for (const problem of problems) {
      diagnostics.push(this.recordDiagnostic(tabId, "warning", problem, request, run));
    }

    if (typeof event.threadId === "string") run.threadId = event.threadId;
    if (typeof event.runId === "string") run.runId = event.runId;
    if (typeof event.protocolVersion === "string") run.protocolVersion = event.protocolVersion;

    const terminal = isTerminalEvent(event);
    if (terminal) {
      run.statusLabel = event.type === "RUN_ERROR" ? "error" : "finished";
      run.endedAt = Date.now();
    }

    if (run.events.length >= MAX_EVENTS_PER_RUN) {
      run.droppedEvents += 1;
      this.getTab(tabId).droppedEvents += 1;
      if (!run.dropWarned) {
        run.dropWarned = true;
        diagnostics.push(
          this.recordDiagnostic(
            tabId,
            "warning",
            `Event cap reached (${MAX_EVENTS_PER_RUN}); later events are counted but not stored`,
            request,
            run
          )
        );
      }
      return { run, events, diagnostics };
    }

    const captured: CapturedEvent = {
      id: makeId("evt"),
      requestId: request.requestId,
      seq: run.events.length + 1,
      receivedAt: Date.now(),
      event,
      rawFrame
    };
    run.events.push(captured);
    events.push(captured);

    this.getTab(tabId).totalEvents += 1;

    if (eventFamily(event.type) === "passthrough") {
      diagnostics.push(
        this.recordDiagnostic(
          tabId,
          "info",
          `${event.type} payload preserved as raw data`,
          request,
          run
        )
      );
    }

    return { run, events, diagnostics };
  }

  private ensureRun(tabId: number, request: TrackedRequest, event?: AgUiEvent): InternalRun {
    const tab = this.getTab(tabId);

    if (event?.type === "RUN_STARTED") {
      const baseKey =
        typeof event.runId === "string"
          ? `${request.key}::${event.runId}`
          : `${request.key}::${makeId("run")}`;
      let key = baseKey;
      let existing = tab.runByKey.get(key);

      if (existing && existing.events.length > 0) {
        let suffix = 2;
        while (tab.runByKey.has(`${baseKey}#${suffix}`)) suffix += 1;
        key = `${baseKey}#${suffix}`;
        existing = undefined;
      }

      if (existing) {
        request.currentRunKey = key;
        return existing;
      }
      return this.createRun(tab, request, key, event);
    }

    const current = request.currentRunKey ? tab.runByKey.get(request.currentRunKey) : undefined;
    if (current) return current;

    const lastRun = this.findRunForRequest(tabId, request);
    if (lastRun && lastRun.statusLabel === "running") {
      request.currentRunKey = lastRun.key;
      return lastRun;
    }

    return this.createRun(tab, request, `${request.key}::${makeId("implicit")}`);
  }

  private createRun(
    tab: TabState,
    request: TrackedRequest,
    key: string,
    event?: AgUiEvent
  ): InternalRun {
    const run: InternalRun = {
      key,
      id: makeId("run"),
      tabId: tab.tabId,
      requestId: request.requestId,
      url: request.url,
      method: request.method,
      status: request.status,
      contentType: request.contentType,
      requestHeaders: request.headers,
      input: request.input,
      threadId: typeof event?.threadId === "string" ? event.threadId : undefined,
      runId: typeof event?.runId === "string" ? event.runId : undefined,
      protocolVersion: typeof event?.protocolVersion === "string" ? event.protocolVersion : undefined,
      transport: request.transport,
      statusLabel: "running",
      startedAt: Date.now(),
      events: [],
      diagnostics: [],
      droppedEvents: 0,
      dropWarned: false
    };

    tab.recorder?.link(request, run);
    tab.runs.unshift(run);
    tab.runByKey.set(key, run);

    while (tab.runs.length > MAX_RUNS) {
      const removed = tab.runs.pop();
      if (removed) {
        tab.recorder?.release(removed);
        tab.runByKey.delete(removed.key);
        tab.pendingRemovedRunIds.push(removed.id);
      }
    }

    request.currentRunKey = key;
    return run;
  }

  private findRunForRequest(tabId: number, request: TrackedRequest): InternalRun | undefined {
    const tab = this.getTab(tabId);
    return [...tab.runByKey.values()]
      .reverse()
      .find((run) => run.requestId === request.requestId);
  }

  private recordDiagnostic(
    tabId: number,
    level: Diagnostic["level"],
    message: string,
    request?: TrackedRequest,
    run?: InternalRun
  ): Diagnostic {
    const diagnostic: Diagnostic = {
      id: makeId("diag"),
      requestId: request?.requestId,
      runId: run?.runId,
      level,
      message,
      timestamp: Date.now()
    };

    const tab = this.getTab(tabId);
    tab.diagnostics.unshift(diagnostic);
    if (run) run.diagnostics.unshift(diagnostic);

    while (tab.diagnostics.length > MAX_DIAGNOSTICS) tab.diagnostics.pop();
    while (run && run.diagnostics.length > MAX_DIAGNOSTICS) run.diagnostics.pop();

    return diagnostic;
  }

  private markSeen(request: TrackedRequest, key: string, source: FrameSource): boolean {
    const otherSource: FrameSource = source === "stream" ? "eventsource" : "stream";
    if (request.frameKeysBySource[otherSource].has(key)) return true;

    const ownKeys = request.frameKeysBySource[source];
    if (ownKeys.size >= MAX_SEEN_FRAME_KEYS) {
      const oldest = ownKeys.values().next().value;
      if (oldest !== undefined) ownKeys.delete(oldest);
    }
    ownKeys.add(key);
    return false;
  }

  private getTab(tabId: number): TabState {
    let tab = this.tabs.get(tabId);
    if (!tab) {
      tab = {
        tabId,
        attached: false,
        requests: new Map(),
        runs: [],
        runByKey: new Map(),
        diagnostics: [],
        totalEvents: 0,
        droppedEvents: 0,
        pendingRemovedRunIds: []
      };
      this.tabs.set(tabId, tab);
    }
    return tab;
  }

  private getRequest(tabId: number, sessionKey: string, requestId: string): TrackedRequest | undefined {
    return this.getTab(tabId).requests.get(requestKey(sessionKey, requestId));
  }

  private async hydrate(): Promise<void> {
    const area = sessionStorage();
    if (!area) return;

    try {
      const stored = await area.get(PERSIST_KEY);
      const persisted = stored[PERSIST_KEY] as PersistedState | undefined;
      if (!persisted?.tabs) return;

      for (const [tabKey, state] of Object.entries(persisted.tabs)) {
        const tabId = Number(tabKey);
        if (!Number.isFinite(tabId)) continue;

        const tab = this.getTab(tabId);
        tab.attached = false;
        tab.captureError = undefined;
        tab.runs = (state?.runs ?? []).map((run): InternalRun => {
          const restored = clone(run);
          for (const item of restored.events) item.rawFrame = redactRawFrame(item.rawFrame);
          return { ...restored, key: `hydrated::${run.id}` };
        });
        tab.runByKey = new Map(tab.runs.map((run) => [run.key, run]));
        tab.diagnostics = clone(state?.diagnostics ?? []);
        tab.totalEvents = state?.totalEvents ?? 0;
        tab.droppedEvents = state?.droppedEvents ?? 0;
      }
    } catch {
      return;
    }
  }

  private schedulePersist(tabId: number): void {
    if (!sessionStorage() || this.persistTimers.has(tabId)) return;

    const timer = setTimeout(() => {
      this.persistTimers.delete(tabId);
      void this.persist(tabId);
    }, PERSIST_DELAY_MS);
    this.persistTimers.set(tabId, timer);
  }

  private async persist(tabId: number): Promise<void> {
    const area = sessionStorage();
    if (!area) return;

    try {
      const stored = await area.get(PERSIST_KEY);
      const persisted = (stored[PERSIST_KEY] as PersistedState | undefined) ?? { tabs: {} };
      const snapshot = this.snapshot(tabId);
      snapshot.attached = false;
      snapshot.captureError = undefined;

      await area.set({
        [PERSIST_KEY]: {
          tabs: {
            ...persisted.tabs,
            [String(tabId)]: snapshot
          }
        }
      });
    } catch {
      return;
    }
  }

  private emit(tabId: number, options: EmitOptions): void {
    const tab = this.getTab(tabId);
    const removedRunIds = [...tab.pendingRemovedRunIds, ...(options.removedRunIds ?? [])];
    tab.pendingRemovedRunIds = [];

    const change: StoreChange = {
      tabId,
      runId: options.run?.id ?? options.runId,
      events: options.events?.map((item) => clone(item)),
      diagnostics: options.diagnostics?.map((item) => clone(item)) ?? [],
      removedRunIds: removedRunIds.length ? [...new Set(removedRunIds)] : undefined,
      reset: options.reset
    };
    if (options.run) change.run = toSummary(options.run);
    this.onChange(change);
    this.schedulePersist(tabId);
  }
}

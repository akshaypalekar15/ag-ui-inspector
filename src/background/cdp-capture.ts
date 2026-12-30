import { InspectorStore } from "./store";
import { isInspectablePage } from "../shared/inspectablePage";

type DebuggerTarget = chrome.debugger.Debuggee & { sessionId?: string };

interface RequestWillBeSentParams {
  requestId: string;
  request: {
    url: string;
    method: string;
    headers: Record<string, string>;
    postData?: string;
  };
}

interface ResponseReceivedParams {
  timestamp?: number;
  requestId: string;
  response: {
    status: number;
    headers: Record<string, string>;
    mimeType?: string;
  };
}

interface DataReceivedParams {
  timestamp?: number;
  requestId: string;
  data?: string;
}

interface EventSourceMessageParams {
  requestId: string;
  data: string;
}

interface LoadingParams {
  requestId: string;
}

interface AttachedToTargetParams {
  sessionId?: string;
  targetInfo?: { type?: string };
}

interface StreamResourceResult {
  bufferedData: string;
}

interface StreamState {
  decoder: TextDecoder;
  ready?: Promise<void>;
}

interface PostDataResult {
  postData: string;
}

interface ResponseBodyResult {
  body: string;
  base64Encoded?: boolean;
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function timestampMs(timestamp?: number): number {
  return timestamp === undefined ? performance.now() : timestamp * 1000;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class CdpCapture {
  private readonly attached = new Set<number>();
  private readonly attachPromises = new Map<number, Promise<void>>();
  private readonly detachPromises = new Map<number, Promise<void>>();
  private readonly streams = new Map<string, StreamState>();
  private readonly sessionTabIds = new Map<string, number>();

  constructor(private readonly store: InspectorStore) {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      void this.handleEvent(source as DebuggerTarget, method, params);
    });

    chrome.debugger.onDetach.addListener((source) => {
      const target = source as DebuggerTarget;
      const tabId = this.tabIdFor(target);
      if (tabId === undefined) return;
      this.forget(tabId);
      this.store.setAttached(tabId, false, "Debugging stopped. Select Attach to resume capture.");
    });
  }

  isAttached(tabId: number): boolean {
    return this.attached.has(tabId);
  }

  async attach(tabId: number): Promise<void> {
    const detaching = this.detachPromises.get(tabId);
    if (detaching) await detaching;
    const pending = this.attachPromises.get(tabId);
    if (pending) return pending;
    if (this.attached.has(tabId)) return;

    const promise = this.attachInternal(tabId);
    this.attachPromises.set(tabId, promise);
    try {
      await promise;
    } finally {
      if (this.attachPromises.get(tabId) === promise) this.attachPromises.delete(tabId);
    }
  }

  private async attachInternal(tabId: number): Promise<void> {
    const tab = await chrome.tabs.get(tabId);
    if (!isInspectablePage(tab.url)) {
      throw new Error("Select an HTTP or HTTPS page to inspect its AG-UI traffic.");
    }
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch (error) {
      throw new Error(
        `Chrome blocked debugging. Check site or browser restrictions, then select Attach to retry. ${errorMessage(error)}`
      );
    }
    this.attached.add(tabId);
    this.sessionTabIds.set(`tab-${tabId}`, tabId);
    const session: DebuggerTarget = { tabId };
    try {
      await this.send(session, "Network.enable");
    } catch (error) {
      await this.detachInternal(tabId);
      throw new Error(`Could not enable network capture. Select Attach to retry. ${errorMessage(error)}`);
    }
    if (!this.attached.has(tabId)) return;
    this.store.setAttached(tabId, true);
    await this.send(session, "Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: "iframe", exclude: false }]
    }).catch(() => undefined);
  }

  async detach(tabId: number): Promise<void> {
    const pending = this.detachPromises.get(tabId);
    if (pending) return pending;
    const attaching = this.attachPromises.get(tabId);
    const promise = attaching
      ? attaching.catch(() => undefined).then(() => this.detachInternal(tabId))
      : this.detachInternal(tabId);
    this.detachPromises.set(tabId, promise);
    try {
      await promise;
    } finally {
      this.detachPromises.delete(tabId);
    }
  }

  private async detachInternal(tabId: number): Promise<void> {
    if (!this.attached.has(tabId)) return;
    await chrome.debugger.detach({ tabId });
    this.forget(tabId);
    this.store.setAttached(tabId, false);
  }

  clearDecoders(tabId: number): void {
    const prefix = `${tabId}:`;
    for (const key of this.streams.keys()) {
      if (key.startsWith(prefix)) this.streams.delete(key);
    }
  }

  forget(tabId: number): void {
    this.attached.delete(tabId);
    this.store.endCapture(tabId);
    this.attachPromises.delete(tabId);
    this.clearDecoders(tabId);
    for (const [key, value] of this.sessionTabIds) {
      if (value === tabId || key === `tab-${tabId}`) this.sessionTabIds.delete(key);
    }
  }

  private async handleEvent(
    source: DebuggerTarget,
    method: string,
    params?: object
  ): Promise<void> {
    try {
      await this.handleEventInternal(source, method, params);
    } catch (error) {
      const tabId = this.tabIdFor(source) ?? source.tabId;
      if (tabId !== undefined) {
        this.store.reportError(tabId, `CDP ${method} failed: ${errorMessage(error)}`);
      }
    }
  }

  private async handleEventInternal(
    source: DebuggerTarget,
    method: string,
    params?: object
  ): Promise<void> {
    const tabId = this.tabIdFor(source);
    if (tabId === undefined || !this.attached.has(tabId)) return;

    const sessionKey = `${tabId}:${source.sessionId ?? "root"}`;

    if (method === "Target.attachedToTarget") {
      const attached = params as AttachedToTargetParams;
      if (attached.sessionId) {
        this.sessionTabIds.set(attached.sessionId, tabId);
        if (attached.targetInfo?.type === "iframe") {
          await this.send({ tabId, sessionId: attached.sessionId }, "Network.enable").catch(
            () => undefined
          );
        }
      }
      return;
    }

    if (method === "Target.detachedFromTarget") {
      const detached = params as { sessionId?: string } | undefined;
      if (detached?.sessionId) this.sessionTabIds.delete(detached.sessionId);
      return;
    }

    if (!params) return;

    if (method === "Network.requestWillBeSent") {
      const event = params as RequestWillBeSentParams;
      this.store.trackRequest(tabId, sessionKey, event.requestId, {
        url: event.request.url,
        method: event.request.method,
        headers: event.request.headers ?? {},
        postData: event.request.postData
      });

      await this.loadRequestInput(source, tabId, sessionKey, event.requestId);
      return;
    }

    if (method === "Network.responseReceived") {
      const event = params as ResponseReceivedParams;
      const contentType =
        event.response.mimeType || this.headerValue(event.response.headers, "content-type");
      const startMs = timestampMs(event.timestamp);
      const input = this.loadRequestInput(source, tabId, sessionKey, event.requestId);
      if (!contentType.includes("text/event-stream")) {
        await input;
        if (!this.attached.has(tabId)) return;
        this.store.markResponse(tabId, sessionKey, event.requestId, event.response.status, contentType);
        return;
      }

      const key = `${sessionKey}::${event.requestId}`;
      const stream: StreamState = { decoder: new TextDecoder() };
      this.streams.set(key, stream);
      // Register the barrier before yielding. CDP may deliver live bytes or EOF
      // while the command returning the buffered prefix is still in flight.
      stream.ready = input.then(async () => {
        if (this.streams.get(key) !== stream) return;
        this.store.markResponse(tabId, sessionKey, event.requestId, event.response.status, contentType, startMs);
        if (!this.store.shouldReadResponseBody(tabId, sessionKey, event.requestId)) return;
        const result = await this.send(source, "Network.streamResourceContent", { requestId: event.requestId })
          .catch(() => undefined) as StreamResourceResult | undefined;
        if (result?.bufferedData && this.streams.get(key) === stream) {
          this.consumeBytes(tabId, sessionKey, event.requestId, stream.decoder, result.bufferedData, startMs, "buffered");
        }
      });
      try {
        await stream.ready;
      } finally {
        stream.ready = undefined;
      }
      return;
    }

    if (method !== "Network.dataReceived" && method !== "Network.eventSourceMessageReceived" &&
        method !== "Network.loadingFinished" && method !== "Network.loadingFailed") return;

    const { requestId } = params as LoadingParams;
    const key = `${sessionKey}::${requestId}`;
    const stream = this.streams.get(key);
    const timeMs = timestampMs((params as DataReceivedParams).timestamp);
    if (stream?.ready) {
      await stream.ready;
      if (this.streams.get(key) !== stream) return;
    }

    if (method === "Network.dataReceived") {
      const event = params as DataReceivedParams;
      if (stream && event.data) {
        this.consumeBytes(tabId, sessionKey, requestId, stream.decoder, event.data, timeMs, "data");
      }
      return;
    }

    if (method === "Network.eventSourceMessageReceived") {
      const event = params as EventSourceMessageParams;
      this.store.ingestEventSourceData(tabId, sessionKey, event.requestId, event.data);
      return;
    }

    if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      const event = params as LoadingParams;
      if (stream) {
        const tail = stream.decoder.decode();
        if (tail) this.store.ingestSseChunk(tabId, sessionKey, event.requestId, tail);
        this.streams.delete(key);
      }

      if (
        method === "Network.loadingFinished" &&
        this.store.shouldReadResponseBody(tabId, sessionKey, event.requestId) &&
        !this.store.hasCapturedEvents(tabId, sessionKey, event.requestId)
      ) {
        await this.send(source, "Network.getResponseBody", { requestId: event.requestId })
          .then((result) => {
            const body = result as ResponseBodyResult | undefined;
            if (!body?.body) return;
            const text = body.base64Encoded
              ? new TextDecoder("utf-8").decode(base64ToBytes(body.body))
              : body.body;
            this.store.ingestSseChunk(tabId, sessionKey, event.requestId, text);
          })
          .catch(() => undefined);
      }

      await this.store.finalizeRequest(tabId, sessionKey, event.requestId, method === "Network.loadingFailed");
    }
  }

  private loadRequestInput(source: DebuggerTarget, tabId: number, sessionKey: string, requestId: string) {
    return this.store.fillRequestPostDataFromCapture(tabId, sessionKey, requestId, async () => {
      const result = await this.send(source, "Network.getRequestPostData", { requestId });
      return (result as PostDataResult | undefined)?.postData;
    });
  }

  private async send(
    session: DebuggerTarget,
    method: string,
    params?: object
  ): Promise<object | undefined> {
    return chrome.debugger.sendCommand(session, method, params);
  }

  private tabIdFor(source: DebuggerTarget): number | undefined {
    if (source.tabId !== undefined) return source.tabId;
    if (source.sessionId !== undefined) {
      const mapped = this.sessionTabIds.get(source.sessionId);
      if (mapped !== undefined) return mapped;
    }
    if (source.targetId) return this.sessionTabIds.get(source.targetId);
    return undefined;
  }

  private headerValue(headers: Record<string, string>, name: string): string {
    const target = name.toLowerCase();
    const entry = Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === target);
    return entry?.[1] ?? "";
  }

  private consumeBytes(
    tabId: number,
    sessionKey: string,
    requestId: string,
    decoder: TextDecoder,
    base64: string,
    timeMs: number,
    source: "buffered" | "data"
  ): void {
    const bytes = base64ToBytes(base64);
    this.store.recordChunk(tabId, sessionKey, { requestId, timeMs, source, base64, byteLength: bytes.byteLength });
    const text = decoder.decode(bytes, { stream: true });
    if (text) this.store.ingestSseChunk(tabId, sessionKey, requestId, text);
  }
}

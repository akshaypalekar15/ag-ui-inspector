import { InspectorStore } from "./store";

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
  requestId: string;
  response: {
    status: number;
    headers: Record<string, string>;
    mimeType?: string;
  };
}

interface DataReceivedParams {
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

function decodeBase64With(decoder: TextDecoder, value: string): string {
  return decoder.decode(base64ToBytes(value), { stream: true });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class CdpCapture {
  private readonly attached = new Set<number>();
  private readonly attachPromises = new Map<number, Promise<void>>();
  private readonly textDecoders = new Map<string, TextDecoder>();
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
      this.store.setAttached(tabId, false, "Debugger detached");
    });
  }

  isAttached(tabId: number): boolean {
    return this.attached.has(tabId);
  }

  async attach(tabId: number): Promise<void> {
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
    await chrome.debugger.attach({ tabId }, "1.3");
    this.attached.add(tabId);
    this.sessionTabIds.set(`tab-${tabId}`, tabId);
    this.store.setAttached(tabId, true);

    const session: DebuggerTarget = { tabId };
    await this.send(session, "Network.enable");
    await this.send(session, "Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: "iframe", exclude: false }]
    }).catch(() => undefined);
  }

  async detach(tabId: number): Promise<void> {
    if (!this.attached.has(tabId)) return;
    await chrome.debugger.detach({ tabId });
    this.forget(tabId);
    this.store.setAttached(tabId, false);
  }

  clearDecoders(tabId: number): void {
    const prefix = `${tabId}:`;
    for (const key of [...this.textDecoders.keys()]) {
      if (key.startsWith(prefix)) this.textDecoders.delete(key);
    }
  }

  forget(tabId: number): void {
    this.attached.delete(tabId);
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

      if (event.request.method !== "GET" && !event.request.postData) {
        void this.send(source, "Network.getRequestPostData", { requestId: event.requestId })
          .then((result) => {
            const postData = (result as PostDataResult | undefined)?.postData;
            if (postData) {
              void this.store.fillRequestPostData(tabId, sessionKey, event.requestId, postData);
            }
          })
          .catch(() => undefined);
      }
      return;
    }

    if (method === "Network.responseReceived") {
      const event = params as ResponseReceivedParams;
      const contentType =
        event.response.mimeType || this.headerValue(event.response.headers, "content-type");
      await this.store
        .fillRequestPostDataFromCapture(tabId, sessionKey, event.requestId, async () => {
          const result = await this.send(source, "Network.getRequestPostData", {
            requestId: event.requestId
          });
          return (result as PostDataResult | undefined)?.postData;
        })
        .catch(() => undefined);
      this.store.markResponse(tabId, sessionKey, event.requestId, event.response.status, contentType);

      if (contentType.includes("text/event-stream")) {
        void this.send(source, "Network.streamResourceContent", { requestId: event.requestId })
          .then((result) => {
            const buffered = (result as StreamResourceResult | undefined)?.bufferedData;
            if (buffered) {
              const key = `${sessionKey}::${event.requestId}`;
              const text = decodeBase64With(this.getTextDecoder(key), buffered);
              this.store.ingestSseChunk(tabId, sessionKey, event.requestId, text);
            }
          })
          .catch(() => undefined);
      }
      return;
    }

    if (method === "Network.dataReceived") {
      const event = params as DataReceivedParams;
      if (!event.data) return;
      const key = `${sessionKey}::${event.requestId}`;
      const text = decodeBase64With(this.getTextDecoder(key), event.data);
      this.store.ingestSseChunk(tabId, sessionKey, event.requestId, text);
      return;
    }

    if (method === "Network.eventSourceMessageReceived") {
      const event = params as EventSourceMessageParams;
      this.store.ingestEventSourceData(tabId, sessionKey, event.requestId, event.data);
      return;
    }

    if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      const event = params as LoadingParams;
      const key = `${sessionKey}::${event.requestId}`;
      const decoder = this.textDecoders.get(key);

      if (decoder) {
        const tail = decoder.decode();
        if (tail) this.store.ingestSseChunk(tabId, sessionKey, event.requestId, tail);
        this.textDecoders.delete(key);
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

      this.store.finalizeRequest(tabId, sessionKey, event.requestId);
    }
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

  private getTextDecoder(key: string): TextDecoder {
    let decoder = this.textDecoders.get(key);
    if (!decoder) {
      decoder = new TextDecoder("utf-8");
      this.textDecoders.set(key, decoder);
    }
    return decoder;
  }
}

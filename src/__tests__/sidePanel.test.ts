import { afterEach, describe, expect, it, vi } from "vitest";
import { observeInspectedTab } from "../panel/inspectedTab";
import { registerInspectorMenu } from "../background/context-menu";
import { CdpCapture } from "../background/cdp-capture";
import { InspectorStore } from "../background/store";
import { chunkErrorReducer } from "../panel/hooks/useInspectorPort";

function browserEvent() {
  const listeners = new Set<(...args: any[]) => void>();
  return {
    addListener: (callback: (...args: any[]) => void) => listeners.add(callback),
    removeListener: (callback: (...args: any[]) => void) => listeners.delete(callback),
    emit: (...args: any[]) => listeners.forEach(callback => callback(...args))
  };
}

function installBrowser() {
  const browser = {
    devtools: { inspectedWindow: { tabId: 42 } },
    windows: { getCurrent: vi.fn().mockResolvedValue({ id: 7 }) },
    tabs: {
      get: vi.fn().mockResolvedValue({ id: 42, url: "https://example.test" }),
      query: vi.fn().mockResolvedValue([{ id: 11, url: "https://example.test" }]),
      onActivated: browserEvent(), onUpdated: browserEvent(), onReplaced: browserEvent(),
      onRemoved: browserEvent()
    },
    debugger: {
      onEvent: browserEvent(), onDetach: browserEvent(),
      attach: vi.fn(), detach: vi.fn(), sendCommand: vi.fn().mockResolvedValue({})
    },
    runtime: { onInstalled: browserEvent(), onConnect: browserEvent() },
    contextMenus: {
      onClicked: browserEvent(), create: vi.fn(),
      removeAll: vi.fn((done: () => void) => done())
    },
    sidePanel: { open: vi.fn().mockResolvedValue(undefined) }
  };
  vi.stubGlobal("chrome", browser);
  return browser;
}

async function settle() { await new Promise(resolve => setTimeout(resolve, 0)); }
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function startWorker() {
  vi.useFakeTimers();
  vi.stubGlobal("self", globalThis);
  const browser = installBrowser();
  vi.resetModules();
  await import("../background/sw");
  function connect(tabId: number) {
    const port = {
      name: "agui-panel", onMessage: browserEvent(), onDisconnect: browserEvent(), postMessage: vi.fn()
    };
    browser.runtime.onConnect.emit(port);
    port.onMessage.emit({ type: "initialize", tabId });
    return port;
  }
  return { browser, connect };
}

describe("shared inspector capture", () => {
  it("clears only the raw export error on success, Clear or recording reset", () => {
    const error = chunkErrorReducer("", { type: "chunk-error", message: "Unavailable" });
    expect(error).toBe("Unavailable");
    expect(chunkErrorReducer(error, { type: "chunk-export", jsonl: "{}" })).toBe("");
    expect(chunkErrorReducer(error, { type: "clear", tabId: 42 })).toBe("");
    expect(chunkErrorReducer(error, { type: "recording", enabled: false })).toBe("");
    expect(chunkErrorReducer(error, { type: "meta-updated", meta: { attached: true } })).toBe(error);
  });

  it("retains consent on reload and revokes it for both panels when the port changes", async () => {
    const { browser, connect } = await startWorker();
    const panels = [connect(42), connect(42)];
    for (const panel of panels) panel.onMessage.emit({ type: "record-chunks", tabId: 42, enabled: true });
    await vi.advanceTimersByTimeAsync(100);
    browser.tabs.onUpdated.emit(42, { status: "loading" }, { url: "https://example.test/next" });
    for (const panel of panels) {
      expect(panel.postMessage).toHaveBeenCalledWith({ type: "recording", enabled: true });
      expect(panel.postMessage).not.toHaveBeenCalledWith({ type: "recording", enabled: false });
    }
    browser.tabs.onUpdated.emit(42, { url: "https://example.test:8080/next" });
    for (const panel of panels) {
      expect(panel.postMessage).toHaveBeenLastCalledWith({ type: "recording", enabled: false });
      panel.onMessage.emit({ type: "export-chunks", tabId: 42, runId: "run" });
    }
    await vi.advanceTimersByTimeAsync(1);
    for (const panel of panels) {
      expect(panel.postMessage).toHaveBeenCalledWith({ type: "chunk-error", message: "Enable raw recording first." });
    }
  });

  it("ignores a pending recording grant after cross-origin navigation", async () => {
    const { browser, connect } = await startWorker();
    const panel = connect(42);
    await vi.advanceTimersByTimeAsync(100);
    let finish!: (tab: object) => void;
    browser.tabs.get.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    panel.onMessage.emit({ type: "record-chunks", tabId: 42, enabled: true });
    await vi.advanceTimersByTimeAsync(1);
    browser.tabs.onUpdated.emit(42, { url: "https://other.test/" });
    finish({ url: "https://example.test/" });
    await vi.advanceTimersByTimeAsync(1);
    expect(panel.postMessage).toHaveBeenLastCalledWith({ type: "recording", enabled: false });
  });

  it("shares raw recording only with opted-in panels and purges it when the last recorder closes", async () => {
    const { browser, connect } = await startWorker();
    const recorder = connect(42);
    const viewer = connect(42);
    recorder.onMessage.emit({ type: "record-chunks", tabId: 42, enabled: true });
    await vi.advanceTimersByTimeAsync(100);
    const emit = (method: string, params: object) =>
      browser.debugger.onEvent.emit({ tabId: 42 }, method, { requestId: "stream", ...params });
    emit("Network.requestWillBeSent", {
      request: { method: "GET", url: "https://example.test", headers: { accept: "text/event-stream" } }
    });
    emit("Network.responseReceived", { response: { status: 200, mimeType: "text/event-stream" } });
    const data = btoa('data: {"type":"RUN_STARTED","runId":"one","threadId":"t","password":"private"}\n\n');
    emit("Network.dataReceived", { data });
    await vi.advanceTimersByTimeAsync(100);
    const run = viewer.postMessage.mock.calls.find(([message]) => message.type === "run-updated")?.[0].run;
    expect(run.runId).toBe("one");
    const request = { type: "export-chunks", tabId: 42, runId: run.id };
    viewer.onMessage.emit(request);
    recorder.onMessage.emit(request);
    await vi.advanceTimersByTimeAsync(1);
    expect(viewer.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "chunk-error" }));
    expect(JSON.stringify(viewer.postMessage.mock.calls)).not.toContain(data);
    expect(recorder.postMessage).toHaveBeenLastCalledWith({
      type: "chunk-export", jsonl: expect.stringContaining(data)
    });
    recorder.onDisconnect.emit();
    viewer.onMessage.emit({ type: "record-chunks", tabId: 42, enabled: true });
    await vi.advanceTimersByTimeAsync(1);
    viewer.onMessage.emit(request);
    await vi.advanceTimersByTimeAsync(1);
    expect(viewer.postMessage).toHaveBeenLastCalledWith({
      type: "chunk-error", message: expect.stringContaining("No CDP chunks")
    });
  });

  it("detaches only after the last panel for the tab closes", async () => {
    const { browser, connect } = await startWorker();
    const first = connect(42);
    const second = connect(42);
    await vi.advanceTimersByTimeAsync(100);
    expect(browser.debugger.attach).toHaveBeenCalledTimes(1);
    first.onDisconnect.emit();
    await vi.advanceTimersByTimeAsync(100);
    expect(browser.debugger.detach).not.toHaveBeenCalled();
    second.onDisconnect.emit();
    await vi.advanceTimersByTimeAsync(100);
    expect(browser.debugger.detach).toHaveBeenCalledExactlyOnceWith({ tabId: 42 });
  });

  it("releases a slow attachment after switching to another tab", async () => {
    const { browser, connect } = await startWorker();
    let finish!: () => void;
    browser.debugger.attach.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const old = connect(42);
    await vi.advanceTimersByTimeAsync(1);
    old.onDisconnect.emit();
    const current = connect(43);
    await vi.advanceTimersByTimeAsync(100);
    finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(browser.debugger.detach).toHaveBeenCalledExactlyOnceWith({ tabId: 42 });
    expect(current.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ attached: true })
    }));
  });

  it("clears the sole attachment error on retry without a sticky panel notice", async () => {
    const { browser, connect } = await startWorker();
    browser.debugger.attach.mockRejectedValueOnce(new Error("Denied"));
    const port = connect(42);
    await vi.advanceTimersByTimeAsync(100);
    expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ attached: false, captureError: expect.stringContaining("Denied") })
    }));
    port.onMessage.emit({ type: "attach", tabId: 42 });
    await vi.advanceTimersByTimeAsync(100);
    expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ attached: true, captureError: null })
    }));
    expect(port.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });
});

describe("inspector entry points", () => {
  it("orders a delayed buffered prefix before live bytes and EOF across a split UTF-8 character", async () => {
    const browser = installBrowser();
    const store = new InspectorStore(() => undefined);
    const capture = new CdpCapture(store);
    await capture.attach(42);
    store.setRecording(42, true);
    let resolvePrefix!: (value: { bufferedData: string }) => void;
    browser.debugger.sendCommand.mockReturnValueOnce(new Promise(resolve => { resolvePrefix = resolve; }));
    const emit = (method: string, params: object) =>
      browser.debugger.onEvent.emit({ tabId: 42 }, method, { requestId: "req", ...params });
    emit("Network.requestWillBeSent", {
      request: { method: "GET", url: "https://example.test", headers: { accept: "text/event-stream" } }
    });
    emit("Network.responseReceived", { timestamp: 100, response: { status: 200, mimeType: "text/event-stream" } });
    const event = 'data: {"type":"CUSTOM","password":"private","value":"🌍"}\n\n';
    const bytes = new TextEncoder().encode(event);
    const split = bytes.indexOf(0xf0) + 1;
    const parts = [bytes.slice(0, 9), bytes.slice(9, split), bytes.slice(split)];
    const encoded = parts.map(part => btoa(String.fromCharCode(...part)));
    emit("Network.dataReceived", { timestamp: 100.0125, data: encoded[1] });
    emit("Network.dataReceived", { timestamp: 100.064, data: encoded[2] });
    emit("Network.loadingFinished", {});
    resolvePrefix({ bufferedData: encoded[0] });
    await settle();
    const snapshot = store.snapshot(42);
    const run = snapshot.runs[0];
    expect(run.events[0].event.value).toBe("🌍");
    expect(JSON.stringify(snapshot)).not.toContain("private");
    expect(JSON.stringify(snapshot)).not.toContain(encoded[1]);
    const lines = store.exportChunks(42, run.id).trim().split("\n");
    expect(lines.map(line => JSON.parse(line))).toEqual(parts.map((part, i) => ({
      requestId: "req", seq: i + 1, byteLength: part.length, tMs: [0, 12.5, 64][i],
      base64: encoded[i], source: i === 0 ? "buffered" : "data", completion: "truncated"
    })));
    store.setRecording(42, false);
    store.setRecording(42, true);
    expect(() => store.exportChunks(42, run.id)).toThrow(/No CDP chunks/);
  });

  it.each(["explicit", "browser"])("ends active runs on %s detach and preserves completed runs", async mode => {
    const browser = installBrowser();
    const store = new InspectorStore(() => undefined);
    const capture = new CdpCapture(store);
    await capture.attach(42);
    store.trackRequest(42, "42:root", "stream", {
      method: "GET", url: "https://example.test", headers: { accept: "text/event-stream" }
    });
    store.markResponse(42, "42:root", "stream", 200, "text/event-stream");
    store.ingestSseChunk(42, "42:root", "stream",
      'data: {"type":"RUN_STARTED","runId":"first","threadId":"t"}\n\n' +
      'data: {"type":"RUN_FINISHED","runId":"first","threadId":"t"}\n\n' +
      'data: {"type":"RUN_STARTED","runId":"second","threadId":"t"}\n\n');
    if (mode === "explicit") await capture.detach(42);
    else browser.debugger.onDetach.emit({ tabId: 42 });
    expect(store.shouldReadResponseBody(42, "42:root", "stream")).toBe(false);
    store.ingestSseChunk(42, "42:root", "stream", 'data: {"type":"RUN_FINISHED"}\n\n');
    const state = store.snapshot(42);
    expect(state.runs.map(run => run.statusLabel)).toEqual(["truncated", "finished"]);
    expect(state.runs[0].endedAt).toBeDefined();
    expect(state.totalEvents).toBe(3);
    expect(state.attached).toBe(false);
  });

  it("captures short SSE while retrying a failed POST lookup and keeps late redacted input", async () => {
    const browser = installBrowser();
    const store = new InspectorStore(() => undefined);
    const capture = new CdpCapture(store);
    await capture.attach(42);
    let resolveBody!: (value: { postData: string }) => void;
    browser.debugger.sendCommand
      .mockRejectedValueOnce(new Error("Body unavailable"))
      .mockReturnValueOnce(new Promise(resolve => { resolveBody = resolve; }));
    const emit = (method: string, params: object) =>
      browser.debugger.onEvent.emit({ tabId: 42 }, method, { requestId: "post", ...params });
    emit("Network.requestWillBeSent", {
      request: { method: "POST", url: "https://example.test", headers: { accept: "text/event-stream" } }
    });
    await settle();
    emit("Network.responseReceived", { response: { status: 200, mimeType: "text/event-stream" } });
    await settle();
    emit("Network.dataReceived", {
      data: btoa('data: {"type":"RUN_STARTED","runId":"r","threadId":"t"}\n\n' +
        'data: {"type":"RUN_FINISHED","runId":"r","threadId":"t"}\n\n')
    });
    emit("Network.loadingFinished", {});
    expect(store.snapshot(42).runs[0].statusLabel).toBe("finished");
    resolveBody({ postData: JSON.stringify({ runId: "r", messages: [], password: "private-value" }) });
    await settle();
    expect(store.snapshot(42).runs[0].input).toEqual({ runId: "r", messages: [], password: "[redacted]" });
    expect(store.shouldReadResponseBody(42, "42:root", "post")).toBe(false);
  });

  it.each(["chrome://settings", "chrome-extension://other/panel.html", "file:///test.html", undefined])(
    "blocks unsupported debugger targets before attaching (%s)",
    async (url) => {
      const browser = installBrowser();
      browser.tabs.get.mockResolvedValue({ id: 42, url });
      const capture = new CdpCapture(new InspectorStore(() => undefined));
      await expect(capture.attach(42)).rejects.toThrow("HTTP or HTTPS");
      expect(browser.debugger.attach).not.toHaveBeenCalled();
    }
  );

  it("allows a custom port and retries after Chrome blocks debugging", async () => {
    const browser = installBrowser();
    browser.tabs.get.mockResolvedValue({ id: 42, url: "http://localhost:53124/" });
    browser.debugger.attach.mockRejectedValueOnce(new Error("Blocked by policy"));
    const capture = new CdpCapture(new InspectorStore(() => undefined));
    await expect(capture.attach(42)).rejects.toThrow("select Attach to retry");
    expect(capture.isAttached(42)).toBe(false);
    await capture.attach(42);
    expect(browser.debugger.attach).toHaveBeenLastCalledWith({ tabId: 42 }, "1.3");
    expect(capture.isAttached(42)).toBe(true);
  });

  it("switches to a replacement tab without activation or URL events and cleans up", async () => {
    const browser = installBrowser();
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    expect(target).toHaveBeenLastCalledWith(11);
    browser.tabs.query.mockResolvedValue([{ id: 12, url: "https://replacement.test" }]);
    browser.tabs.onReplaced.emit(12, 11);
    expect(target).toHaveBeenLastCalledWith(null);
    await settle();
    expect(target).toHaveBeenLastCalledWith(12);
    expect(browser.tabs.query).toHaveBeenLastCalledWith({ active: true, windowId: 7 });
    stop();
    browser.tabs.onReplaced.emit(13, 12);
    expect(browser.tabs.query).toHaveBeenCalledTimes(2);
  });

  it("invalidates a pending lookup when a tab is replaced", async () => {
    const browser = installBrowser();
    let resolveOld: (tabs: unknown[]) => void = () => undefined;
    browser.tabs.query.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    browser.tabs.query.mockResolvedValue([{ id: 12, url: "https://replacement.test" }]);
    browser.tabs.onReplaced.emit(12, 11);
    await settle();
    resolveOld([{ id: 11, url: "https://old.test" }]);
    await settle();
    expect(target).toHaveBeenLastCalledWith(12);
    expect(target).not.toHaveBeenCalledWith(11);
    stop();
  });

  it("keeps the current target when another window replaces a tab", async () => {
    const browser = installBrowser();
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    target.mockClear();
    browser.tabs.onReplaced.emit(99, 98);
    await settle();
    expect(target).not.toHaveBeenCalledWith(null);
    expect(target).toHaveBeenLastCalledWith(11);
    expect(browser.tabs.query).toHaveBeenLastCalledWith({ active: true, windowId: 7 });
    stop();
  });

  it("keeps the fixed DevTools target", () => {
    const browser = installBrowser();
    const target = vi.fn();
    observeInspectedTab(false, target, vi.fn())();
    expect(target).toHaveBeenCalledWith(42);
    expect(browser.tabs.query).not.toHaveBeenCalled();
  });

  it("follows only its own window and removes listeners on close", async () => {
    const browser = installBrowser();
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    expect(browser.tabs.query).toHaveBeenCalledWith({ active: true, windowId: 7 });
    expect(target).toHaveBeenLastCalledWith(11);
    browser.tabs.onActivated.emit({ tabId: 99, windowId: 8 });
    expect(browser.tabs.query).toHaveBeenCalledTimes(1);
    browser.tabs.query.mockResolvedValue([{ id: 12, url: "https://second.test" }]);
    browser.tabs.onActivated.emit({ tabId: 12, windowId: 7 });
    expect(target).toHaveBeenLastCalledWith(null);
    await settle();
    expect(target).toHaveBeenLastCalledWith(12);
    stop();
    browser.tabs.onActivated.emit({ tabId: 13, windowId: 7 });
    expect(browser.tabs.query).toHaveBeenCalledTimes(2);
  });

  it("ignores stale queries and does not capture restricted pages", async () => {
    const browser = installBrowser();
    let resolveOld: (tabs: unknown[]) => void = () => undefined;
    browser.tabs.query.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const target = vi.fn();
    const stop = observeInspectedTab(true, target, vi.fn());
    await settle();
    browser.tabs.query.mockResolvedValue([{ id: 12, url: "chrome://settings" }]);
    browser.tabs.onActivated.emit({ tabId: 12, windowId: 7 });
    await settle();
    resolveOld([{ id: 11, url: "https://old.test" }]);
    await settle();
    expect(target).toHaveBeenLastCalledWith(null);
    expect(target).not.toHaveBeenCalledWith(11);
    stop();
  });

  it("reports lookup failures", async () => {
    const browser = installBrowser();
    browser.tabs.query.mockRejectedValue(new Error("Unavailable"));
    const error = vi.fn();
    const stop = observeInspectedTab(true, vi.fn(), error);
    await settle();
    expect(error).toHaveBeenCalledWith("Unable to identify the active browser tab.");
    stop();
  });

  it("registers the menu and opens synchronously in the clicked window", () => {
    const browser = installBrowser();
    registerInspectorMenu();
    browser.runtime.onInstalled.emit();
    expect(browser.contextMenus.create).toHaveBeenCalledWith(expect.objectContaining({
      title: "Open AG-UI Inspector", contexts: ["all"]
    }));
    browser.contextMenus.onClicked.emit({ menuItemId: "other" }, { windowId: 7 });
    expect(browser.sidePanel.open).not.toHaveBeenCalled();
    browser.contextMenus.onClicked.emit({ menuItemId: "open-ag-ui-inspector" }, { windowId: 7 });
    expect(browser.sidePanel.open).toHaveBeenCalledWith({ windowId: 7 });
  });
});

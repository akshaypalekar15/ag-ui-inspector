import { CdpCapture } from "./cdp-capture";
import { InspectorStore } from "./store";
import { registerInspectorMenu } from "./context-menu";
import { isInspectablePage } from "../shared/inspectablePage";
import type {
  BackgroundToPanel,
  CapturedEvent,
  Diagnostic,
  PanelToBackground,
  RunSummary,
  StoreChange
} from "../shared/types";

interface PendingDelta {
  runs: Map<string, RunSummary>;
  events: Map<string, CapturedEvent[]>;
  diagnostics: Diagnostic[];
  removedRunIds: Set<string>;
}

const portTabs = new Map<chrome.runtime.Port, number>();
const recordingPorts = new Map<chrome.runtime.Port, { origin?: string }>();
const pendingByTab = new Map<number, PendingDelta>();
const resetTabs = new Set<number>();
let broadcastTimer: number | undefined;

const store = new InspectorStore(applyStoreChange);
const capture = new CdpCapture(store);
registerInspectorMenu();

function emptyDelta(): PendingDelta {
  return {
    runs: new Map(),
    events: new Map(),
    diagnostics: [],
    removedRunIds: new Set()
  };
}

function applyStoreChange(change: StoreChange): void {
  if (change.reset) {
    resetTabs.add(change.tabId);
    pendingByTab.delete(change.tabId);
  } else if (resetTabs.has(change.tabId)) {
    return;
  }

  const delta = pendingByTab.get(change.tabId) ?? emptyDelta();

  if (change.run) {
    delta.runs.set(change.run.id, change.run);
  }

  if (change.events?.length && change.runId) {
    const events = delta.events.get(change.runId) ?? [];
    const seen = new Set(events.map((event) => event.id));
    for (const event of change.events) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      events.push(event);
    }
    delta.events.set(change.runId, events);
  }

  if (change.diagnostics?.length) {
    const seen = new Set(delta.diagnostics.map((item) => item.id));
    for (const diagnostic of change.diagnostics) {
      if (seen.has(diagnostic.id)) continue;
      seen.add(diagnostic.id);
      delta.diagnostics.push(diagnostic);
    }
  }

  if (change.removedRunIds?.length) {
    for (const runId of change.removedRunIds) delta.removedRunIds.add(runId);
  }

  pendingByTab.set(change.tabId, delta);
  scheduleBroadcast();
}

function scheduleBroadcast(): void {
  if (broadcastTimer !== undefined) return;
  broadcastTimer = self.setTimeout(() => {
    broadcastTimer = undefined;
    flushBroadcasts();
  }, 80);
}

function flushBroadcasts(): void {
  for (const tabId of resetTabs) {
    sendState(tabId);
  }
  resetTabs.clear();

  for (const [tabId, delta] of pendingByTab) {
    const meta = store.getMeta(tabId);
    let sent = false;

    for (const run of delta.runs.values()) {
      sendToTab(tabId, { type: "run-updated", run, meta });
      sent = true;
    }

    for (const [runId, events] of delta.events) {
      if (!events.length) continue;
      sendToTab(tabId, { type: "event-appended", runId, events, meta });
      sent = true;
    }

    if (delta.diagnostics.length) {
      sendToTab(tabId, { type: "diagnostics-appended", diagnostics: delta.diagnostics, meta });
      sent = true;
    }

    if (delta.removedRunIds.size) {
      sendToTab(tabId, { type: "runs-removed", runIds: [...delta.removedRunIds], meta });
      sent = true;
    }

    if (!sent) {
      sendToTab(tabId, { type: "meta-updated", meta });
    }
  }
  pendingByTab.clear();
}

function sendToTab(tabId: number, message: BackgroundToPanel): void {
  for (const [port, portTabId] of portTabs) {
    if (portTabId === tabId) port.postMessage(message);
  }
}

function sendState(tabId: number): void {
  sendToTab(tabId, { type: "state", state: store.snapshot(tabId) });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stopRecording(port: chrome.runtime.Port, tabId: number): void {
  if (!recordingPorts.delete(port)) return;
  if (![...recordingPorts].some(([other, grant]) => grant.origin && portTabs.get(other) === tabId)) {
    store.setRecording(tabId, false);
  }
}

async function enableRecording(port: chrome.runtime.Port, tabId: number): Promise<void> {
  // A navigation, disconnect or later toggle invalidates this pending lookup.
  const grant: { origin?: string } = {};
  recordingPorts.set(port, grant);
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (recordingPorts.get(port) !== grant) return;
  if (!tab?.url || !isInspectablePage(tab.url)) {
    stopRecording(port, tabId);
    port.postMessage({ type: "recording", enabled: false } satisfies BackgroundToPanel);
    return;
  }
  grant.origin = new URL(tab.url).origin;
  store.setRecording(tabId, true);
  port.postMessage({ type: "recording", enabled: true } satisfies BackgroundToPanel);
}

async function handleMessage(port: chrome.runtime.Port, message: PanelToBackground): Promise<void> {
  const previous = portTabs.get(port);
  if (previous !== undefined && previous !== message.tabId) stopRecording(port, previous);
  portTabs.set(port, message.tabId);
  await store.ready();
  if (portTabs.get(port) !== message.tabId) return;

  if (message.type === "record-chunks") {
    if (message.enabled) {
      await enableRecording(port, message.tabId);
    } else {
      stopRecording(port, message.tabId);
      port.postMessage({ type: "recording", enabled: false } satisfies BackgroundToPanel);
    }
    return;
  }
  if (message.type === "export-chunks") {
    try {
      if (!recordingPorts.get(port)?.origin) throw new Error("Enable raw recording first.");
      const jsonl = store.exportChunks(message.tabId, message.runId);
      port.postMessage({ type: "chunk-export", jsonl } satisfies BackgroundToPanel);
    } catch (error) {
      port.postMessage({ type: "chunk-error", message: errorMessage(error) } satisfies BackgroundToPanel);
    }
    return;
  }

  if (message.type === "initialize") {
    sendState(message.tabId);
  }

  try {
    if (message.type === "initialize" || message.type === "attach") {
      await capture.attach(message.tabId);
      if (!hasInspector(message.tabId)) await capture.detach(message.tabId);
    } else if (message.type === "detach") {
      await capture.detach(message.tabId);
    } else if (message.type === "clear") {
      capture.clearDecoders(message.tabId);
      store.clear(message.tabId);
    } else if (message.type === "dismiss-error") {
      store.clearError(message.tabId);
    } else if (message.type === "request-state") {
      sendState(message.tabId);
    }
  } catch (error) {
    const detail = errorMessage(error);
    store.setAttached(message.tabId, capture.isAttached(message.tabId), detail);
  }
}

function hasInspector(tabId: number): boolean {
  return [...portTabs.values()].includes(tabId);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "agui-panel") return;

  port.onMessage.addListener((message: PanelToBackground) => {
    void handleMessage(port, message);
  });

  port.onDisconnect.addListener(() => {
    const tabId = portTabs.get(port);
    if (tabId !== undefined) stopRecording(port, tabId);
    portTabs.delete(port);
    if (tabId !== undefined && !hasInspector(tabId)) {
      void capture.detach(tabId).catch(() => undefined);
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void capture.detach(tabId).catch(() => undefined);
  capture.forget(tabId);
  store.clear(tabId);
  for (const [port, portTabId] of portTabs) {
    if (portTabId === tabId) {
      stopRecording(port, tabId);
      portTabs.delete(port);
    }
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url ?? (changeInfo.status === "loading" ? tab?.url : undefined);
  if (url) {
    const origin = isInspectablePage(url) ? new URL(url).origin : null;
    for (const [port, grant] of recordingPorts) {
      if (portTabs.get(port) !== tabId || grant.origin === origin) continue;
      stopRecording(port, tabId);
      port.postMessage({ type: "recording", enabled: false } satisfies BackgroundToPanel);
    }
  }
  if (changeInfo.url && !isInspectablePage(changeInfo.url)) {
    void capture.detach(tabId).catch(() => undefined);
  }
  if (changeInfo.status !== "loading") return;
  capture.clearDecoders(tabId);
  store.clear(tabId);
});

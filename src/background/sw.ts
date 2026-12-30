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

async function handleMessage(port: chrome.runtime.Port, message: PanelToBackground): Promise<void> {
  portTabs.set(port, message.tabId);
  await store.ready();
  if (portTabs.get(port) !== message.tabId) return;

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
    if (portTabId === tabId) portTabs.delete(port);
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url && !isInspectablePage(changeInfo.url)) {
    void capture.detach(tabId).catch(() => undefined);
  }
  if (changeInfo.status !== "loading") return;
  capture.clearDecoders(tabId);
  store.clear(tabId);
});

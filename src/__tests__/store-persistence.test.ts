import { afterEach, describe, expect, it, vi } from "vitest";
import { InspectorStore } from "../background/store";
import type { CapturedRun, InspectorState } from "../shared/types";

const STORAGE_KEY = "agui-inspector:state";
const TAB_ID = 42;
const SESSION_KEY = "session-42";
const REQUEST_ID = "request-42";

function persistedRun(): CapturedRun {
  return {
    id: "run-persisted",
    tabId: TAB_ID,
    requestId: "request-persisted",
    url: "https://example.test/agent",
    method: "POST",
    requestHeaders: {},
    transport: "sse",
    statusLabel: "finished",
    startedAt: 1,
    endedAt: 2,
    events: [],
    diagnostics: [],
    droppedEvents: 0,
    dropWarned: false
  };
}

function installStorage(initial: Record<string, unknown>) {
  const area = {
    get: vi.fn(async (key: string) => {
      if (key in initial) return { [key]: initial[key] };
      return {};
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(initial, items);
    })
  };
  vi.stubGlobal("chrome", { storage: { session: area } });
  return area;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("InspectorStore persistence", () => {
  it("hydrates persisted runs without restoring debugger attachment", async () => {
    const stored: InspectorState = {
      tabId: TAB_ID,
      attached: true,
      runs: [persistedRun()],
      diagnostics: [],
      totalEvents: 1,
      droppedEvents: 0
    };
    const initial: Record<string, unknown> = {
      [STORAGE_KEY]: { tabs: { [String(TAB_ID)]: stored } }
    };
    installStorage(initial);

    const store = new InspectorStore(() => undefined);
    await store.ready();
    const snapshot = store.snapshot(TAB_ID);

    expect(snapshot.runs.map((run) => run.id)).toEqual(["run-persisted"]);
    expect(snapshot.totalEvents).toBe(1);
    expect(snapshot.attached).toBe(false);
    expect(snapshot.captureError).toBeUndefined();
  });

  it("debounces writes to chrome.storage.session", async () => {
    const initial: Record<string, unknown> = {};
    const area = installStorage(initial);
    const store = new InspectorStore(() => undefined);
    await store.ready();

    store.trackRequest(TAB_ID, SESSION_KEY, REQUEST_ID, {
      url: "https://example.test/agent",
      method: "POST",
      headers: { accept: "text/event-stream", "content-type": "application/json" },
      postData: JSON.stringify({ threadId: "thread-1", runId: "run-1", messages: [] })
    });
    store.markResponse(TAB_ID, SESSION_KEY, REQUEST_ID, 200, "text/event-stream");
    store.ingestSseChunk(
      TAB_ID,
      SESSION_KEY,
      REQUEST_ID,
      'data: {"type":"RUN_STARTED","threadId":"thread-1","runId":"run-1"}\n\n'
    );

    await store.flush();

    expect(area.set).toHaveBeenCalled();
    const persisted = initial[STORAGE_KEY] as { tabs: Record<string, InspectorState> };
    expect(persisted.tabs[String(TAB_ID)].runs).toHaveLength(1);
    expect(persisted.tabs[String(TAB_ID)].runs[0].runId).toBe("run-1");
  });
});

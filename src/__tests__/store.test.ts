import { describe, expect, it, vi } from "vitest";
import { InspectorStore } from "../background/store";
import type { StoreChange } from "../shared/types";

const TAB_ID = 7;
const SESSION_KEY = "session-1";
const REQUEST_ID = "request-1";

function frame(event: Record<string, unknown>): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function createStore(): { store: InspectorStore; changes: StoreChange[] } {
  const changes: StoreChange[] = [];
  const store = new InspectorStore((change) => changes.push(change));
  return { store, changes };
}

function startSseRequest(store: InspectorStore): void {
  store.trackRequest(TAB_ID, SESSION_KEY, REQUEST_ID, {
    url: "https://example.test/agent",
    method: "POST",
    headers: { accept: "text/event-stream", "content-type": "application/json" },
    postData: JSON.stringify({ threadId: "thread-1", runId: "run-1", messages: [] })
  });
  store.markResponse(TAB_ID, SESSION_KEY, REQUEST_ID, 200, "text/event-stream");
}

describe("InspectorStore", () => {
  it("does not wait for a post body before decoding a short SSE response", async () => {
    const { store } = createStore();
    store.trackRequest(TAB_ID, SESSION_KEY, REQUEST_ID, {
      url: "http://localhost:8123/agent",
      method: "GET",
      headers: { accept: "text/event-stream" }
    });
    const load = vi.fn();
    await store.fillRequestPostDataFromCapture(TAB_ID, SESSION_KEY, REQUEST_ID, load);
    expect(load).not.toHaveBeenCalled();
  });

  it("groups events into a finished run", () => {
    const { store } = createStore();
    startSseRequest(store);

    store.ingestSseChunk(
      TAB_ID,
      SESSION_KEY,
      REQUEST_ID,
      frame({ type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" }) +
        frame({ type: "RUN_FINISHED", threadId: "thread-1", runId: "run-1" })
    );

    const state = store.snapshot(TAB_ID);
    expect(state.runs).toHaveLength(1);
    expect(state.runs[0].events.map((item) => item.event.type)).toEqual([
      "RUN_STARTED",
      "RUN_FINISHED"
    ]);
    expect(state.runs[0].statusLabel).toBe("finished");
    expect(state.totalEvents).toBe(2);
  });

  it("keeps repeated runId values in separate runs", () => {
    const { store } = createStore();
    startSseRequest(store);

    store.ingestSseChunk(
      TAB_ID,
      SESSION_KEY,
      REQUEST_ID,
      frame({ type: "RUN_STARTED", threadId: "thread-1", runId: "run-1", attempt: 1 })
    );
    store.ingestSseChunk(
      TAB_ID,
      SESSION_KEY,
      REQUEST_ID,
      frame({ type: "RUN_FINISHED", threadId: "thread-1", runId: "run-1", attempt: 1 })
    );
    store.ingestSseChunk(
      TAB_ID,
      SESSION_KEY,
      REQUEST_ID,
      frame({ type: "RUN_STARTED", threadId: "thread-1", runId: "run-1", attempt: 2 })
    );

    const state = store.snapshot(TAB_ID);
    expect(state.runs).toHaveLength(2);
    expect(state.runs.map((run) => run.runId)).toEqual(["run-1", "run-1"]);
    expect(state.runs.find((run) => run.events.length === 2)?.statusLabel).toBe("finished");
    expect(state.runs.find((run) => run.events.length === 1)?.statusLabel).toBe("running");
  });

  it("marks streams without terminal events as truncated", () => {
    const { store } = createStore();
    startSseRequest(store);

    store.ingestSseChunk(
      TAB_ID,
      SESSION_KEY,
      REQUEST_ID,
      frame({ type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" })
    );
    store.finalizeRequest(TAB_ID, SESSION_KEY, REQUEST_ID);

    const state = store.snapshot(TAB_ID);
    expect(state.runs[0].statusLabel).toBe("truncated");
    expect(state.diagnostics.some((item) => item.message.includes("RUN_FINISHED"))).toBe(true);
  });

  it("emits run summaries and appended events as separate changes", () => {
    const { store, changes } = createStore();
    startSseRequest(store);

    store.ingestSseChunk(
      TAB_ID,
      SESSION_KEY,
      REQUEST_ID,
      frame({ type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" })
    );

    const runChange = changes.find((change) => change.run);
    const eventChange = changes.find((change) => change.events?.length);

    expect(runChange?.run).not.toHaveProperty("events");
    expect(eventChange?.events?.[0]?.event.type).toBe("RUN_STARTED");
    expect(eventChange?.runId).toBe(store.snapshot(TAB_ID).runs[0].id);
  });
});

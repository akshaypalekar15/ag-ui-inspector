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
  it.each(["finished", "failed", "detached"])("exports the stream lifecycle for %s requests", async outcome => {
    const { store } = createStore();
    store.setRecording(TAB_ID, true);
    startSseRequest(store);
    const body = frame({ type: "RUN_STARTED", threadId: "t", runId: "one" }) +
      frame({ type: "RUN_FINISHED", threadId: "t", runId: "one" });
    store.recordChunk(TAB_ID, SESSION_KEY, {
      requestId: REQUEST_ID, timeMs: 0, source: "data", byteLength: body.length, base64: btoa(body)
    });
    store.ingestSseChunk(TAB_ID, SESSION_KEY, REQUEST_ID, body);
    const run = store.snapshot(TAB_ID).runs[0];
    const status = () => JSON.parse(store.exportChunks(TAB_ID, run.id)).completion;
    expect(status()).toBe("in-progress");
    if (outcome === "detached") store.endCapture(TAB_ID);
    else await store.finalizeRequest(TAB_ID, SESSION_KEY, REQUEST_ID, outcome === "failed");
    expect(status()).toBe(outcome === "finished" ? "complete" : "truncated");
  });

  it("reclaims the byte budget after the final run sharing a request is evicted", async () => {
    const { store } = createStore();
    store.setRecording(TAB_ID, true);
    const chunk = { requestId: REQUEST_ID, timeMs: 0, source: "data" as const, byteLength: 8 * 1024 * 1024, base64: "YQ==" };
    startSseRequest(store);
    store.recordChunk(TAB_ID, SESSION_KEY, chunk);
    const addRun = (id: string) => store.ingestSseChunk(TAB_ID, SESSION_KEY, REQUEST_ID,
      frame({ type: "RUN_STARTED", threadId: "t", runId: id }) +
      frame({ type: "RUN_FINISHED", threadId: "t", runId: id }));
    addRun("first");
    addRun("second");
    await store.finalizeRequest(TAB_ID, SESSION_KEY, REQUEST_ID);
    startSseRequest(store);
    for (let i = 0; i < 99; i++) addRun(String(i));
    const second = store.snapshot(TAB_ID).runs.find(run => run.runId === "second")!;
    expect(store.exportChunks(TAB_ID, second.id)).toContain("YQ==");
    addRun("last");
    store.recordChunk(TAB_ID, SESSION_KEY, chunk);
    expect(store.exportChunks(TAB_ID, store.snapshot(TAB_ID).runs[0].id)).toContain("YQ==");
  });

  it("rejects incomplete raw exports on overflow without dropping semantic events", () => {
    const { store } = createStore();
    store.setRecording(TAB_ID, true);
    startSseRequest(store);
    const chunk = { requestId: REQUEST_ID, timeMs: 0, source: "data" as const, byteLength: 1, base64: "YQ==" };
    for (let i = 0; i <= 20000; i++) store.recordChunk(TAB_ID, SESSION_KEY, chunk);
    store.ingestSseChunk(TAB_ID, SESSION_KEY, REQUEST_ID,
      frame({ type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" }));
    const run = store.snapshot(TAB_ID).runs[0];
    expect(run.events).toHaveLength(1);
    expect(() => store.exportChunks(TAB_ID, run.id)).toThrow(/limit reached/);
    // An overflow discards the unusable prefix and immediately returns its budget.
    startSseRequest(store);
    store.recordChunk(TAB_ID, SESSION_KEY, chunk);
    store.ingestSseChunk(TAB_ID, SESSION_KEY, REQUEST_ID,
      frame({ type: "RUN_STARTED", threadId: "thread-1", runId: "run-2" }));
    expect(store.exportChunks(TAB_ID, store.snapshot(TAB_ID).runs[0].id)).toContain("YQ==");
  });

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

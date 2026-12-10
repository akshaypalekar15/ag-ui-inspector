import { describe, expect, it } from "vitest";
import { buildStateTimeline, applyJsonPatch } from "../lib/stateTimeline";

describe("buildStateTimeline", () => {
  it("initializes from STATE_SNAPSHOT baseline", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: { count: 0, items: [] } } }
    ]);
    expect(frames).toHaveLength(1);
    expect(frames[0].eventType).toBe("STATE_SNAPSHOT");
    expect(frames[0].state).toEqual({ count: 0, items: [] });
    expect(frames[0].previousState).toBeUndefined();
    expect(frames[0].ops).toEqual([]);
    expect(frames[0].error).toBeUndefined();
  });

  it("replays STATE_DELTA add/replace/remove", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: { count: 0 } } },
      { id: "e2", seq: 2, event: { type: "STATE_DELTA", delta: [
        { op: "add", path: "/items", value: [] },
        { op: "replace", path: "/count", value: 1 }
      ] } },
      { id: "e3", seq: 3, event: { type: "STATE_DELTA", delta: [
        { op: "remove", path: "/count" }
      ] } }
    ]);
    expect(frames).toHaveLength(3);
    expect(frames[1].state).toEqual({ count: 1, items: [] });
    expect(frames[1].ops.map((o) => o.op)).toEqual(["add", "replace"]);
    expect(frames[1].ops[1].previousValue).toBe(0);
    expect(frames[1].ops[1].nextValue).toBe(1);
    expect(frames[1].touchedPaths).toEqual(["/items", "/count"]);
    expect(frames[2].state).toEqual({ items: [] });
    expect(frames[2].ops[0]).toMatchObject({ op: "remove", path: "/count", previousValue: 1 });
  });

  it("supports move, copy, test, and /- array append", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: { list: ["a"], src: { v: 1 } } } },
      { id: "e2", seq: 2, event: { type: "STATE_DELTA", delta: [
        { op: "add", path: "/list/-", value: "b" },
        { op: "copy", path: "/copied", from: "/src" },
        { op: "move", path: "/moved", from: "/src" },
        { op: "test", path: "/list/0", value: "a" }
      ] } }
    ]);
    expect(frames[1].error).toBeUndefined();
    expect(frames[1].state).toEqual({ list: ["a", "b"], copied: { v: 1 }, moved: { v: 1 } });
    const ops = frames[1].ops;
    expect(ops.find((o) => o.op === "add")?.nextValue).toBe("b");
    expect(ops.find((o) => o.op === "copy")?.nextValue).toEqual({ v: 1 });
    expect(ops.find((o) => o.op === "move")?.previousValue).toBeUndefined();
    expect(ops.find((o) => o.op === "test")?.previousValue).toBe("a");
  });

  it("handles JSON Pointer escaping ~0 and ~1", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: {} } },
      { id: "e2", seq: 2, event: { type: "STATE_DELTA", delta: [
        { op: "add", path: "/a~1b", value: 1 },
        { op: "add", path: "/m~0n", value: 2 }
      ] } }
    ]);
    expect(frames[1].error).toBeUndefined();
    expect(frames[1].state).toEqual({ "a/b": 1, "m~n": 2 });
  });

  it("mid-run STATE_SNAPSHOT resets prior state", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: { count: 1 } } },
      { id: "e2", seq: 2, event: { type: "STATE_DELTA", delta: [{ op: "replace", path: "/count", value: 2 }] } },
      { id: "e3", seq: 3, event: { type: "STATE_SNAPSHOT", snapshot: { fresh: true } } },
      { id: "e4", seq: 4, event: { type: "STATE_DELTA", delta: [{ op: "add", path: "/x", value: 9 }] } }
    ]);
    expect(frames[1].state).toEqual({ count: 2 });
    expect(frames[2].eventType).toBe("STATE_SNAPSHOT");
    expect(frames[2].state).toEqual({ fresh: true });
    expect(frames[2].previousState).toEqual({ count: 2 });
    expect(frames[3].state).toEqual({ fresh: true, x: 9 });
    expect(frames[3].previousState).toEqual({ fresh: true });
  });

  it("records error when patch targets missing path (no throw)", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: { a: 1 } } },
      { id: "e2", seq: 2, event: { type: "STATE_DELTA", delta: [{ op: "remove", path: "/missing" }] } },
      { id: "e3", seq: 3, event: { type: "STATE_DELTA", delta: [{ op: "replace", path: "/a", value: 5 }] } }
    ]);
    expect(frames[1].error).toMatch(/Event #2/);
    expect(frames[1].error).toMatch(/Path not found|missing/i);
    expect(frames[1].state).toEqual({ a: 1 }); // state preserved
    expect(frames[1].ops).toEqual([]);
    // next delta still applies to preserved state
    expect(frames[2].error).toBeUndefined();
    expect(frames[2].state).toEqual({ a: 5 });
  });

  it("initializes implicit empty baseline when delta arrives before snapshot", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_DELTA", delta: [
        { op: "add", path: "/count", value: 1 },
        { op: "add", path: "/items", value: [] }
      ] } },
      { id: "e2", seq: 2, event: { type: "STATE_DELTA", delta: [
        { op: "replace", path: "/count", value: 2 },
        { op: "add", path: "/items/-", value: "a" }
      ] } }
    ]);
    expect(frames).toHaveLength(2);
    expect(frames[0].error).toBeUndefined();
    expect(frames[0].warning).toMatch(/implicit empty baseline/i);
    expect(frames[0].previousState).toEqual({});
    expect(frames[0].state).toEqual({ count: 1, items: [] });
    expect(frames[0].ops.map((o) => o.op)).toEqual(["add", "add"]);
    // subsequent deltas build on the initialized state (no repeated warning)
    expect(frames[1].warning).toBeUndefined();
    expect(frames[1].error).toBeUndefined();
    expect(frames[1].state).toEqual({ count: 2, items: ["a"] });
  });

  it("keeps implicit-baseline warning when first delta is malformed", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_DELTA", delta: { nope: true } as any } },
      { id: "e2", seq: 2, event: { type: "STATE_DELTA", delta: [{ op: "add", path: "/x", value: 1 }] } }
    ]);
    expect(frames).toHaveLength(2);
    expect(frames[0].warning).toMatch(/implicit empty baseline/i);
    expect(frames[0].error).toMatch(/JSON Patch array/);
    expect(frames[0].state).toEqual({});
    expect(frames[1].warning).toBeUndefined();
    expect(frames[1].state).toEqual({ x: 1 });
  });

  it("records error for non-array delta and bad test op", () => {
    const frames = buildStateTimeline([
      { id: "e1", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: { a: 1 } } },
      { id: "e2", seq: 2, event: { type: "STATE_DELTA", delta: { nope: true } as any } },
      { id: "e3", seq: 3, event: { type: "STATE_DELTA", delta: [{ op: "test", path: "/a", value: 999 }] } }
    ]);
    expect(frames[1].error).toMatch(/JSON Patch array/);
    expect(frames[2].error).toMatch(/Test failed/);
    expect(frames[2].state).toEqual({ a: 1 });
  });
});

describe("applyJsonPatch", () => {
  it("treats __proto__ as a data property without changing the reconstructed prototype", () => {
    const { state } = applyJsonPatch({}, [{ op: "add", path: "/__proto__", value: { polluted: true } }]);
    expect(Object.getPrototypeOf(state)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(state, "__proto__")).toBe(true);
    expect((state as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("bounds copy amplification and reports a replay error instead of expanding indefinitely", () => {
    const frames = buildStateTimeline([
      { id: "s", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: { items: ["a".repeat(100)] } } },
      { id: "d", seq: 2, event: { type: "STATE_DELTA", delta:
        Array.from({ length: 20 }, (_, i) => ({ op: "copy", from: "", path: `/copy${i}` })) } },
      { id: "after", seq: 3, event: { type: "STATE_SNAPSHOT", snapshot: {} } }
    ]);
    // Each fresh destination copies the entire accumulated document.
    expect(frames[frames.length - 1]?.error).toMatch(/limit/);
    expect(frames).toHaveLength(2);
  });

  it("bounds oversized snapshots and excessive patch operations", () => {
    const frames = buildStateTimeline([
      { id: "s", seq: 1, event: { type: "STATE_SNAPSHOT", snapshot: { data: "x".repeat(1_100_000) } } }
    ]);
    expect(frames[0].error).toMatch(/limit/);
    expect(() => applyJsonPatch({}, Array(1001).fill({ op: "add", path: "/x", value: 1 }))).toThrow(/limit/);
  });
  it("applies operations immutably and returns op views", () => {
    const original = { a: { b: 1 } };
    const result = applyJsonPatch(original, [{ op: "replace", path: "/a/b", value: 2 }]);
    expect(result.state).toEqual({ a: { b: 2 } });
    expect(original).toEqual({ a: { b: 1 } });
    expect(result.ops[0]).toMatchObject({ op: "replace", path: "/a/b", previousValue: 1, nextValue: 2 });
  });
});

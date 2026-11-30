import { describe, expect, it } from "vitest";
import type { AgUiEvent } from "../lib/agui";
import {
  buildEventTree,
  flattenEventTree,
  type EventTreeNode
} from "../lib/eventTree";
import type { CapturedEvent } from "../shared/types";

function makeEvent(seq: number, receivedAt: number, event: AgUiEvent): CapturedEvent {
  return {
    id: `event-${seq}`,
    requestId: "request-1",
    seq,
    receivedAt,
    event,
    rawFrame: `data: ${JSON.stringify(event)}\n\n`
  };
}

function types(nodes: EventTreeNode[]): string[] {
  return nodes.map((node) => node.event.event.type);
}

const getId = (event: CapturedEvent): string => event.id;

describe("eventTree", () => {
  it("nests correlated lifecycle spans and rolls up durations", () => {
    const events = [
      makeEvent(1, 0, { type: "RUN_STARTED", threadId: "t1", runId: "r1" }),
      makeEvent(2, 10, { type: "STEP_STARTED", stepName: "s1" }),
      makeEvent(3, 20, {
        type: "TEXT_MESSAGE_START",
        messageId: "m1",
        role: "assistant"
      }),
      makeEvent(4, 30, {
        type: "TOOL_CALL_START",
        toolCallId: "tc1",
        toolCallName: "get_weather",
        parentMessageId: "m1"
      }),
      makeEvent(5, 50, {
        type: "RUN_STARTED",
        threadId: "t2",
        runId: "r2",
        parentRunId: "r1"
      }),
      makeEvent(6, 80, {
        type: "TOOL_CALL_RESULT",
        toolCallId: "tc1",
        messageId: "m1"
      }),
      makeEvent(7, 100, { type: "STEP_FINISHED", stepName: "s1" }),
      makeEvent(8, 142, { type: "RUN_FINISHED", threadId: "t1", runId: "r1" })
    ];

    const roots = buildEventTree(events);
    expect(roots).toHaveLength(1);

    const run = roots[0];
    expect(run.event.event.runId).toBe("r1");
    expect(run.durationMs).toBe(142);
    expect(types(run.children)).toEqual(["STEP_STARTED", "RUN_FINISHED"]);

    const step = run.children[0];
    expect(step.durationMs).toBe(90);
    expect(types(step.children)).toEqual(["TEXT_MESSAGE_START", "STEP_FINISHED"]);

    const message = step.children[0];
    expect(types(message.children)).toEqual(["TOOL_CALL_START"]);

    const tool = message.children[0];
    expect(tool.durationMs).toBe(50);
    expect(types(tool.children)).toEqual(["RUN_STARTED", "TOOL_CALL_RESULT"]);

    const nestedRun = tool.children[0];
    expect(nestedRun.event.event.parentRunId).toBe("r1");
    expect(nestedRun.durationMs).toBe(30);
  });

  it("filters descendants when nodes are collapsed", () => {
    const events = [
      makeEvent(1, 0, { type: "RUN_STARTED", threadId: "t1", runId: "r1" }),
      makeEvent(2, 10, { type: "STEP_STARTED", stepName: "s1" }),
      makeEvent(3, 20, { type: "TEXT_MESSAGE_START", messageId: "m1" }),
      makeEvent(4, 30, { type: "TEXT_MESSAGE_END", messageId: "m1" }),
      makeEvent(5, 40, { type: "STEP_FINISHED", stepName: "s1" }),
      makeEvent(6, 50, { type: "RUN_FINISHED", threadId: "t1", runId: "r1" })
    ];

    const roots = buildEventTree(events);
    const runId = getId(roots[0].event);
    const stepId = getId(roots[0].children[0].event);

    const collapsedRun = flattenEventTree(roots, new Set([runId]), getId);
    expect(collapsedRun.map((row) => row.event.event.type)).toEqual(["RUN_STARTED"]);
    expect(collapsedRun[0]).toMatchObject({
      id: runId,
      depth: 0,
      hasChildren: true,
      collapsed: true,
      descendantCount: 5,
      durationMs: 50,
      parentId: null
    });

    const collapsedStep = flattenEventTree(roots, new Set([stepId]), getId);
    expect(collapsedStep.map((row) => row.event.event.type)).toEqual([
      "RUN_STARTED",
      "STEP_STARTED",
      "RUN_FINISHED"
    ]);
    expect(collapsedStep[1].collapsed).toBe(true);
    expect(collapsedStep[1].descendantCount).toBe(3);
    expect(collapsedStep[1].parentId).toBe(runId);
    expect(collapsedStep[2].depth).toBe(1);

    const expanded = flattenEventTree(roots, new Set(), getId);
    expect(expanded.map((row) => row.depth)).toEqual([0, 1, 2, 3, 2, 1]);
    expect(expanded[3].parentId).toBe(getId(roots[0].children[0].children[0].event));
  });

  it("falls back to the active scope for orphan lifecycle events", () => {
    const events = [
      makeEvent(1, 0, { type: "RUN_STARTED", threadId: "t1", runId: "r1" }),
      makeEvent(2, 12, {
        type: "TOOL_CALL_RESULT",
        toolCallId: "orphan",
        messageId: "m1"
      }),
      makeEvent(3, 24, { type: "RUN_FINISHED", threadId: "t1", runId: "r1" })
    ];

    expect(() => buildEventTree(events)).not.toThrow();
    const roots = buildEventTree(events);
    expect(types(roots[0].children)).toEqual(["TOOL_CALL_RESULT", "RUN_FINISHED"]);
    expect(roots[0].children[0].durationMs).toBeNull();
    expect(roots[0].durationMs).toBe(24);
  });

  it("pairs TOOL_CALL_RESULT with TOOL_CALL_START via toolCallId fallback fields", () => {
    const events = [
      makeEvent(1, 0, {
        type: "TOOL_CALL_START",
        tool_call_id: "tc_snake",
        toolCallName: "lookup"
      }),
      makeEvent(2, 25, {
        type: "TOOL_CALL_RESULT",
        tool_call_id: "tc_snake",
        messageId: "m1"
      })
    ];

    const roots = buildEventTree(events);
    expect(roots).toHaveLength(1);
    expect(roots[0].event.event.type).toBe("TOOL_CALL_START");
    expect(types(roots[0].children)).toEqual(["TOOL_CALL_RESULT"]);
    expect(roots[0].durationMs).toBe(25);
  });
});

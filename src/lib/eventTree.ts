import type { CapturedEvent } from "../shared/types";
import type { AgUiEvent } from "./agui";

export interface EventTreeNode {
  event: CapturedEvent;
  children: EventTreeNode[];
  descendantCount: number;
  durationMs: number | null;
}

export interface VisibleTreeRow {
  id: string;
  event: CapturedEvent;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
  descendantCount: number;
  durationMs: number | null;
  parentId: string | null;
}

interface MutableNode {
  event: CapturedEvent;
  children: MutableNode[];
  startAt: number;
  endAt: number;
}

interface SpanFrame {
  key: string;
  node: MutableNode;
}

interface SpanIdentity {
  key: string;
  phase: "start" | "child" | "end";
}

const RUN_START = new Set(["RUN_STARTED", "SUBAGENT_STARTED"]);
const RUN_END = new Set([
  "RUN_FINISHED",
  "RUN_ERROR",
  "SUBAGENT_FINISHED",
  "SUBAGENT_ERROR"
]);
const STEP_START = new Set(["STEP_STARTED"]);
const STEP_END = new Set(["STEP_FINISHED"]);
const TOOL_START = new Set(["TOOL_CALL_START"]);
const TOOL_CHILD = new Set(["TOOL_CALL_ARGS", "TOOL_CALL_CHUNK"]);
const TOOL_END = new Set(["TOOL_CALL_END", "TOOL_CALL_RESULT"]);
const MESSAGE_START = new Set(["TEXT_MESSAGE_START", "REASONING_MESSAGE_START"]);
const MESSAGE_CHILD = new Set([
  "TEXT_MESSAGE_CONTENT",
  "TEXT_MESSAGE_CHUNK",
  "REASONING_MESSAGE_CONTENT",
  "REASONING_MESSAGE_CHUNK"
]);
const MESSAGE_END = new Set(["TEXT_MESSAGE_END", "REASONING_MESSAGE_END"]);
const REASONING_START = new Set(["REASONING_START"]);
const REASONING_CHILD = new Set(["REASONING_ENCRYPTED_VALUE"]);
const REASONING_END = new Set(["REASONING_END"]);
const SPAN_ROOTS = new Set([
  "RUN_STARTED",
  "STEP_STARTED",
  "TOOL_CALL_START",
  "TEXT_MESSAGE_START"
]);

function stringField(event: AgUiEvent, field: string): string | undefined {
  const value = event[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalSpanKey(captured: CapturedEvent, prefix: string, field: string): string | null {
  const value = stringField(captured.event, field);
  return value === undefined ? null : `${prefix}:${value}`;
}

function requiredSpanKey(captured: CapturedEvent, prefix: string, field: string): string {
  return optionalSpanKey(captured, prefix, field) ?? `${prefix}#${captured.id}`;
}

function optionalToolCallKey(captured: CapturedEvent): string | null {
  const value =
    stringField(captured.event, "toolCallId") ?? stringField(captured.event, "tool_call_id");
  return value === undefined ? null : `tool:${value}`;
}

function requiredToolCallKey(captured: CapturedEvent): string {
  return optionalToolCallKey(captured) ?? `tool#${captured.id}`;
}

function optionalReasoningKey(captured: CapturedEvent): string | null {
  const value =
    stringField(captured.event, "reasoningId") ?? stringField(captured.event, "messageId");
  return value === undefined ? null : `reasoning:${value}`;
}

function requiredReasoningKey(captured: CapturedEvent): string {
  return optionalReasoningKey(captured) ?? `reasoning#${captured.id}`;
}

function identityFor(captured: CapturedEvent): SpanIdentity | null {
  const type = captured.event.type;

  if (RUN_START.has(type)) {
    return { key: requiredSpanKey(captured, "run", "runId"), phase: "start" };
  }
  if (RUN_END.has(type)) {
    const key = optionalSpanKey(captured, "run", "runId");
    return key === null ? null : { key, phase: "end" };
  }
  if (STEP_START.has(type)) {
    return { key: requiredSpanKey(captured, "step", "stepName"), phase: "start" };
  }
  if (STEP_END.has(type)) {
    const key = optionalSpanKey(captured, "step", "stepName");
    return key === null ? null : { key, phase: "end" };
  }
  if (TOOL_START.has(type)) {
    return { key: requiredToolCallKey(captured), phase: "start" };
  }
  if (TOOL_CHILD.has(type)) {
    const key = optionalToolCallKey(captured);
    return key === null ? null : { key, phase: "child" };
  }
  if (TOOL_END.has(type)) {
    const key = optionalToolCallKey(captured);
    return key === null ? null : { key, phase: "end" };
  }
  if (MESSAGE_START.has(type)) {
    return { key: requiredSpanKey(captured, "message", "messageId"), phase: "start" };
  }
  if (MESSAGE_CHILD.has(type)) {
    const key = optionalSpanKey(captured, "message", "messageId");
    return key === null ? null : { key, phase: "child" };
  }
  if (MESSAGE_END.has(type)) {
    const key = optionalSpanKey(captured, "message", "messageId");
    return key === null ? null : { key, phase: "end" };
  }
  if (REASONING_START.has(type)) {
    return { key: requiredReasoningKey(captured), phase: "start" };
  }
  if (REASONING_CHILD.has(type) || REASONING_END.has(type)) {
    const key = optionalReasoningKey(captured);
    return key === null ? null : { key, phase: REASONING_END.has(type) ? "end" : "child" };
  }
  return null;
}

function parentHintKey(captured: CapturedEvent): string | null {
  const parentRunId = stringField(captured.event, "parentRunId");
  if (parentRunId !== undefined) return `run:${parentRunId}`;
  const parentMessageId = stringField(captured.event, "parentMessageId");
  if (parentMessageId !== undefined) return `message:${parentMessageId}`;
  return null;
}

function createNode(captured: CapturedEvent): MutableNode {
  return {
    event: captured,
    children: [],
    startAt: captured.receivedAt,
    endAt: captured.receivedAt
  };
}

function propagateEnd(node: MutableNode): number {
  let end = node.endAt;
  for (const child of node.children) {
    end = Math.max(end, propagateEnd(child));
  }
  node.endAt = end;
  return end;
}

function finalizeNode(node: MutableNode): EventTreeNode {
  const children = node.children.map(finalizeNode);
  const descendantCount = children.reduce((total, child) => total + 1 + child.descendantCount, 0);
  const durationMs = SPAN_ROOTS.has(node.event.event.type)
    ? Math.max(0, node.endAt - node.startAt)
    : null;
  return { event: node.event, children, descendantCount, durationMs };
}

export function buildEventTree(events: CapturedEvent[]): EventTreeNode[] {
  const roots: MutableNode[] = [];
  const frames: SpanFrame[] = [];
  const nodesByKey = new Map<string, MutableNode>();

  const activeParent = (): MutableNode | null => frames[frames.length - 1]?.node ?? null;

  const attach = (node: MutableNode, parent: MutableNode | null): void => {
    if (parent === null) roots.push(node);
    else parent.children.push(node);
  };

  for (const captured of events) {
    for (const frame of frames) {
      frame.node.endAt = Math.max(frame.node.endAt, captured.receivedAt);
    }

    const identity = identityFor(captured);
    if (identity === null) {
      attach(createNode(captured), activeParent());
      continue;
    }

    if (identity.phase === "start") {
      const node = createNode(captured);
      let parent = activeParent();
      if (parent === null) {
        const hint = parentHintKey(captured);
        if (hint !== null) parent = nodesByKey.get(hint) ?? null;
      }
      attach(node, parent);
      frames.push({ key: identity.key, node });
      nodesByKey.set(identity.key, node);
      continue;
    }

    if (identity.phase === "child") {
      const frame = frames.find((item) => item.key === identity.key);
      attach(createNode(captured), frame?.node ?? activeParent());
      continue;
    }

    const index = frames.findIndex((item) => item.key === identity.key);
    if (index < 0) {
      attach(createNode(captured), activeParent());
      continue;
    }

    const target = frames[index].node;
    while (frames.length > index) frames.pop();
    attach(createNode(captured), target);
  }

  for (const root of roots) propagateEnd(root);
  return roots.map(finalizeNode);
}

export function flattenEventTree(
  roots: EventTreeNode[],
  collapsedIds: ReadonlySet<string>,
  getId: (event: CapturedEvent) => string
): VisibleTreeRow[] {
  const rows: VisibleTreeRow[] = [];

  function visit(node: EventTreeNode, depth: number, parentId: string | null): void {
    const id = getId(node.event);
    const collapsed = collapsedIds.has(id) && node.children.length > 0;
    rows.push({
      id,
      event: node.event,
      depth,
      hasChildren: node.children.length > 0,
      collapsed,
      descendantCount: node.descendantCount,
      durationMs: node.durationMs,
      parentId
    });
    if (collapsed) return;
    for (const child of node.children) visit(child, depth + 1, id);
  }

  for (const root of roots) visit(root, 0, null);
  return rows;
}

export type EventFamily =
  | "lifecycle"
  | "text"
  | "tool"
  | "state"
  | "reasoning"
  | "activity"
  | "subagent"
  | "passthrough"
  | "unknown";

export interface AgUiEvent {
  type: string;
  timestamp?: string;
  rawEvent?: unknown;
  metadata?: Record<string, unknown>;
  protocolVersion?: string;
  [key: string]: unknown;
}

const FAMILY_BY_TYPE: Record<string, EventFamily> = {
  RUN_STARTED: "lifecycle",
  RUN_FINISHED: "lifecycle",
  RUN_ERROR: "lifecycle",
  STEP_STARTED: "lifecycle",
  STEP_FINISHED: "lifecycle",
  TEXT_MESSAGE_START: "text",
  TEXT_MESSAGE_CONTENT: "text",
  TEXT_MESSAGE_END: "text",
  TEXT_MESSAGE_CHUNK: "text",
  TOOL_CALL_START: "tool",
  TOOL_CALL_ARGS: "tool",
  TOOL_CALL_END: "tool",
  TOOL_CALL_RESULT: "tool",
  TOOL_CALL_CHUNK: "tool",
  STATE_SNAPSHOT: "state",
  STATE_DELTA: "state",
  MESSAGES_SNAPSHOT: "state",
  REASONING_START: "reasoning",
  REASONING_END: "reasoning",
  REASONING_MESSAGE_START: "reasoning",
  REASONING_MESSAGE_CONTENT: "reasoning",
  REASONING_MESSAGE_END: "reasoning",
  REASONING_MESSAGE_CHUNK: "reasoning",
  REASONING_ENCRYPTED_VALUE: "reasoning",
  ACTIVITY_SNAPSHOT: "activity",
  ACTIVITY_DELTA: "activity",
  SUBAGENT_STARTED: "subagent",
  SUBAGENT_FINISHED: "subagent",
  SUBAGENT_ERROR: "subagent",
  RAW: "passthrough",
  CUSTOM: "passthrough"
};

const MESSAGE_ID_TYPES = [
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CONTENT",
  "TEXT_MESSAGE_END",
  "REASONING_START",
  "REASONING_END",
  "REASONING_MESSAGE_START",
  "REASONING_MESSAGE_CONTENT",
  "REASONING_MESSAGE_END"
];

const TOOL_CALL_ID_TYPES = [
  "TOOL_CALL_START",
  "TOOL_CALL_ARGS",
  "TOOL_CALL_END",
  "TOOL_CALL_RESULT"
];

const STEP_NAME_TYPES = ["STEP_STARTED", "STEP_FINISHED"];

const MESSAGE_START_TYPES = ["TEXT_MESSAGE_START", "REASONING_MESSAGE_START"];
const MESSAGE_END_TYPES = ["TEXT_MESSAGE_END", "REASONING_MESSAGE_END"];
const MESSAGE_CONTENT_TYPES = ["TEXT_MESSAGE_CONTENT", "REASONING_MESSAGE_CONTENT"];

export function eventFamily(type: string): EventFamily {
  return Object.prototype.hasOwnProperty.call(FAMILY_BY_TYPE, type) ? FAMILY_BY_TYPE[type] : "unknown";
}

export function isTerminalEvent(event: AgUiEvent): boolean {
  return event.type === "RUN_FINISHED" || event.type === "RUN_ERROR";
}

export function isChunkContentEvent(event: AgUiEvent): boolean {
  return MESSAGE_CONTENT_TYPES.includes(event.type);
}

export function isStateSnapshotEvent(event: AgUiEvent): boolean {
  return event.type === "STATE_SNAPSHOT";
}

export function isStateDeltaEvent(event: AgUiEvent): boolean {
  return event.type === "STATE_DELTA";
}

export function validateEvent(event: AgUiEvent, position: number): string[] {
  const problems: string[] = [];
  const label = `#${position} ${event.type}`;

  if (eventFamily(event.type) === "unknown") {
    problems.push(`${label}: unknown event type; preserved as unrecognised material`);
    return problems;
  }

  if (typeof event.protocolVersion === "number") {
    problems.push(`${label}: protocolVersion must be a string`);
  }

  if (
    event.metadata !== undefined &&
    (event.metadata === null || typeof event.metadata !== "object" || Array.isArray(event.metadata))
  ) {
    problems.push(`${label}: metadata must be an object`);
  }

  if (event.type === "RUN_STARTED" || event.type === "RUN_FINISHED") {
    if (typeof event.threadId !== "string" || typeof event.runId !== "string") {
      problems.push(`${label}: threadId and runId are required`);
    }
  }

  if (event.type === "RUN_ERROR" && typeof event.message !== "string") {
    problems.push(`${label}: message is required`);
  }

  if (event.type === "RUN_FINISHED" && event.outcome !== undefined) {
    if (
      event.outcome === null ||
      typeof event.outcome !== "object" ||
      Array.isArray(event.outcome)
    ) {
      problems.push(`${label}: outcome must be an object`);
    } else {
      const outcome = event.outcome as Record<string, unknown>;
      if (outcome.type !== "success" && outcome.type !== "interrupt") {
        problems.push(`${label}: outcome.type must be "success" or "interrupt"`);
      }
      if (outcome.type === "interrupt" && !Array.isArray(outcome.interrupts)) {
        problems.push(`${label}: interrupt outcome requires an interrupts array`);
      }
    }
  }

  if (MESSAGE_ID_TYPES.includes(event.type) && typeof event.messageId !== "string") {
    problems.push(`${label}: messageId is required`);
  }
  if (TOOL_CALL_ID_TYPES.includes(event.type) && typeof event.toolCallId !== "string") {
    problems.push(`${label}: toolCallId is required`);
  }
  if (STEP_NAME_TYPES.includes(event.type) && typeof event.stepName !== "string") {
    problems.push(`${label}: stepName is required`);
  }

  if (
    (event.type === "TEXT_MESSAGE_CONTENT" || event.type === "TOOL_CALL_ARGS") &&
    typeof event.delta !== "string"
  ) {
    problems.push(`${label}: delta must be a string`);
  }

  if (event.type === "STATE_DELTA" && !Array.isArray(event.delta)) {
    problems.push(`${label}: delta must be a JSON Patch array`);
  }

  return problems;
}

export function validateStatefulEvent(
  previous: AgUiEvent[],
  event: AgUiEvent,
  position: number
): string[] {
  const problems: string[] = [];
  const label = `#${position} ${event.type}`;
  const openMessages = new Set<string>();
  const openReasoningSpans = new Set<string>();
  const openTools = new Set<string>();
  const openSteps = new Set<string>();
  let sawRunStarted = false;
  let sawTerminal = false;

  for (const prior of previous) {
    if (prior.type === "RUN_STARTED") sawRunStarted = true;
    if (isTerminalEvent(prior)) sawTerminal = true;

    if (typeof prior.messageId === "string") {
      if (prior.type === "REASONING_START") openReasoningSpans.add(prior.messageId);
      if (prior.type === "REASONING_END") openReasoningSpans.delete(prior.messageId);
      if (MESSAGE_START_TYPES.includes(prior.type)) openMessages.add(prior.messageId);
      if (MESSAGE_END_TYPES.includes(prior.type)) openMessages.delete(prior.messageId);
    }
    if (typeof prior.toolCallId === "string") {
      if (prior.type === "TOOL_CALL_START") openTools.add(prior.toolCallId);
      if (prior.type === "TOOL_CALL_END") openTools.delete(prior.toolCallId);
    }
    if (typeof prior.stepName === "string") {
      if (prior.type === "STEP_STARTED") openSteps.add(prior.stepName);
      if (prior.type === "STEP_FINISHED") openSteps.delete(prior.stepName);
    }
  }

  if (position === 1 && event.type !== "RUN_STARTED" && event.type !== "RUN_ERROR") {
    problems.push(`${label}: first event must be RUN_STARTED or RUN_ERROR`);
  }
  if (sawTerminal) {
    problems.push(`${label}: event emitted after a terminal run event`);
  }
  if (event.type === "RUN_STARTED" && sawRunStarted) {
    problems.push(`${label}: duplicate RUN_STARTED in the same run`);
  }
  if (
    (event.type === "RUN_FINISHED" || event.type === "RUN_ERROR") &&
    !sawRunStarted &&
    position > 1
  ) {
    problems.push(`${label}: terminal event without a preceding RUN_STARTED`);
  }

  if (typeof event.messageId === "string") {
    if (MESSAGE_START_TYPES.includes(event.type) && openMessages.has(event.messageId)) {
      problems.push(`${label}: messageId ${event.messageId} is already open`);
    }
    if (MESSAGE_CONTENT_TYPES.includes(event.type) && !openMessages.has(event.messageId)) {
      problems.push(`${label}: messageId ${event.messageId} has no matching start`);
    }
    if (MESSAGE_END_TYPES.includes(event.type) && !openMessages.has(event.messageId)) {
      problems.push(`${label}: messageId ${event.messageId} has no matching start`);
    }
    if (event.type === "REASONING_START" && openReasoningSpans.has(event.messageId)) {
      problems.push(`${label}: reasoning ${event.messageId} is already open`);
    }
    if (event.type === "REASONING_END" && !openReasoningSpans.has(event.messageId)) {
      problems.push(`${label}: reasoning ${event.messageId} has no matching start`);
    }
  }

  if (typeof event.toolCallId === "string") {
    if (event.type === "TOOL_CALL_START" && openTools.has(event.toolCallId)) {
      problems.push(`${label}: toolCallId ${event.toolCallId} is already open`);
    }
    if (event.type === "TOOL_CALL_ARGS" && !openTools.has(event.toolCallId)) {
      problems.push(`${label}: toolCallId ${event.toolCallId} has no matching start`);
    }
    if (event.type === "TOOL_CALL_END" && !openTools.has(event.toolCallId)) {
      problems.push(`${label}: toolCallId ${event.toolCallId} has no matching start`);
    }
  }

  if (typeof event.stepName === "string") {
    if (event.type === "STEP_STARTED" && openSteps.has(event.stepName)) {
      problems.push(`${label}: step ${event.stepName} is already open`);
    }
    if (event.type === "STEP_FINISHED" && !openSteps.has(event.stepName)) {
      problems.push(`${label}: step ${event.stepName} has no matching start`);
    }
  }

  return problems;
}

export function eventSummary(event: AgUiEvent): string {
  if (event.type === "TOOL_CALL_START") {
    const name = event.toolCallName;
    if (typeof name === "string" && name.length > 0) return name;
  }

  const fields = [
    "messageId",
    "toolCallId",
    "toolCallName",
    "stepName",
    "delta",
    "runId",
    "threadId"
  ];

  for (const field of fields) {
    const value = event[field];
    if (typeof value !== "string") continue;
    if (field === "delta") return `${value.slice(0, 80)}${value.length > 80 ? "..." : ""}`;
    return value;
  }

  return "";
}

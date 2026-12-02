import type { CapturedEvent } from "../shared/types";
import type { AgUiEvent } from "./agui";

export type TranscriptStatus = "streaming" | "complete";
export type ToolArgsStatus = "streaming" | "valid-json" | "invalid-json";

export interface TranscriptInputToolCall {
  id?: string;
  name?: string;
  arguments?: string;
}

export interface InputMessageItem {
  kind: "input-message";
  id: string;
  index: number;
  role: string;
  content: string;
  toolCalls?: TranscriptInputToolCall[];
  toolCallId?: string;
}

export interface ReasoningBlockItem {
  kind: "reasoning-block";
  id: string;
  reasoningId?: string;
  messageId?: string;
  content: string;
  startEventId: string;
  endEventId?: string;
  durationMs: number;
  status: TranscriptStatus;
  chunkCount: number;
}

export interface AssistantMessageItem {
  kind: "assistant-message";
  id: string;
  messageId: string;
  content: string;
  startEventId: string;
  endEventId?: string;
  durationMs: number;
  status: TranscriptStatus;
  chunkCount: number;
}

export interface ToolCallItem {
  kind: "tool-call";
  id: string;
  toolCallId: string;
  toolCallName: string;
  parentMessageId?: string;
  args: string;
  parsedArgs?: unknown;
  argsStatus: ToolArgsStatus;
  startEventId: string;
  endEventId?: string;
  durationMs: number;
  result?: string;
  resultEventId?: string;
}

export type TranscriptItem =
  | InputMessageItem
  | ReasoningBlockItem
  | AssistantMessageItem
  | ToolCallItem;

export interface TranscriptRun {
  input?: unknown;
  events: CapturedEvent[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, ...fields: string[]): string | undefined {
  for (const field of fields) {
    const value = record[field];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function safeStringify(value: unknown): string {
  try {
    const serialized = JSON.stringify(value, null, 2);
    return serialized === undefined ? String(value) : serialized;
  } catch {
    return String(value);
  }
}

function normalizeContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (isRecord(part)) {
          if (typeof part.text === "string") return part.text;
          if (typeof part.content === "string") return part.content;
        }
        return safeStringify(part);
      })
      .filter((part) => part.length > 0)
      .join("\n");
  }
  if (isRecord(value) && typeof value.text === "string") return value.text;
  return safeStringify(value);
}

function readInputToolCalls(
  message: Record<string, unknown>
): TranscriptInputToolCall[] | undefined {
  const value = message.toolCalls ?? message.tool_calls;
  if (!Array.isArray(value)) return undefined;

  const calls: TranscriptInputToolCall[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const fn = isRecord(entry.function) ? entry.function : undefined;
    const id = readString(entry, "id", "toolCallId", "tool_call_id");
    const name =
      readString(entry, "name", "toolCallName") ??
      (fn === undefined ? undefined : readString(fn, "name"));
    const rawArguments = entry.arguments ?? entry.args ?? fn?.arguments;
    const args =
      typeof rawArguments === "string"
        ? rawArguments
        : rawArguments === undefined
          ? undefined
          : safeStringify(rawArguments);

    const call: TranscriptInputToolCall = {};
    if (id !== undefined) call.id = id;
    if (name !== undefined) call.name = name;
    if (args !== undefined) call.arguments = args;
    if (Object.keys(call).length > 0) calls.push(call);
  }

  return calls.length > 0 ? calls : undefined;
}

function extractInputMessages(input: unknown): InputMessageItem[] {
  let parsed = input;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.messages)) return [];

  const items: InputMessageItem[] = [];
  parsed.messages.forEach((entry, index) => {
    if (!isRecord(entry)) return;

    const role = readString(entry, "role") ?? "unknown";
    const toolCallId = readString(entry, "toolCallId", "tool_call_id");
    const toolCalls = readInputToolCalls(entry);

    const item: InputMessageItem = {
      kind: "input-message",
      id: `input-message-${index}`,
      index,
      role,
      content: normalizeContent(entry.content)
    };
    if (toolCalls !== undefined) item.toolCalls = toolCalls;
    if (toolCallId !== undefined) item.toolCallId = toolCallId;

    items.push(item);
  });

  return items;
}

function eventMessageId(event: AgUiEvent): string | undefined {
  return readString(event, "messageId", "message_id");
}

function eventReasoningAliases(event: AgUiEvent, captured: CapturedEvent): string[] {
  const values = [
    readString(event, "reasoningId", "reasoning_id"),
    eventMessageId(event)
  ].filter((value): value is string => value !== undefined);
  return values.length > 0 ? values : [`event:${captured.id}`];
}

function eventToolCallAliases(event: AgUiEvent, captured: CapturedEvent): string[] {
  const values = [
    readString(event, "toolCallId", "tool_call_id"),
    readString(event, "id")
  ].filter((value): value is string => value !== undefined);
  return values.length > 0 ? values : [`event:${captured.id}`];
}

function lookup<T>(map: Map<string, T>, aliases: string[]): T | undefined {
  for (const alias of aliases) {
    const found = map.get(alias);
    if (found !== undefined) return found;
  }
  return undefined;
}

function register<T>(map: Map<string, T>, aliases: string[], value: T): void {
  for (const alias of aliases) map.set(alias, value);
}

function textDelta(event: AgUiEvent): string {
  return typeof event.delta === "string" ? event.delta : "";
}

function resultContent(event: AgUiEvent): string {
  const value =
    event.content !== undefined
      ? event.content
      : event.result !== undefined
        ? event.result
        : event.output;
  return normalizeContent(value);
}

function finalizeToolArgs(item: ToolCallItem): void {
  if (item.endEventId === undefined) {
    item.argsStatus = "streaming";
    return;
  }

  try {
    item.parsedArgs = JSON.parse(item.args) as unknown;
    item.argsStatus = "valid-json";
  } catch {
    item.argsStatus = "invalid-json";
  }
}

export function buildTranscript(run: TranscriptRun): TranscriptItem[] {
  const timeline: TranscriptItem[] = [];
  const startTimes = new Map<string, number>();
  const assistantBlocks = new Map<string, AssistantMessageItem>();
  const reasoningBlocks = new Map<string, ReasoningBlockItem>();
  const toolBlocks = new Map<string, ToolCallItem>();

  const updateDuration = (
    item: ReasoningBlockItem | AssistantMessageItem | ToolCallItem,
    captured: CapturedEvent
  ): void => {
    const start = startTimes.get(item.id);
    if (start === undefined) return;
    item.durationMs = Math.max(0, captured.receivedAt - start);
  };

  const ordered = [...run.events].sort((left, right) => left.seq - right.seq);

  for (const captured of ordered) {
    const event = captured.event;

    if (
      event.type === "TEXT_MESSAGE_START" ||
      event.type === "TEXT_MESSAGE_CONTENT" ||
      event.type === "TEXT_MESSAGE_END"
    ) {
      const messageId = eventMessageId(event);
      const aliases = [messageId ?? `event:${captured.id}`];
      let block = lookup(assistantBlocks, aliases);

      if (event.type === "TEXT_MESSAGE_START") {
        if (block === undefined) {
          block = {
            kind: "assistant-message",
            id: `assistant:${messageId ?? captured.id}`,
            messageId: messageId ?? captured.id,
            content: "",
            startEventId: captured.id,
            durationMs: 0,
            status: "streaming",
            chunkCount: 0
          };
          timeline.push(block);
          register(assistantBlocks, aliases, block);
        }
        startTimes.set(block.id, captured.receivedAt);
        block.startEventId = captured.id;
        block.durationMs = 0;
        block.status = "streaming";
        continue;
      }

      if (block === undefined) {
        block = {
          kind: "assistant-message",
          id: `assistant:${messageId ?? captured.id}`,
          messageId: messageId ?? captured.id,
          content: "",
          startEventId: captured.id,
          durationMs: 0,
          status: "streaming",
          chunkCount: 0
        };
        startTimes.set(block.id, captured.receivedAt);
        timeline.push(block);
        register(assistantBlocks, aliases, block);
      }

      if (event.type === "TEXT_MESSAGE_CONTENT") {
        block.content += textDelta(event);
        block.chunkCount += 1;
      } else {
        block.status = "complete";
        block.endEventId = captured.id;
      }

      updateDuration(block, captured);
      continue;
    }

    if (
      event.type === "REASONING_MESSAGE_START" ||
      event.type === "REASONING_MESSAGE_CONTENT" ||
      event.type === "REASONING_MESSAGE_END"
    ) {
      const aliases = eventReasoningAliases(event, captured);
      let block = lookup(reasoningBlocks, aliases);

      if (event.type === "REASONING_MESSAGE_START") {
        if (block === undefined) {
          const reasoningId = readString(event, "reasoningId", "reasoning_id");
          const messageId = eventMessageId(event);
          block = {
            kind: "reasoning-block",
            id: `reasoning:${reasoningId ?? messageId ?? captured.id}`,
            content: "",
            startEventId: captured.id,
            durationMs: 0,
            status: "streaming",
            chunkCount: 0
          };
          if (reasoningId !== undefined) block.reasoningId = reasoningId;
          if (messageId !== undefined) block.messageId = messageId;
          timeline.push(block);
        }
        startTimes.set(block.id, captured.receivedAt);
        block.startEventId = captured.id;
        block.durationMs = 0;
        block.status = "streaming";
        register(reasoningBlocks, aliases, block);
        continue;
      }

      if (block === undefined) {
        const reasoningId = readString(event, "reasoningId", "reasoning_id");
        const messageId = eventMessageId(event);
        block = {
          kind: "reasoning-block",
          id: `reasoning:${reasoningId ?? messageId ?? captured.id}`,
          content: "",
          startEventId: captured.id,
          durationMs: 0,
          status: "streaming",
          chunkCount: 0
        };
        if (reasoningId !== undefined) block.reasoningId = reasoningId;
        if (messageId !== undefined) block.messageId = messageId;
        startTimes.set(block.id, captured.receivedAt);
        timeline.push(block);
      }
      register(reasoningBlocks, aliases, block);

      if (event.type === "REASONING_MESSAGE_CONTENT") {
        block.content += textDelta(event);
        block.chunkCount += 1;
      } else {
        block.status = "complete";
        block.endEventId = captured.id;
      }

      updateDuration(block, captured);
      continue;
    }

    if (event.type === "REASONING_END") {
      const block = lookup(reasoningBlocks, eventReasoningAliases(event, captured));
      if (block !== undefined) {
        block.status = "complete";
        block.endEventId = captured.id;
        updateDuration(block, captured);
      }
      continue;
    }

    if (
      event.type === "TOOL_CALL_START" ||
      event.type === "TOOL_CALL_ARGS" ||
      event.type === "TOOL_CALL_END" ||
      event.type === "TOOL_CALL_RESULT"
    ) {
      const aliases = eventToolCallAliases(event, captured);
      let block = lookup(toolBlocks, aliases);

      if (block === undefined) {
        if (event.type !== "TOOL_CALL_START" && event.type !== "TOOL_CALL_ARGS") continue;

        const toolCallId =
          readString(event, "toolCallId", "tool_call_id") ?? `event:${captured.id}`;
        const parentMessageId = readString(event, "parentMessageId", "parent_message_id");
        block = {
          kind: "tool-call",
          id: `tool-call:${toolCallId}`,
          toolCallId,
          toolCallName:
            readString(event, "toolCallName", "name", "tool_call_name") ?? "tool",
          args: "",
          argsStatus: "streaming",
          startEventId: captured.id,
          durationMs: 0
        };
        if (parentMessageId !== undefined) block.parentMessageId = parentMessageId;
        startTimes.set(block.id, captured.receivedAt);
        timeline.push(block);
      }
      register(toolBlocks, aliases, block);

      if (event.type === "TOOL_CALL_START") {
        const name = readString(event, "toolCallName", "name", "tool_call_name");
        if (name !== undefined) block.toolCallName = name;
        const parentMessageId = readString(event, "parentMessageId", "parent_message_id");
        if (parentMessageId !== undefined) block.parentMessageId = parentMessageId;
        startTimes.set(block.id, captured.receivedAt);
        block.startEventId = captured.id;
        block.durationMs = 0;
        continue;
      }

      if (event.type === "TOOL_CALL_ARGS") {
        block.args += textDelta(event);
      } else if (event.type === "TOOL_CALL_END") {
        block.endEventId = captured.id;
      } else {
        block.result = resultContent(event);
        block.resultEventId = captured.id;
      }

      updateDuration(block, captured);
    }
  }

  for (const item of timeline) {
    if (item.kind === "tool-call") finalizeToolArgs(item);
  }

  return [...extractInputMessages(run.input), ...timeline];
}

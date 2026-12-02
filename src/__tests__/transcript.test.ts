import { describe, expect, it } from "vitest";
import type { AgUiEvent } from "../lib/agui";
import {
  buildTranscript,
  type AssistantMessageItem,
  type InputMessageItem,
  type ReasoningBlockItem,
  type ToolCallItem
} from "../lib/transcript";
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

function inputItems(items: ReturnType<typeof buildTranscript>): InputMessageItem[] {
  return items.filter((item): item is InputMessageItem => item.kind === "input-message");
}

describe("buildTranscript", () => {
  it("extracts system and user turns plus prior tool calls and results from RunAgentInput", () => {
    const transcript = buildTranscript({
      input: {
        messages: [
          { role: "system", content: "You are a weather assistant." },
          { role: "user", content: "Weather in Paris?" },
          {
            role: "assistant",
            content: "Checking.",
            toolCalls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "get_weather", arguments: '{"city":"Paris"}' }
              }
            ]
          },
          { role: "tool", toolCallId: "call-1", content: '{"temperature":18}' }
        ]
      },
      events: []
    });

    const inputs = inputItems(transcript);
    expect(inputs).toHaveLength(4);
    expect(inputs[0]).toMatchObject({
      kind: "input-message",
      role: "system",
      content: "You are a weather assistant."
    });
    expect(inputs[1]).toMatchObject({
      kind: "input-message",
      role: "user",
      content: "Weather in Paris?"
    });
    expect(inputs[2]).toMatchObject({
      kind: "input-message",
      role: "assistant",
      content: "Checking.",
      toolCalls: [
        {
          id: "call-1",
          name: "get_weather",
          arguments: '{"city":"Paris"}'
        }
      ]
    });
    expect(inputs[3]).toMatchObject({
      kind: "input-message",
      role: "tool",
      toolCallId: "call-1",
      content: '{"temperature":18}'
    });
  });

  it("stitches text and reasoning content chunks with timing and completion state", () => {
    const transcript = buildTranscript({
      events: [
        makeEvent(1, 0, { type: "REASONING_MESSAGE_START", messageId: "reason-1" }),
        makeEvent(2, 12, {
          type: "REASONING_MESSAGE_CONTENT",
          messageId: "reason-1",
          delta: "Check "
        }),
        makeEvent(3, 24, {
          type: "REASONING_MESSAGE_CONTENT",
          messageId: "reason-1",
          delta: "the request."
        }),
        makeEvent(4, 40, { type: "REASONING_MESSAGE_END", messageId: "reason-1" }),
        makeEvent(5, 50, { type: "TEXT_MESSAGE_START", messageId: "message-1" }),
        makeEvent(6, 60, {
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "message-1",
          delta: "Hello "
        }),
        makeEvent(7, 72, {
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "message-1",
          delta: "world"
        }),
        makeEvent(8, 90, { type: "TEXT_MESSAGE_END", messageId: "message-1" })
      ]
    });

    expect(transcript).toHaveLength(2);

    const reasoning = transcript[0] as ReasoningBlockItem;
    expect(reasoning).toMatchObject({
      kind: "reasoning-block",
      content: "Check the request.",
      startEventId: "event-1",
      endEventId: "event-4",
      durationMs: 40,
      status: "complete",
      chunkCount: 2
    });

    const assistant = transcript[1] as AssistantMessageItem;
    expect(assistant).toMatchObject({
      kind: "assistant-message",
      content: "Hello world",
      startEventId: "event-5",
      endEventId: "event-8",
      durationMs: 40,
      status: "complete",
      chunkCount: 2
    });
  });

  it("marks messages without an end event as streaming", () => {
    const transcript = buildTranscript({
      events: [
        makeEvent(1, 0, { type: "TEXT_MESSAGE_START", messageId: "message-1" }),
        makeEvent(2, 15, {
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "message-1",
          delta: "Still talking"
        })
      ]
    });

    expect(transcript[0]).toMatchObject({
      kind: "assistant-message",
      content: "Still talking",
      durationMs: 15,
      status: "streaming"
    });
  });

  it("assembles valid tool arguments and pairs results by toolCallId", () => {
    const transcript = buildTranscript({
      events: [
        makeEvent(1, 0, {
          type: "TOOL_CALL_START",
          toolCallId: "call-1",
          toolCallName: "get_weather"
        }),
        makeEvent(2, 10, {
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-1",
          delta: '{"city":'
        }),
        makeEvent(3, 20, {
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-1",
          delta: '"Paris"}'
        }),
        makeEvent(4, 30, { type: "TOOL_CALL_END", toolCallId: "call-1" }),
        makeEvent(5, 45, {
          type: "TOOL_CALL_RESULT",
          toolCallId: "call-1",
          content: '{"temperature":18}'
        })
      ]
    });

    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({
      kind: "tool-call",
      toolCallId: "call-1",
      toolCallName: "get_weather",
      args: '{"city":"Paris"}',
      parsedArgs: { city: "Paris" },
      argsStatus: "valid-json",
      startEventId: "event-1",
      endEventId: "event-4",
      durationMs: 45,
      result: '{"temperature":18}',
      resultEventId: "event-5"
    });
  });

  it("flags malformed and unclosed tool arguments", () => {
    const invalid = buildTranscript({
      events: [
        makeEvent(1, 0, {
          type: "TOOL_CALL_START",
          toolCallId: "call-bad",
          toolCallName: "broken"
        }),
        makeEvent(2, 10, {
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-bad",
          delta: '{"city":'
        }),
        makeEvent(3, 20, { type: "TOOL_CALL_END", toolCallId: "call-bad" })
      ]
    })[0] as ToolCallItem;

    expect(invalid.argsStatus).toBe("invalid-json");
    expect(invalid.parsedArgs).toBeUndefined();

    const streaming = buildTranscript({
      events: [
        makeEvent(1, 0, {
          type: "TOOL_CALL_START",
          toolCallId: "call-open",
          toolCallName: "pending"
        }),
        makeEvent(2, 10, {
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-open",
          delta: '{"partial":true}'
        })
      ]
    })[0] as ToolCallItem;

    expect(streaming.argsStatus).toBe("streaming");
    expect(streaming.parsedArgs).toBeUndefined();
  });
});

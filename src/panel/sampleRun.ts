import type { AgUiEvent } from "../lib/agui";
import type { CapturedEvent, CapturedRun } from "../shared/types";

const STARTED_AT = Date.UTC(2026, 0, 15, 10, 42, 0);
const REQUEST_ID = "sample-request";
const RUN_ID = "sample-run-weather";
const THREAD_ID = "sample-thread-weather";

function makeEvent(
  seq: number,
  offset: number,
  event: AgUiEvent
): CapturedEvent {
  const receivedAt = STARTED_AT + offset;
  const withTimestamp: AgUiEvent = {
    timestamp: new Date(receivedAt).toISOString(),
    ...event
  };
  const rawFrame = `data: ${JSON.stringify(withTimestamp)}\n\n`;

  return {
    id: `sample-event-${seq}`,
    requestId: REQUEST_ID,
    seq,
    receivedAt,
    event: withTimestamp,
    rawFrame
  };
}

export const SAMPLE_RUN: CapturedRun = {
  id: "sample-run",
  tabId: 0,
  requestId: REQUEST_ID,
  url: "https://api.example.com/agui/agent/run",
  method: "POST",
  status: 200,
  contentType: "text/event-stream",
  requestHeaders: {
    accept: "text/event-stream",
    "content-type": "application/json"
  },
  input: {
    threadId: THREAD_ID,
    runId: RUN_ID,
    messages: [
      {
        id: "sample-message-user",
        role: "user",
        content: "What is the weather in San Francisco right now?"
      }
    ],
    tools: [
      {
        name: "get_weather",
        description: "Look up current weather for a city.",
        parameters: {
          city: "string",
          units: "metric | imperial"
        }
      }
    ]
  },
  threadId: THREAD_ID,
  runId: RUN_ID,
  protocolVersion: "1.0",
  transport: "sse",
  statusLabel: "finished",
  startedAt: STARTED_AT,
  endedAt: STARTED_AT + 1840,
  diagnostics: [],
  droppedEvents: 0,
  dropWarned: false,
  events: [
    makeEvent(1, 0, {
      type: "RUN_STARTED",
      threadId: THREAD_ID,
      runId: RUN_ID,
      protocolVersion: "1.0",
      metadata: { source: "sample-run" }
    }),
    makeEvent(2, 24, {
      type: "TEXT_MESSAGE_START",
      messageId: "sample-message-assistant",
      role: "assistant"
    }),
    makeEvent(3, 180, {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "sample-message-assistant",
      delta: "I'll check the current weather"
    }),
    makeEvent(4, 316, {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "sample-message-assistant",
      delta: " in San Francisco."
    }),
    makeEvent(5, 520, {
      type: "TEXT_MESSAGE_END",
      messageId: "sample-message-assistant"
    }),
    makeEvent(6, 610, {
      type: "TOOL_CALL_START",
      toolCallId: "sample-tool-weather",
      toolCallName: "get_weather",
      parentMessageId: "sample-message-assistant"
    }),
    makeEvent(7, 744, {
      type: "TOOL_CALL_ARGS",
      toolCallId: "sample-tool-weather",
      delta: '{"city":"San Francisco","units":"metric"}'
    }),
    makeEvent(8, 880, {
      type: "TOOL_CALL_END",
      toolCallId: "sample-tool-weather"
    }),
    makeEvent(9, 1010, {
      type: "STATE_SNAPSHOT",
      snapshot: {
        weather: {
          city: "San Francisco",
          unit: "fahrenheit",
          temperature: 68
        },
        assistant: {
          tone: "concise",
          steps: 0
        }
      }
    }),
    makeEvent(10, 1240, {
      type: "STATE_DELTA",
      delta: [
        { op: "replace", path: "/weather/unit", value: "celsius" },
        { op: "replace", path: "/weather/temperature", value: 20 }
      ]
    }),
    makeEvent(11, 1480, {
      type: "STATE_DELTA",
      delta: [
        { op: "add", path: "/weather/condition", value: "foggy" },
        { op: "replace", path: "/assistant/steps", value: 2 }
      ]
    }),
    makeEvent(12, 1840, {
      type: "RUN_FINISHED",
      threadId: THREAD_ID,
      runId: RUN_ID,
      outcome: { type: "success" }
    })
  ]
};

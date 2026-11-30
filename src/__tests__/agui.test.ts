import { describe, expect, it } from "vitest";
import {
  eventFamily,
  eventSummary,
  isTerminalEvent,
  validateEvent,
  validateStatefulEvent,
  type AgUiEvent
} from "../lib/agui";

describe("AG-UI helpers", () => {
  it("maps event types to families", () => {
    expect(eventFamily("RUN_STARTED")).toBe("lifecycle");
    expect(eventFamily("TEXT_MESSAGE_CONTENT")).toBe("text");
    expect(eventFamily("TOOL_CALL_ARGS")).toBe("tool");
    expect(eventFamily("STATE_DELTA")).toBe("state");
    expect(eventFamily("REASONING_MESSAGE_CONTENT")).toBe("reasoning");
    expect(eventFamily("ACTIVITY_DELTA")).toBe("activity");
    expect(eventFamily("SUBAGENT_ERROR")).toBe("subagent");
    expect(eventFamily("CUSTOM")).toBe("passthrough");
    expect(eventFamily("MYSTERY")).toBe("unknown");
  });

  it("detects terminal events and builds summaries", () => {
    expect(isTerminalEvent({ type: "RUN_FINISHED" })).toBe(true);
    expect(isTerminalEvent({ type: "RUN_ERROR" })).toBe(true);
    expect(isTerminalEvent({ type: "STEP_FINISHED" })).toBe(false);
    expect(eventSummary({ type: "TEXT_MESSAGE_CONTENT", delta: "hello" })).toBe("hello");
    expect(
      eventSummary({
        type: "TOOL_CALL_START",
        toolCallId: "call-42",
        toolCallName: "get_weather"
      })
    ).toBe("get_weather");
  });

  it("validates lifecycle fields and unknown types", () => {
    const missingIds = validateEvent({ type: "RUN_STARTED" }, 1);
    expect(missingIds).toContain("#1 RUN_STARTED: threadId and runId are required");

    const protocol = validateEvent(
      { type: "CUSTOM", protocolVersion: 1 } as unknown as AgUiEvent,
      2
    );
    expect(protocol).toContain("#2 CUSTOM: protocolVersion must be a string");

    const unknown = validateEvent({ type: "MYSTERY" }, 3);
    expect(unknown[0]).toContain("unknown event type");
  });

  it("checks stateful ordering and open resources", () => {
    const contentWithoutStart = validateStatefulEvent(
      [],
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "hi" },
      1
    );
    expect(contentWithoutStart[0]).toContain("first event must be RUN_STARTED");

    const afterTerminal = validateStatefulEvent(
      [
        { type: "RUN_STARTED", threadId: "t1", runId: "r1" },
        { type: "RUN_FINISHED", threadId: "t1", runId: "r1" }
      ],
      { type: "CUSTOM" },
      3
    );
    expect(afterTerminal[0]).toContain("event emitted after a terminal run event");

    const openMessage = validateStatefulEvent(
      [{ type: "TEXT_MESSAGE_START", messageId: "m1" } as AgUiEvent],
      { type: "TEXT_MESSAGE_START", messageId: "m1" },
      2
    );
    expect(openMessage[0]).toContain("messageId m1 is already open");
  });
});

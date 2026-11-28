import { describe, expect, it } from "vitest";
import { parseAgUiFrame, SseStreamDecoder } from "../lib/sse";

describe("SseStreamDecoder", () => {
  it("joins frames split across chunks", () => {
    const decoder = new SseStreamDecoder();

    const first = decoder.push('data: {"type":"RUN_ST');
    const second = decoder.push('ARTED","runId":"run-1"}\n\n');

    expect(first.decoded).toHaveLength(0);
    expect(second.decoded).toHaveLength(1);
    expect(second.decoded[0].event).toMatchObject({ type: "RUN_STARTED", runId: "run-1" });
  });

  it("handles CRLF boundaries and multiline data fields", () => {
    const decoder = new SseStreamDecoder();

    decoder.push('data: {"type":"CUSTOM","payload":\r');
    const pushed = decoder.push('\ndata:   {"note":"ok"}}\r\n');
    const flushed = decoder.flush();
    const decoded = [...pushed.decoded, ...flushed.decoded];

    expect(decoded).toHaveLength(1);
    expect(decoded[0].event).toMatchObject({ type: "CUSTOM", payload: { note: "ok" } });
  });

  it("ignores comments and non-data fields", () => {
    const decoder = new SseStreamDecoder();

    const result = decoder.push(
      ': keep-alive\nid: 7\nevent: message\ndata: {"type":"STEP_STARTED","stepName":"s1"}\n\n'
    );

    expect(result.decoded).toHaveLength(1);
    expect(result.errors).toHaveLength(0);
    expect(result.decoded[0].event.type).toBe("STEP_STARTED");
  });

  it("reports malformed JSON without throwing", () => {
    const result = parseAgUiFrame({ data: "not-json", raw: "data: not-json" });

    expect(result.decoded).toHaveLength(0);
    expect(result.errors[0]).toContain("Invalid JSON");
  });
});

import { describe, expect, it } from "vitest";
import { redactHeaders, redactRawFrame, redactText, redactUrl, redactValue } from "../shared/redaction";

describe("redaction", () => {
  it("redacts sensitive headers", () => {
    const result = redactHeaders({
      Authorization: "Bearer abc",
      "x-api-key": "secret",
      "content-type": "text/event-stream",
      "x-trace-id": "trace-1"
    });

    expect(result.Authorization).toBe("[redacted]");
    expect(result["x-api-key"]).toBe("[redacted]");
    expect(result["content-type"]).toBe("text/event-stream");
    expect(result["x-trace-id"]).toBe("trace-1");
  });

  it("redacts URL credentials, query strings, and fragments", () => {
    const result = redactUrl("https://user:pass@example.test/agent?token=abc#frag");

    expect(result).toContain("example.test/agent");
    expect(result).not.toContain("user:pass");
    expect(result).not.toContain("token=abc");
    expect(result).not.toContain("frag");
    expect(result).toContain("[redacted]");
  });

  it("redacts nested secret keys and bearer tokens", () => {
    expect(
      redactValue({
        threadId: "t1",
        nested: { apiKey: "abc", password: "xyz", safe: "ok" }
      })
    ).toEqual({
      threadId: "t1",
      nested: { apiKey: "[redacted]", password: "[redacted]", safe: "ok" }
    });

    expect(redactText("Authorization: Bearer token123; token=abc")).toBe(
      "Authorization: Bearer [redacted] token=[redacted]"
    );
  });

  it("redacts raw JSON frames", () => {
    expect(redactRawFrame('{"type":"CUSTOM","accessToken":"abc"}')).toBe(
      '{"type":"CUSTOM","accessToken":"[redacted]"}'
    );
  });

  it.each([
    'data: {"type":"CUSTOM", "value":{"password": "private-value"}}\n\n',
    'event: custom\r\ndata: {"type":"CUSTOM",\r\ndata: "value":{"password":"private-value"}}\r\n\r\n'
  ])("rebuilds valid SSE data from nested redacted JSON", raw => {
    expect(redactRawFrame(raw)).toBe('data: {"type":"CUSTOM","value":{"password":"[redacted]"}}\n\n');
  });

  it("discards malformed frame contents", () => {
    expect(redactRawFrame('data: {"password": "private-value"')).toBe("[redacted]");
  });
});

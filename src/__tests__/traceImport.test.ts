import { describe, expect, it } from "vitest";
import { MAX_TRACE_BYTES, parseTraceImport } from "../lib/traceImport";
import { SAMPLE_RUN } from "../panel/sampleRun";
import { buildTranscript } from "../lib/transcript";
import { buildStateTimeline } from "../lib/stateTimeline";
import { generateMswHandler, generatePlaywrightMock } from "../lib/codegen";
import { eventFamily } from "../lib/agui";

function fixture() { return JSON.parse(JSON.stringify({ runs: [SAMPLE_RUN] })); }

describe("trace import", () => {
  it("does not turn imported __proto__ keys into inherited event fields", () => {
    const trace = fixture();
    trace.runs[0].events[0].event = JSON.parse('{"type":"STATE_SNAPSHOT","snapshot":{},"__proto__":{"timestamp":{"bad":true}}}');
    const [run] = parseTraceImport(JSON.stringify(trace), "prototype");
    expect(Object.getPrototypeOf(run.events[0].event)).toBe(Object.prototype);
    expect(run.events[0].event.timestamp).toBeUndefined();
  });

  it("redacts patch values addressed by sensitive JSON Pointer paths", () => {
    const trace = fixture();
    trace.runs[0].events[0].event = { type: "STATE_DELTA", delta: [
      { op: "add", path: "/credentials/apiKey", value: "private-patch-value" }
    ] };
    const [run] = parseTraceImport(JSON.stringify(trace), "secret");
    expect(JSON.stringify(run)).not.toContain("private-patch-value");
    expect(generateMswHandler(run)).not.toContain("private-patch-value");
  });
  it("opens existing exports with isolated IDs and equivalent projections", () => {
    const [run] = parseTraceImport(JSON.stringify(fixture()), "first");
    const [again] = parseTraceImport(JSON.stringify(fixture()), "second");
    expect(run.imported).toBe(true);
    expect(run.id).not.toBe(again.id);
    expect(run.id).not.toBe(SAMPLE_RUN.id);
    expect(run.events[0].id).not.toBe(SAMPLE_RUN.events[0].id);
    expect(run.events.map(e => e.event)).toEqual(SAMPLE_RUN.events.map(e => e.event));
    expect(buildTranscript(run).length).toBe(buildTranscript(SAMPLE_RUN).length);
    expect(buildStateTimeline(run.events).map(f => f.state)).toEqual(buildStateTimeline(SAMPLE_RUN.events).map(f => f.state));
    expect(run.tabId).toBe(-1);
  });

  it("rebuilds omitted frames for both mock generators and supports re-import", () => {
    const trace = fixture();
    trace.runs[0].events.forEach((event: { rawFrame?: string }) => { event.rawFrame = "[redacted]"; });
    const [run] = parseTraceImport(JSON.stringify(trace), "first");
    expect(generatePlaywrightMock(run)).toContain("RUN_STARTED");
    expect(generateMswHandler(run)).toContain("RUN_FINISHED");
    const [again] = parseTraceImport(JSON.stringify({ runs: [run] }), "second");
    expect(again.events.map(e => e.event)).toEqual(run.events.map(e => e.event));
  });

  it("redacts URLs, headers, input, events and diagnostics; discards arbitrary raw text", () => {
    const trace = fixture();
    const run = trace.runs[0];
    run.url = "https://example.test/agent?token=private-value";
    run.requestHeaders = { Authorization: "Bearer private-value" };
    run.input = { secret: "private-value" };
    run.events[0].event.metadata = { apiKey: "private-value" };
    run.events[0].rawFrame = "arbitrary private-value";
    run.diagnostics = [{ level: "warning", message: "Bearer private-value", timestamp: 1 }];
    const serialized = JSON.stringify(parseTraceImport(JSON.stringify(trace), "safe"));
    expect(serialized).not.toContain("private-value");
    expect(serialized).toContain("[redacted]");
  });

  it.each(["{", "null", "[]", "{}", '{"runs":[]}']) ("rejects invalid or empty input %s", text => {
    expect(() => parseTraceImport(text, "bad")).toThrow();
  });

  it("rejects malformed runs and duplicate sequences atomically", () => {
    const trace = fixture();
    trace.runs.push({ ...trace.runs[0], events: [{ event: { type: "CUSTOM" } }] });
    expect(() => parseTraceImport(JSON.stringify(trace), "bad")).toThrow(/Run 2/);
    const duplicate = fixture();
    duplicate.runs[0].events[1].seq = duplicate.runs[0].events[0].seq;
    expect(() => parseTraceImport(JSON.stringify(duplicate), "bad")).toThrow(/duplicate/);
  });

  it("bounds file size and run count", () => {
    expect(() => parseTraceImport(" ".repeat(MAX_TRACE_BYTES + 1), "bad")).toThrow(/10 MB/);
    expect(() => parseTraceImport(JSON.stringify({ runs: Array(101).fill({}) }), "bad")).toThrow(/100/);
  });

  it("rejects timestamps that would be unsafe to render and handles prototype-like event names", () => {
    const trace = fixture();
    trace.runs[0].events[0].event.timestamp = { invalid: true };
    expect(() => parseTraceImport(JSON.stringify(trace), "bad")).toThrow(/timestamp/);
    expect(eventFamily("constructor")).toBe("unknown");
    expect(eventFamily("__proto__")).toBe("unknown");
  });

  it("preserves unknown events and sorts events by recorded sequence", () => {
    const trace = fixture();
    trace.runs[0].events[0].event.type = "FUTURE_EVENT";
    trace.runs[0].events.reverse();
    const [run] = parseTraceImport("\uFEFF" + JSON.stringify(trace), "sorted");
    expect(run.events[0].event.type).toBe("FUTURE_EVENT");
    expect(run.events[0].seq).toBe(1);
  });
});

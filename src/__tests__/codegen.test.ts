import { describe, expect, it } from "vitest";
import { generateMswHandler, generatePlaywrightMock } from "../lib/codegen";
import type { CapturedRun } from "../shared/types";

function createRun(): CapturedRun {
  return {
    id: "run-1",
    tabId: 1,
    requestId: "request-1",
    url: "https://example.test/agent?token=redacted",
    method: "POST",
    status: 200,
    contentType: "text/event-stream",
    requestHeaders: {},
    transport: "sse",
    statusLabel: "finished",
    startedAt: 1,
    endedAt: 2,
    events: [
      {
        id: "event-1",
        requestId: "request-1",
        seq: 1,
        receivedAt: 1,
        event: { type: "RUN_STARTED", runId: "r1" },
        rawFrame: 'data: {"type":"RUN_STARTED","runId":"r1"}'
      },
      {
        id: "event-2",
        requestId: "request-1",
        seq: 2,
        receivedAt: 2,
        event: { type: "RUN_FINISHED", runId: "r1" },
        rawFrame: 'data: {"type":"RUN_FINISHED","runId":"r1"}'
      }
    ],
    diagnostics: [],
    droppedEvents: 0,
    dropWarned: false
  };
}

describe("codegen", () => {
  it("generates a Playwright page.route mock", () => {
    const code = generatePlaywrightMock(createRun());

    expect(code).toContain('await page.route("https://example.test/agent"');
    expect(code).toContain('route.request().method() !== "POST"');
    expect(code).toContain("route.fulfill");
    expect(code).toContain('"content-type": "text/event-stream"');
    expect(code).toContain("RUN_STARTED");
    expect(code).toContain("RUN_FINISHED");
    expect(code).toContain("\\n\\n");
  });

  it("generates an MSW http.post handler with a ReadableStream", () => {
    const code = generateMswHandler(createRun());

    expect(code).toContain('import { http, HttpResponse } from "msw"');
    expect(code).toContain('http.post("https://example.test/agent"');
    expect(code).toContain("new ReadableStream");
    expect(code).toContain("new HttpResponse(stream");
    expect(code).toContain("RUN_STARTED");
    expect(code).toContain("RUN_FINISHED");
  });
});

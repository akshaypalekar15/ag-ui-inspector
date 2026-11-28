import type { CapturedRun } from "../shared/types";

function routePattern(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function responseStatus(run: CapturedRun): number {
  return run.status !== undefined && run.status >= 200 && run.status < 300 ? run.status : 200;
}

function sseBody(run: CapturedRun): string {
  const frames = run.events.map((item) => item.rawFrame.replace(/[\r\n]+$/, ""));
  if (frames.length === 0) return "";
  return `${frames.join("\n\n")}\n\n`;
}

export function generatePlaywrightMock(run: CapturedRun): string {
  return [
    `await page.route(${JSON.stringify(routePattern(run.url))}, async (route) => {`,
    `  if (route.request().method() !== ${JSON.stringify(run.method)}) return route.continue();`,
    "  await route.fulfill({",
    `    status: ${responseStatus(run)},`,
    "    headers: {",
    '      "content-type": "text/event-stream",',
    '      "cache-control": "no-cache"',
    "    },",
    `    body: ${JSON.stringify(sseBody(run))}`,
    "  });",
    "});"
  ].join("\n");
}

export function generateMswHandler(run: CapturedRun): string {
  return [
    'import { http, HttpResponse } from "msw";',
    "",
    "export const handlers = [",
    `  http.post(${JSON.stringify(routePattern(run.url))}, () => {`,
    "    const encoder = new TextEncoder();",
    `    const body = ${JSON.stringify(sseBody(run))};`,
    "    const stream = new ReadableStream({",
    "      start(controller) {",
    "        controller.enqueue(encoder.encode(body));",
    "        controller.close();",
    "      }",
    "    });",
    "",
    "    return new HttpResponse(stream, {",
    `      status: ${responseStatus(run)},`,
    "      headers: {",
    '        "content-type": "text/event-stream",',
    '        "cache-control": "no-cache"',
    "      }",
    "    });",
    "  })",
    "];"
  ].join("\n");
}

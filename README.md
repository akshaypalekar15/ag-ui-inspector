# AG-UI Inspector

A Manifest V3 Chrome DevTools extension for capturing, decoding, and debugging **AG-UI 1.0** protocol streams in real time.

Instead of squinting at raw `text/event-stream` chunks in Chrome's Network tab, **AG-UI Inspector** reconstructs agent runs into a collapsible execution tree, lets you scrub through state patches step by step, and exports real agent traffic into deterministic Playwright and MSW test mocks.

## Features

* **Zero-Config Stream Capture:** Passively intercepts HTTP + Server-Sent Events (SSE) and `EventSource` traffic via Chrome DevTools Protocol (`chrome.debugger`), including nested iframes—no SDK changes required.

* **Flat & Execution Tree Views:** Switch between a chronological wire log and a nested execution tree (`RUN_STARTED` → `STEP_STARTED` → `TOOL_CALL_*` → `TEXT_MESSAGE_*`) with roll-up span durations and automatic token-chunk collapsing.

* **State Time-Travel:** Reconstructs agent state at any event in the timeline by starting from `STATE_SNAPSHOT` and immutably replaying RFC 6902 `STATE_DELTA` JSON Patches.

* **1-Click Test Codegen:** Export any captured run directly into a copy-pasteable **Playwright `page.route()`** mock or **MSW (`http.post`)** streaming handler.

* **Protocol Diagnostics:** Validates AG-UI 1.0 lifecycle rules, flags truncated streams or malformed frames, and inspects redacted `RunAgentInput` payloads.

* **Built-In Redaction:** Semantic exports scrub sensitive headers, query parameters and recognized secret keys. Opt-in raw JSONL preserves the original response bytes.

* **1-Click Sample Run:** Includes a built-in sample agent run so you can test the timeline, state time-travel, and mock generators without a live backend.

## Quick Install (Unpacked — No Build Required)

You can load the prebuilt extension directly into Chrome or Edge in \~30 seconds:

1. Download the latest `ag-ui-inspector-v*.zip` from the [**Releases**](../../releases/latest) page.

2. Unzip the archive to a local folder (verify `manifest.json` is directly inside the extracted folder).

3. Open `chrome://extensions` in your browser.

4. Toggle **Developer mode** ON in the top-right corner.

5. Click **Load unpacked** and select the extracted folder.

## Usage

Right-click an HTTP or HTTPS page and choose **Open AG-UI Inspector** to open Chrome's side panel. It follows the active web page in that browser window and begins capturing through the same debugger session used by the DevTools panel. Both views share captured runs and Attach, Detach, and Clear controls. Switching tabs resets the side panel's local selection and imported traces. Use **Detach** to stop capture for the selected page.

Both panels use Chrome's `debugger` permission for the selected HTTP or HTTPS tab. The extension requests no site grants. Capture can include cross-origin endpoints and iframes on any port. Closing the last inspector for a tab stops its capture. If Chrome blocks debugging, check the browser restrictions and select **Attach** to retry.

The **AG-UI** tab in DevTools is also available through the workflow below.

1. Open any application running AG-UI (or test immediately on the [AG-UI Dojo](https://dojo.ag-ui.com/)).

2. Open Chrome DevTools (`F12` or `Cmd+Option+I` / `Ctrl+Shift+I`) and select the **AG-UI** panel tab.

3. Wait for **Capturing**, then trigger an agent request. Use **Attach** to resume after a stop or **Load Sample Run** to explore offline.

4. Use the **Flat | Tree** toggle and **Collapse chunks** checkbox to inspect tool calls, scrub `STATE_DELTA` patches in the **State** tab, or click **Copy as Playwright Mock** / **Copy as MSW Handler**.

## Record and replay byte splits

1. Enable **Record unredacted chunks** before triggering a new SSE request. Use synthetic data because response bytes can include secrets. Reloading the same origin keeps recording enabled. Changing the top-level scheme, host or port requires enabling it again. Cross-origin API calls made by the selected page are still captured.
2. Select a live run and click **Export raw JSONL**. Each file covers one HTTP response, including all runs on that request. Exporting during capture saves the prefix observed so far.
3. Click **Download replay helper** and save `ag-ui-replay.mjs` beside your fixture. The existing JSON, Playwright and MSW actions still use reconstructed, redacted frames.

Each JSONL line represents one CDP byte block. Sequence numbers start at 1. `tMs` is a nondecreasing offset in milliseconds from CDP response receipt. `byteLength` counts decoded bytes. `base64` is the original binary payload. `source` identifies an initial buffered block or a live data notification.

```json
{"seq":1,"tMs":0,"requestId":"12.3","byteLength":2,"base64":"8J8=","source":"buffered","completion":"complete"}
{"seq":2,"tMs":35,"requestId":"12.3","byteLength":2,"base64":"jI0=","source":"data","completion":"complete"}
```

Save the two lines as `split.jsonl` to exercise a UTF-8 character split across two reads. Run this ES module with Node 20+.

```js
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { replaySse } from "./ag-ui-replay.mjs";

const trace = await readFile("split.jsonl", "utf8");
const reader = replaySse(trace, { mode: "exact-splits" }).getReader();
const decoder = new TextDecoder("utf-8", { fatal: true });
assert.equal(decoder.decode((await reader.read()).value, { stream: true }), "");
assert.equal(decoder.decode((await reader.read()).value), "🌍");
```

Every row carries the request’s `completion` at export. An open response is `in-progress`. A successful network close after a terminal AG-UI event is `complete`. Failed requests, early detach and missing terminal events yield `truncated`. Replay rejects partial traces by default. Set `incomplete: "close"` to close normally after the prefix or `incomplete: "error"` to fail the next read after the recorded bytes. Legacy files without this field retain their previous normal close behavior.

The default `deterministic` mode enqueues every chunk immediately in order. `exact-splits` supplies one recorded block per default reader pull. `paced` preserves the splits and schedules delivery at `tMs / speed` from replay start. Speed defaults to 1. Pass an AbortSignal as `signal` or cancel the reader to stop pending delivery. Use fake timers for CI timing assertions because browser scheduling can delay or bunch callbacks.

For a fetch-compatible response, inject the following function into the application’s test client. Use an exported AG-UI JSONL file for a complete stream.

```js
const mockFetch = async (_url, { signal } = {}) =>
  new Response(replaySse(trace, { mode: "paced", speed: 2, signal }), {
    headers: { "Content-Type": "text/event-stream" }
  });
```

In a Playwright test, install the helper before navigation and create the stream inside the page. This example checks the split-character fixture above.

```js
await page.addInitScript({ content: `window.replaySse = ${replaySse.toString()};` });
await page.goto(appUrl);
const text = await page.evaluate(async jsonl => {
  const body = window.replaySse(jsonl, { mode: "exact-splits" });
  return new Response(body).text();
}, trace);
assert.equal(text, "🌍");
```

Playwright’s [route.fulfill](https://playwright.dev/docs/api/class-route#route-fulfill) accepts a string or Buffer body. Use the existing route fixture for whole responses. Browser networking and intermediate consumers can coalesce bytes. [CDP streaming](https://chromedevtools.github.io/devtools-protocol/tot/Network/#method-streamResourceContent) exposes the previously buffered prefix as one block at offset zero. Exact replay reproduces observed CDP blocks only. Original server writes, packet boundaries and timing within that prefix are unavailable. EventSource messages and whole-body fallbacks alone provide no raw fixture.

Recording retains up to 8 MiB of payloads or 20,000 chunks per tab. A response counts once across its runs. Evicting its last run after the request ends releases that capacity. Overflow discards the affected trace and returns its capacity immediately. **Clear**, navigation, or turning off the last recording panel releases recordings. Downloaded JSONL is separate from **Import trace**, which accepts semantic JSON.

## Local Development

### Import a saved trace

Use **Import trace** in the panel toolbar to open a JSON file previously saved with **Export** or **Copy JSON**. Imported runs appear alongside live captures with an **Imported** label and work with Events, Messages, Diagnostics, Input, and State.

Imports stay in this panel until **Clear** or the panel closes. Importing another file replaces the previous imported runs; it does not replace live captures or send any agent requests. Invalid files leave the current runs intact. The first version accepts existing inspector exports up to 10 MB, 100 runs, 2,000 events per run, and 500 diagnostics per run.

Imported data is redacted again. Raw SSE frames are rebuilt from the redacted event objects, so exports without raw frames still support mock generation. Original SSE comments and formatting are not retained. Recorded statuses and diagnostics are preserved; importing does not rerun protocol validation.

State reconstruction also has depth, operation, work, and retained-data limits. A trace that exceeds them stops state replay with a visible error; its recorded events remain available for inspection.

### Prerequisites

* Node.js 20.19+ (required by the patched build dependencies)

* npm

### Setup & Build

```
# Install dependencies
npm install

# Run unit tests (Vitest)
npm test

# Run TypeScript typecheck
npm run typecheck

# Build production extension into dist/
npm run build

```

After running `npm run build`, load the generated `dist/` directory via `chrome://extensions` → **Load unpacked**.

## Project Architecture

```
Inspected Tab
  └─▶ chrome.debugger (CDP Network events)
        └─▶ CdpCapture (src/background/cdp-capture.ts)
              └─▶ SseStreamDecoder (src/lib/sse.ts)
                    └─▶ InspectorStore (src/background/store.ts)
                          └─▶ chrome.runtime.Port (throttled deltas)
                                └─▶ React DevTools Panel (src/panel/)

```

| Path | Responsibility | 
| ----- | ----- | 
| `src/assets/manifest.json` | Manifest V3 configuration and permissions (`debugger`, `storage`, `tabs`, `contextMenus`, `sidePanel`) |
| `src/devtools/` | Registers the `AG-UI` tab inside Chrome DevTools | 
| `src/background/sw.ts` | MV3 service worker managing panel ports and throttled state updates | 
| `src/background/cdp-capture.ts` | CDP network attachment, iframe auto-attach, and stream chunk decoding | 
| `src/background/store.ts` | Run grouping (`runId`), truncation detection, and `chrome.storage.session` persistence | 
| `src/lib/sse.ts` | Incremental SSE frame parser | 
| `src/lib/agui.ts` | AG-UI 1.0 event family mapping and structural diagnostics | 
| `src/lib/eventTree.ts` | Hierarchical event tree projection and roll-up duration calculator | 
| `src/lib/codegen.ts` | Playwright and MSW mock generator | 
| `src/lib/chunkTrace.ts` | In-memory CDP chunk recorder and JSONL export |
| `src/lib/ag-ui-replay.mjs` | Standalone replay helper packaged with the extension |
| `src/shared/redaction.ts` | Header, query string, and secret key redaction | 
| `src/panel/` | React UI, virtualized event list, and RFC 6902 state inspector | 

## Roadmap

* \[ \] WebSocket and custom transport decoding

* \[ \] Protobuf wire format support

* \[ \] Full AG-UI JSON Schema validation

* \[ \] IndexedDB retention for cross-session trace history

## Privacy & Security

Semantic captures use local session storage and redact sensitive headers, tokens and secret-matching keys. Opt-in raw response recordings stay in memory until reset or evicted. Raw JSONL contains unredacted response bytes.

## License

MIT

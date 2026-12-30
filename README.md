# AG-UI Inspector

A Manifest V3 Chrome DevTools extension for capturing, decoding, and debugging **AG-UI 1.0** protocol streams in real time.

Instead of squinting at raw `text/event-stream` chunks in Chrome's Network tab, **AG-UI Inspector** reconstructs agent runs into a collapsible execution tree, lets you scrub through state patches step by step, and exports real agent traffic into deterministic Playwright and MSW test mocks.

## Features

* **Zero-Config Stream Capture:** Passively intercepts HTTP + Server-Sent Events (SSE) and `EventSource` traffic via Chrome DevTools Protocol (`chrome.debugger`), including nested iframes—no SDK changes required.

* **Flat & Execution Tree Views:** Switch between a chronological wire log and a nested execution tree (`RUN_STARTED` → `STEP_STARTED` → `TOOL_CALL_*` → `TEXT_MESSAGE_*`) with roll-up span durations and automatic token-chunk collapsing.

* **State Time-Travel:** Reconstructs agent state at any event in the timeline by starting from `STATE_SNAPSHOT` and immutably replaying RFC 6902 `STATE_DELTA` JSON Patches.

* **1-Click Test Codegen:** Export any captured run directly into a copy-pasteable **Playwright `page.route()`** mock or **MSW (`http.post`)** streaming handler.

* **Protocol Diagnostics:** Validates AG-UI 1.0 lifecycle rules, flags truncated streams or malformed frames, and inspects redacted `RunAgentInput` payloads.

* **Built-In Redaction:** Automatically scrubs sensitive headers, query parameters, and secret/token/password keys before storing or exporting traces.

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
| `src/shared/redaction.ts` | Header, query string, and secret key redaction | 
| `src/panel/` | React UI, virtualized event list, and RFC 6902 state inspector | 

## Roadmap

* \[ \] WebSocket and custom transport decoding

* \[ \] Protobuf wire format support

* \[ \] Full AG-UI JSON Schema validation

* \[ \] IndexedDB retention for cross-session trace history

## Privacy & Security

All captured traffic stays strictly local within your browser's memory and `chrome.storage.session`. Sensitive authorization headers, tokens, and secret-matching keys are redacted before storage or export.

## License

MIT

# AG-UI Inspector Codemap

## Purpose

Manifest V3 Chrome DevTools extension that passively captures AG-UI protocol traffic from the inspected tab and renders it as runs, events, diagnostics, and raw SSE frames.

Current scope: HTTP + Server-Sent Events, AG-UI 1.0 structural and lifecycle validation, run grouping, redaction, filtering, incremental panel deltas, session persistence, token-chunk collapsing, execution tree, conversation transcript, state time travel, Playwright/MSW mock codegen, Vitest coverage, sample run, and JSON export.

## Quick navigation

| Area | Files |
| --- | --- |
| DevTools panel registration | `src/devtools/devtools.ts`, `src/devtools/devtools.html` |
| React UI | `src/panel/App.tsx`, `src/panel/components/*.tsx`, `src/panel/hooks/useInspectorPort.ts`, `src/panel/EventList.tsx`, `src/panel/panel.css`, `src/panel/panel.tsx`, `src/panel/panel.html` |
| Extension runtime | `src/background/sw.ts` |
| CDP network capture | `src/background/cdp-capture.ts` |
| Run/event assembly | `src/background/store.ts` |
| AG-UI protocol helpers | `src/lib/agui.ts` |
| Execution tree | `src/lib/eventTree.ts` |
| Conversation transcript | `src/lib/transcript.ts` |
| State timeline and JSON Patch | `src/lib/stateTimeline.ts` |
| SSE decoder | `src/lib/sse.ts` |
| Test mock codegen | `src/lib/codegen.ts` |
| JSON trace import validation and redaction | `src/lib/traceImport.ts` |
| Shared contracts | `src/shared/types.ts` |
| Redaction | `src/shared/redaction.ts` |
| Extension manifest | `src/assets/manifest.json` |
| Build config | `webpack.config.js`, `tsconfig.json`, `package.json` |
| Tests | `src/__tests__/*.test.ts` |

## Runtime architecture

```txt
Inspected tab
  -> chrome.debugger / CDP Network events
  -> CdpCapture
  -> SseStreamDecoder / parseAgUiFrame
  -> InspectorStore
  -> throttled run/event/diagnostic delta messages
  -> chrome.runtime Port
  -> React DevTools panel
```

### Entry points

- `src/devtools/devtools.ts` registers the `AG-UI` DevTools panel with `panel.html`.
- `src/panel/panel.tsx` mounts the React app into `#root`.
- `src/background/sw.ts` is the MV3 service worker and owns all capture state.
- `webpack.config.js` builds `background.js`, `devtools.js`, and `panel.js`.

## Capture pipeline

1. `useInspectorPort` connects a `chrome.runtime.Port` named `agui-panel` and sends `initialize` with the inspected tab id.
2. `handleMessage` in the service worker handles panel messages and calls `CdpCapture.attach` for `initialize` and `attach`.
3. `CdpCapture.attach` calls `chrome.debugger.attach`, enables `Network`, and enables flattened auto-attach for iframes.
4. `CdpCapture.handleEventInternal` routes CDP events:
   - `Network.requestWillBeSent` calls `InspectorStore.trackRequest`.
   - `Network.responseReceived` marks the response and starts `Network.streamResourceContent`.
   - `Network.dataReceived` base64-decodes stream chunks into the SSE parser.
   - `Network.eventSourceMessageReceived` handles EventSource-style transports.
   - `Network.loadingFinished` and `Network.loadingFailed` flush decoders and finalize runs.
5. `InspectorStore.ingestSseChunk` feeds chunks into `SseStreamDecoder`.
6. `SseStreamDecoder` incrementally parses SSE frames; `parseAgUiFrame` parses each `data:` payload as one AG-UI JSON event.
7. `InspectorStore.consumeResult` redacts, deduplicates, validates, and stores decoded events and diagnostics.
8. `applyStoreChange` aggregates store changes into explicit `run-updated`, `event-appended`, `diagnostics-appended`, `runs-removed`, and `meta-updated` messages and throttles them to the panel.

## Run assembly

- `InspectorStore.trackRequest` tracks candidate requests by Accept header or `RunAgentInput` shape.
- `InspectorStore.markResponse` marks SSE responses as streamable and records status and content type.
- `InspectorStore.ensureRun` selects or creates a run for each event and separates repeated `runId` values.
- `InspectorStore.createRun` creates `CapturedRun` records with URL, headers, input, transport, status, and timing.
- `InspectorStore.finalizeRequest` flags missing terminal events as `truncated` and empty streams as `unsupported`.
- `InspectorStore.snapshot` produces the serializable `InspectorState` used for initial load, persistence, and export.
- `InspectorStore.hydrate` restores runs, diagnostics, and counters from `chrome.storage.session`; debugger attachment is not restored.
- `InspectorStore.persist` debounces writes to `chrome.storage.session` after capture changes.

## Protocol support

- `FAMILY_BY_TYPE` maps all AG-UI 1.0 event types to families.
- `validateEvent` performs structural checks for lifecycle fields, correlation ids, deltas, JSON Patch arrays, metadata, and outcome shape.
- `validateStatefulEvent` checks first-event ordering, terminal boundaries, repeated run starts, and message/tool/step open-close balance.
- `eventSummary` creates short row summaries for the UI.
- `isChunkContentEvent`, `isStateSnapshotEvent`, and `isStateDeltaEvent` identify stream content and state material.
- `sse.ts` follows the HTTP+SSE binding: one JSON object per `data:` frame, LF framing, multiline `data:` joins, ignored `event/id/retry`, and ignored comment lines.

## UI

- `useInspectorPort` owns port connection, reconnect backoff, state snapshots, delta merging, notices, and messaging.
- `App` composes the header, run selection, export, codegen copy actions, and run details.
- `RunList` renders captured runs; `RunDetails` owns the events/diagnostics/input/state tabs.
- `EventTable` filters events, collapses consecutive message-content chunks by default, and keeps tool/state events visible.
- `EventList` virtualizes filtered rows and expands collapsed chunk groups into selectable events.
- `EventDetail`, `DiagnosticsView`, and `RunInputView` render the existing detail panes.
- `MessagesView` uses `buildTranscript` to combine input messages with streamed assistant text, reasoning, and tool calls, with links back to source events.
- `StateView` uses `buildStateTimeline` to scrub state frames, inspect patch operations and touched paths, follow the latest frame, and view or copy JSON. `StateInspector.tsx` is an older unmounted component.

## Shared data model

Defined in `src/shared/types.ts`:

- `CapturedEvent`: one decoded AG-UI event with sequence, timestamp, redacted raw frame, and request id.
- `Diagnostic`: info/warning/error produced by parsing, validation, or lifecycle checks.
- `CapturedRun`: grouped stream with HTTP metadata, redacted input, events, diagnostics, and status label.
- `InspectorState`: full panel snapshot.
- `RunSummary`: run metadata without stored events or diagnostics.
- `StateDelta`: `run-updated`, `event-appended`, `diagnostics-appended`, `runs-removed`, `meta-updated`.
- `PanelToBackground`: `initialize`, `attach`, `detach`, `clear`, `dismiss-error`, `request-state`.
- `BackgroundToPanel`: `state`, explicit `StateDelta` messages, `error`.

`src/shared/redaction.ts` redacts sensitive headers, query strings, secret-like object keys, and text/JSON raw frames before storage and export.

## Build and load

```powershell
npm ci
npm run test
npm run typecheck
npm run build
```

Load `dist/` in Chrome via `chrome://extensions` → Developer mode → Load unpacked. Open DevTools on a target page and select the **AG-UI** panel.

## Limits

- Captured runs survive service worker restarts via `chrome.storage.session`; debugger attachment does not.
- HTTP + SSE is implemented. Protobuf is reported as unsupported; WebSocket/custom transports are not decoded.
- Validation is a practical structural/stateful subset, not full generated JSON Schema validation.
- Vitest covers SSE framing, AG-UI validation, redaction, run assembly, session persistence, and mock codegen.
- The nine Vitest files also cover execution tree, state timeline, and transcript projections. Chrome/CDP integration and React interaction are not automated.
- `chrome.debugger` requires the permission and shows Chrome's debugging infobar.

## Extension points

- Add transports in `cdp-capture.ts` and new frame decoders beside `sse.ts`.
- Replace lightweight checks in `agui.ts` with generated JSON Schema validation.
- Switch persistence in `store.ts` from `chrome.storage.session` to IndexedDB for cross-session retention.
- Expand the existing `MessagesView` for more AG-UI message variants and add dedicated activity or subagent views if needed.
- Add popup or side panel entries in `webpack.config.js` and `src/assets/manifest.json`.

## Deeper implementation notes

### Capture and run boundaries

`useInspectorPort` connects to the `agui-panel` runtime port and sends `initialize` with the inspected tab id. The worker sends a full snapshot, then attempts debugger attachment. `CdpCapture` uses CDP 1.3, enables `Network`, and requests flattened auto-attachment for iframe targets. It reads buffered bytes with `Network.streamResourceContent`, later base64 chunks with `Network.dataReceived`, EventSource payloads with `Network.eventSourceMessageReceived`, and falls back to `Network.getResponseBody` when a completed SSE response produced no events. A per-request streaming `TextDecoder` handles UTF-8 across chunk boundaries.

The store selects requests whose Accept header includes `text/event-stream` or whose POST body resembles `RunAgentInput` (`messages` plus `threadId` or `runId`). It fetches missing POST data through CDP. A 200 SSE response gets a decoder. Other candidate responses become error or unsupported runs with diagnostics. `RUN_STARTED` creates a run; repeated `runId` values within a request create separate runs. `RUN_FINISHED` and `RUN_ERROR` set terminal status. Closing with events but no terminal event marks a run truncated.

The store caps history at 100 runs, 2,000 events per run, and 500 diagnostics. It persists debounced snapshots to `chrome.storage.session`, restores runs after a service worker restart, and resets attachment state. `sw.ts` batches changes every 80 ms as run summaries, appended events, diagnostics, removals, and metadata; the panel merges these deltas and reconnects with backoff.

### UI projections

The Events tab offers flat and execution-tree views, text and family filters, consecutive text/reasoning chunk collapsing, virtual rows, and keyboard navigation. `eventTree.ts` correlates run, step, tool, message, and reasoning spans and calculates durations. The Messages tab uses `transcript.ts` to assemble input history, assistant text, reasoning text, tool arguments/results, and jump-to-event links. The active State tab uses the pure `stateTimeline.ts` engine for RFC 6902 add/remove/replace/move/copy/test operations, an implicit empty baseline when needed, per-frame errors, and touched-path highlights. `StateInspector.tsx` imports `fast-json-patch` but is not mounted.

`App.tsx` owns run and event selection, attach/detach/clear controls, resizable panes, a panel-local sample run, JSON copy/download, and Playwright/MSW mock copy actions. Export omits raw frames by default; the optional raw-frame setting includes the already redacted stored frames. `codegen.ts` replays assembled SSE frames as one response body. Playwright uses the captured method; MSW currently always emits `http.post`. Neither reproduces original chunk timing.

### Feature limits relevant to new work

HTTP/SSE and EventSource are the decoded transports. Protobuf is explicitly reported as unsupported; WebSocket and custom transports have no decoder. `agui.ts` classifies activity, subagent, and message-snapshot events, but there are no dedicated reconstructed views for them. Validation checks selected shapes and lifecycle rules rather than full AG-UI JSON Schema. Persistence lasts only for the browser session; there is no cross-session archive. Tests cover pure helpers and the store, not live Chrome/CDP capture or panel interactions. Preserve `shared/redaction.ts` on any new storage, export, or capture path.

### JSON trace import

`App.tsx` reads exported JSON files and calls the pure `parseTraceImport` helper. The helper validates run/event envelopes, enforces file and collection limits, redacts imported fields, assigns fresh local IDs, and reconstructs SSE frames from redacted event payloads. Imported runs are labeled and held only in panel state alongside live runs; a new import replaces the previous imported batch. Clear removes them, and closing the panel discards them. Failed imports leave current runs untouched. Existing views and mock generators consume imported runs without a new capture or protocol execution. `traceImport.test.ts` covers import compatibility, projections, re-export/import, redaction, mock generation, malformed input, ID isolation, and limits.

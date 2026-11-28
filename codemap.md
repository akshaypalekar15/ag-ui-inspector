# AG-UI Inspector Codemap

## Purpose

Manifest V3 Chrome DevTools extension that passively captures AG-UI protocol traffic from the inspected tab and renders it as runs, events, diagnostics, and raw SSE frames.

Current scope: HTTP + Server-Sent Events, AG-UI 1.0 structural and lifecycle validation, run grouping, redaction, filtering, incremental panel deltas, session persistence, token-chunk collapsing, state time travel, Playwright/MSW mock codegen, Vitest coverage, and JSON export.

## Quick navigation

| Area | Files |
| --- | --- |
| DevTools panel registration | `src/devtools/devtools.ts`, `src/devtools/devtools.html` |
| React UI | `src/panel/App.tsx`, `src/panel/components/*.tsx`, `src/panel/hooks/useInspectorPort.ts`, `src/panel/EventList.tsx`, `src/panel/panel.css`, `src/panel/panel.tsx`, `src/panel/panel.html` |
| Extension runtime | `src/background/sw.ts` |
| CDP network capture | `src/background/cdp-capture.ts` |
| Run/event assembly | `src/background/store.ts` |
| AG-UI protocol helpers | `src/lib/agui.ts` |
| SSE decoder | `src/lib/sse.ts` |
| Test mock codegen | `src/lib/codegen.ts` |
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
- `StateInspector` reconstructs agent state at the selected event using the latest `STATE_SNAPSHOT` plus RFC 6902 `STATE_DELTA` patches.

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
- `chrome.debugger` requires the permission and shows Chrome's debugging infobar.

## Extension points

- Add transports in `cdp-capture.ts` and new frame decoders beside `sse.ts`.
- Replace lightweight checks in `agui.ts` with generated JSON Schema validation.
- Switch persistence in `store.ts` from `chrome.storage.session` to IndexedDB for cross-session retention.
- Add reconstructed message and tool views beside `StateInspector` in the panel.
- Add popup or side panel entries in `webpack.config.js` and `src/assets/manifest.json`.

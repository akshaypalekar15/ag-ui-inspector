# Project Context: AG-UI Inspector (Chrome DevTools Extension)

You are working on **AG-UI Inspector**, a Manifest V3 Chrome DevTools extension that captures AG-UI 1.0 protocol traffic (HTTP + Server-Sent Events) from an inspected tab and renders runs, events, diagnostics, and raw SSE frames inside a custom `AG-UI` DevTools panel.

## Tech Stack & Build
- **Language & UI:** TypeScript, React (`src/panel/`).
- **Bundler:** Webpack (`webpack.config.js`) producing three deterministic entries: `background.js`, `devtools.js`, and `panel.js` into `dist/`.
- **Manifest:** `src/assets/manifest.json` (Manifest V3, uses `chrome.debugger`).
- **Verification Commands:** Always run `npm run typecheck` and `npm run build` (plus `npm run test` once Vitest is added) before finishing a task.

## Runtime Architecture & Data Flow
`Inspected Tab` → `chrome.debugger` (CDP Network events) → `CdpCapture` (`src/background/cdp-capture.ts`) → `SseStreamDecoder` (`src/lib/sse.ts`) → `InspectorStore` (`src/background/store.ts`) → `chrome.runtime.Port` (`agui-panel`) → React Panel (`src/panel/App.tsx`).

## Key File Map
- `src/background/sw.ts`: MV3 service worker; owns capture state and port routing.
- `src/background/cdp-capture.ts`: Attaches `chrome.debugger`, enables `Network` + flattened iframe auto-attach, streams chunks via `Network.streamResourceContent`.
- `src/background/store.ts`: Tracks candidate requests, groups runs by `runId` (`RUN_STARTED`), flags truncated streams, and manages `InspectorState`.
- `src/lib/sse.ts`: Incremental SSE frame decoder (LF framing, multiline `data:` joins, one AG-UI JSON event per frame).
- `src/lib/agui.ts`: AG-UI 1.0 event family mapping, structural validation, and UI row summaries.
- `src/shared/types.ts`: Shared contracts (`CapturedEvent`, `CapturedRun`, `Diagnostic`, `InspectorState`, `PanelToBackground`, `BackgroundToPanel`).
- `src/shared/redaction.ts`: Redacts sensitive headers, query strings, and secret/token/password keys before storing data.
- `src/panel/App.tsx`: Root React DevTools panel UI.

## Strict Guardrails
1. **Stay on Webpack + CDP:** Do NOT introduce WXT, Vite, or `window.fetch` monkey-patching unless explicitly requested.
2. **Preserve Redaction:** Never bypass `src/shared/redaction.ts` when storing or exporting request headers, URLs, or `RunAgentInput`.
3. **Keep `src/lib/` Pure:** Keep `sse.ts`, `agui.ts`, and any new helpers (like `codegen.ts`) free of `chrome.*` APIs so they remain easily unit-testable.
4. **No Unrequested Refactors:** Make targeted, minimal changes that keep `dist/` loadable in `chrome://extensions`.
5. **Branch Before Push:** Always `git fetch origin`, create a new branch from latest `origin/main`, commit there, and push that branch. Do not push directly to `main` unless explicitly requested.

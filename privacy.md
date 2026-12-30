# Privacy Policy — AG-UI Inspector

Last updated December 30, 2026

AG-UI Inspector is a Manifest V3 Chrome DevTools and Side Panel extension for inspecting AG-UI 1.0 Server-Sent Events (SSE) agent streams.

## Capture and storage

Opening the AG-UI DevTools panel or side panel starts capture for the selected HTTP or HTTPS tab. The side panel follows the active web page in its window. Capture can include iframe traffic and requests to other origins. Select **Detach**, stop debugging in Chrome, or close the last inspector for that tab to end capture.

The extension processes network metadata, request bodies and SSE data locally to identify AG-UI runs. It applies redaction rules to sensitive headers, URL credentials, query strings, fragments and recognized secrets in inputs, events and frames. Messages, tool arguments and state can still contain private information.

The extension rebuilds semantic SSE data frames from redacted events, omitting original formatting, comments and other SSE fields. Detaching discards pending request data and marks unfinished runs as truncated.

**Record unredacted chunks** is off by default. When enabled, the extension temporarily keeps original SSE response bytes, request IDs, byte counts, completion status and timing in memory for the inspected tab. **Export raw JSONL** writes the selected request’s recorded bytes to a local file. Base64 preserves secrets and personal data present in the response. This recording is excluded from session storage, standard JSON exports and generated semantic mocks.

Clear, page loads, closing the tab or disabling or closing the last recording panel discards these in-memory recordings. Same-origin reloads keep recording enabled. Changing the inspected page’s scheme, hostname or port turns off raw recording across panels for that tab. A new origin requires a fresh opt-in.

The extension keeps captured runs, diagnostics and counters in `chrome.storage.session` across service worker restarts. **Clear**, page loads and tab closure clear the corresponding capture. Chrome clears session storage on browser restart, extension reload, update or disablement. Imported traces and filter selections stay in panel memory.

The extension sends no telemetry or captured traffic to external servers. Copy and Export place data on your clipboard or in a local file at your request. Review the contents before sharing.

## Permissions Used

- `debugger` allows Chrome DevTools Protocol access to the selected tab. Chrome displays a debugging notice during capture.
- `tabs` lets the extension identify the active tab, check its URL and respond to navigation and tab closure.
- `storage` keeps the session data described above.
- `contextMenus` opens the inspector from the page menu.
- `sidePanel` displays the inspector alongside the page. The manifest also registers a DevTools page.

The extension declares zero required or optional host permissions and requests no site grants at runtime. Chrome's debugger permission provides broad access to eligible tabs. The extension limits its own attachment to HTTP and HTTPS pages selected through the inspector.

## Contact & Source

- Repository: https://github.com/akshaypalekar15/ag-ui-inspector

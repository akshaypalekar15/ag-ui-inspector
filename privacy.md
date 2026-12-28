# Privacy Policy — AG-UI Inspector

Last updated: December 22, 2026

AG-UI Inspector is a Manifest V3 Chrome DevTools and Side Panel extension for inspecting AG-UI 1.0 Server-Sent Events (SSE) agent streams.

## Data Collection & Storage

- **No external telemetry or backend upload:** Captured SSE frames, reconstructed transcripts, tool-call arguments, and RFC 6902 state timelines are processed locally in your browser and are not transmitted to external servers by the extension.
- **Local settings:** Preferences and filter states are stored locally via `chrome.storage`.

## Permissions Used

- `debugger`: Attaches on demand to observe SSE/network frames for AG-UI inspection.
- `sidePanel` & `devtools_page`: Renders the inspection UI.
- `tabs` & `contextMenus`: Identifies the active tab and supports opening/targeting the inspector.
- `host_permissions` (`<all_urls>`): Supports passive inspection across local, staging, or production AG-UI endpoints when explicitly used.

## Contact & Source

- Repository: https://github.com/akshaypalekar15/ag-ui-inspector

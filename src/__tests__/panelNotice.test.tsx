import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import App from "../panel/App";
import { useInspectorPort } from "../panel/hooks/useInspectorPort";

vi.mock("../panel/hooks/useInspectorPort", () => ({ useInspectorPort: vi.fn() }));

function renderClearedPanel(notice: string, captureError?: string): string {
  vi.mocked(useInspectorPort).mockReturnValue({
    state: {
      tabId: 42, attached: false, runs: [], diagnostics: [],
      totalEvents: 0, droppedEvents: 0, captureError
    },
    connected: true, recordChunks: false, notice, notify: vi.fn(), send: vi.fn(), dismissNotice: vi.fn()
  });
  return renderToStaticMarkup(<App tabId={42} />);
}

describe("panel notices after Clear", () => {
  const sampleNotice = "Sample run loaded into local panel state.";

  it("hides the sample notice when the panel returns to the empty state", () => {
    const html = renderClearedPanel(sampleNotice);
    expect(html).toContain("No runs captured yet");
    expect(html).not.toContain(sampleNotice);
    expect(html).not.toContain("Dismiss");
  });

  it("keeps capture errors and unrelated notices visible", () => {
    expect(renderClearedPanel(sampleNotice, "Debugger blocked")).toContain("Debugger blocked");
    expect(renderClearedPanel("Clipboard unavailable")).toContain("Clipboard unavailable");
  });
});

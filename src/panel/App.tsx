import { useEffect, useMemo, useState } from "react";
import { generateMswHandler, generatePlaywrightMock } from "../lib/codegen";
import type { CapturedRun, InspectorState } from "../shared/types";
import RunDetails, { type DetailView } from "./components/RunDetails";
import RunList from "./components/RunList";
import { filterEvents } from "./components/EventTable";
import type { FamilyFilter } from "./filters";
import { useInspectorPort } from "./hooks/useInspectorPort";

export default function App() {
  const { state, connected, notice, notify, send, dismissNotice } = useInspectorPort();
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [view, setView] = useState<DetailView>("events");
  const [includeRawFrames, setIncludeRawFrames] = useState(false);

  const selectedRun = useMemo(() => {
    return state.runs.find((run) => run.id === selectedRunId) ?? state.runs[0] ?? null;
  }, [state.runs, selectedRunId]);

  useEffect(() => {
    if (selectedRunId && state.runs.some((run) => run.id === selectedRunId)) return;
    setSelectedRunId(selectedRun?.id ?? null);
  }, [selectedRun, selectedRunId, state.runs]);

  useEffect(() => {
    if (!selectedRun) {
      setSelectedEventId(null);
      return;
    }
    const exists = selectedRun.events.some((item) => item.id === selectedEventId);
    if (!exists) setSelectedEventId(selectedRun.events[0]?.id ?? null);
  }, [selectedRun, selectedEventId]);

  const selectedEventHidden = useMemo(() => {
    if (!selectedRun || !selectedEventId) return false;
    return !filterEvents(selectedRun.events, query, family).some(
      (event) => event.id === selectedEventId
    );
  }, [family, query, selectedEventId, selectedRun]);

  async function copyCode(
    generator: (run: CapturedRun) => string,
    label: string
  ): Promise<void> {
    if (!selectedRun) return;
    try {
      await navigator.clipboard.writeText(generator(selectedRun));
      notify(`${label} copied to clipboard.`);
    } catch {
      notify("Clipboard unavailable; copy failed.");
    }
  }

  function exportState(): void {
    const exportable: InspectorState = includeRawFrames
      ? state
      : {
          ...state,
          runs: state.runs.map((run) => ({
            ...run,
            events: run.events.map((event) => ({ ...event, rawFrame: "[redacted]" }))
          }))
        };
    const blob = new Blob([JSON.stringify(exportable, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `ag-ui-inspector-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const statusText = !connected ? "Reconnecting" : state.attached ? "Capturing" : "Not attached";

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <h1>AG-UI Inspector</h1>
          <span>Protocol stream debugger</span>
        </div>
        <div className="header-actions">
          <span
            className={`capture-status ${connected && state.attached ? "on" : "off"}`}
            role="status"
            aria-live="polite"
          >
            {statusText}
          </span>
          <button
            disabled={!connected || state.tabId === null}
            onClick={() => state.tabId && send({ type: "attach", tabId: state.tabId })}
          >
            Attach
          </button>
          <button
            disabled={!connected || state.tabId === null}
            onClick={() => state.tabId && send({ type: "detach", tabId: state.tabId })}
          >
            Detach
          </button>
          <button
            disabled={!connected || state.tabId === null}
            onClick={() => state.tabId && send({ type: "clear", tabId: state.tabId })}
          >
            Clear
          </button>
          <label className="raw-toggle">
            <input
              type="checkbox"
              checked={includeRawFrames}
              onChange={(event) => setIncludeRawFrames(event.target.checked)}
            />
            Include raw frames
          </label>
          <button
            disabled={!selectedRun}
            onClick={() => void copyCode(generatePlaywrightMock, "Playwright mock")}
          >
            Copy as Playwright Mock
          </button>
          <button
            disabled={!selectedRun}
            onClick={() => void copyCode(generateMswHandler, "MSW handler")}
          >
            Copy as MSW Handler
          </button>
          <button onClick={exportState}>Export</button>
        </div>
      </header>

      {(notice || state.captureError) && (
        <div className="notice" role="status" aria-live="polite">
          {state.captureError || notice}
          <button onClick={dismissNotice}>Dismiss</button>
        </div>
      )}

      <div className="workspace">
        <RunList
          runs={state.runs}
          selectedId={selectedRun?.id ?? null}
          onSelect={setSelectedRunId}
        />
        <main className="detail-pane">
          {!selectedRun ? (
            <div className="empty large">Select a captured run to inspect its stream.</div>
          ) : (
            <RunDetails
              run={selectedRun}
              view={view}
              onViewChange={setView}
              query={query}
              family={family}
              onQueryChange={setQuery}
              onFamilyChange={setFamily}
              selectedEventId={selectedEventId}
              onSelectEvent={setSelectedEventId}
              selectedEventHidden={selectedEventHidden}
            />
          )}
        </main>
      </div>

      <footer className="footer">
        <span>{state.totalEvents} events captured</span>
        <span>{state.droppedEvents} dropped</span>
        <span>{state.runs.length} runs</span>
      </footer>
    </div>
  );
}

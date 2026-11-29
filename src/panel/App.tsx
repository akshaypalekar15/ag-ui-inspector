import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { generateMswHandler, generatePlaywrightMock } from "../lib/codegen";
import type { CapturedRun, InspectorState } from "../shared/types";
import RunDetails, { type DetailView } from "./components/RunDetails";
import RunList from "./components/RunList";
import { filterEvents } from "./components/EventTable";
import type { FamilyFilter } from "./filters";
import { useInspectorPort } from "./hooks/useInspectorPort";

const DEFAULT_RUNS_WIDTH = 310;
const MIN_RUNS_WIDTH = 220;
const MIN_DETAIL_WIDTH = 360;
const RESIZER_WIDTH = 6;
const RESIZE_STEP = 24;

function clampRunsWidth(width: number, workspaceWidth: number): number {
  const maxWidth = Math.max(
    MIN_RUNS_WIDTH,
    workspaceWidth - MIN_DETAIL_WIDTH - RESIZER_WIDTH
  );
  return Math.min(maxWidth, Math.max(MIN_RUNS_WIDTH, width));
}

export default function App() {
  const { state, connected, notice, notify, send, dismissNotice } = useInspectorPort();
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [view, setView] = useState<DetailView>("events");
  const [includeRawFrames, setIncludeRawFrames] = useState(false);
  const [runsWidth, setRunsWidth] = useState(DEFAULT_RUNS_WIDTH);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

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

  useEffect(() => {
    const element = workspaceRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width !== undefined) {
        setRunsWidth((current) => clampRunsWidth(current, width));
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function maxRunsWidth(): number {
    return Math.max(
      MIN_RUNS_WIDTH,
      (workspaceRef.current?.clientWidth ?? MIN_RUNS_WIDTH + MIN_DETAIL_WIDTH + RESIZER_WIDTH) -
        MIN_DETAIL_WIDTH -
        RESIZER_WIDTH
    );
  }

  function startResize(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: runsWidth
    };
  }

  function updateResize(event: PointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    setRunsWidth(
      clampRunsWidth(
        drag.startWidth + event.clientX - drag.startX,
        workspaceRef.current?.clientWidth ?? 0
      )
    );
  }

  function stopResize(event: PointerEvent<HTMLDivElement>): void {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLDivElement>): void {
    const step = event.shiftKey ? RESIZE_STEP * 4 : RESIZE_STEP;
    let next = runsWidth;

    if (event.key === "ArrowLeft") next = runsWidth - step;
    else if (event.key === "ArrowRight") next = runsWidth + step;
    else if (event.key === "Home") next = MIN_RUNS_WIDTH;
    else if (event.key === "End") next = maxRunsWidth();
    else return;

    event.preventDefault();
    setRunsWidth(clampRunsWidth(next, workspaceRef.current?.clientWidth ?? 0));
  }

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

      <div
        className="workspace"
        ref={workspaceRef}
        style={{ gridTemplateColumns: `${runsWidth}px ${RESIZER_WIDTH}px minmax(0, 1fr)` }}
      >
        <RunList
          runs={state.runs}
          selectedId={selectedRun?.id ?? null}
          onSelect={setSelectedRunId}
        />
        <div
          className="pane-resizer"
          role="separator"
          aria-label="Resize runs panel"
          aria-orientation="vertical"
          aria-valuemin={MIN_RUNS_WIDTH}
          aria-valuemax={maxRunsWidth()}
          aria-valuenow={runsWidth}
          tabIndex={0}
          onPointerDown={startResize}
          onPointerMove={updateResize}
          onPointerUp={stopResize}
          onPointerCancel={stopResize}
          onKeyDown={resizeWithKeyboard}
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

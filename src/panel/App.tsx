import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { generateMswHandler, generatePlaywrightMock } from "../lib/codegen";
import type { CapturedRun, InspectorState } from "../shared/types";
import EmptyState from "./components/EmptyState";
import RunDetails, { type DetailView } from "./components/RunDetails";
import RunList from "./components/RunList";
import { filterEvents } from "./components/EventTable";
import type { FamilyFilter } from "./filters";
import { useInspectorPort } from "./hooks/useInspectorPort";
import { SAMPLE_RUN } from "./sampleRun";

const DEFAULT_RUNS_WIDTH = 310;
const MIN_RUNS_WIDTH = 220;
const MIN_DETAIL_WIDTH = 360;
const RESIZER_WIDTH = 6;
const RESIZE_STEP = 24;
const COPY_CONFIRMATION_MS = 1500;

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
  const [sampleLoaded, setSampleLoaded] = useState(false);
  const [copiedAction, setCopiedAction] = useState<string | null>(null);
  const [runsWidth, setRunsWidth] = useState(DEFAULT_RUNS_WIDTH);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  const sampleActive = sampleLoaded && state.runs.length === 0;
  const runs = useMemo(
    () => (sampleActive ? [SAMPLE_RUN] : state.runs),
    [sampleActive, state.runs]
  );
  const totalEventsShown = sampleActive ? SAMPLE_RUN.events.length : state.totalEvents;
  const droppedEventsShown = sampleActive ? 0 : state.droppedEvents;

  const selectedRun = useMemo(() => {
    return runs.find((run) => run.id === selectedRunId) ?? runs[0] ?? null;
  }, [runs, selectedRunId]);

  useEffect(() => {
    if (selectedRunId && runs.some((run) => run.id === selectedRunId)) return;
    setSelectedRunId(selectedRun?.id ?? null);
  }, [runs, selectedRunId, selectedRun]);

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

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current);
    };
  }, []);

  function flashConfirmation(action: string): void {
    setCopiedAction(action);
    if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = self.setTimeout(() => {
      setCopiedAction(null);
      copyTimerRef.current = undefined;
    }, COPY_CONFIRMATION_MS);
  }

  function confirmationLabel(action: string, label: string): string {
    return copiedAction === action ? "Copied!" : label;
  }

  function buildExportable(): InspectorState {
    return {
      ...state,
      runs: runs.map((run) =>
        includeRawFrames
          ? run
          : {
              ...run,
              events: run.events.map((event) => ({ ...event, rawFrame: "[redacted]" }))
            }
      ),
      totalEvents: totalEventsShown,
      droppedEvents: droppedEventsShown
    };
  }

  async function copyCode(
    generator: (run: CapturedRun) => string,
    label: string,
    action: string
  ): Promise<void> {
    if (!selectedRun) return;
    try {
      await navigator.clipboard.writeText(generator(selectedRun));
      flashConfirmation(action);
      notify(`${label} copied to clipboard.`);
    } catch {
      notify("Clipboard unavailable; copy failed.");
    }
  }

  async function copyJson(): Promise<void> {
    try {
      await navigator.clipboard.writeText(JSON.stringify(buildExportable(), null, 2));
      flashConfirmation("copy-json");
      notify("Inspector JSON copied to clipboard.");
    } catch {
      notify("Clipboard unavailable; copy failed.");
    }
  }

  function exportState(): void {
    const blob = new Blob([JSON.stringify(buildExportable(), null, 2)], {
      type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `ag-ui-inspector-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
    flashConfirmation("export");
  }

  function loadSample(): void {
    setSampleLoaded(true);
    setSelectedRunId(SAMPLE_RUN.id);
    setSelectedEventId(SAMPLE_RUN.events[0]?.id ?? null);
    setView("events");
    notify("Sample run loaded into local panel state.");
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
            onClick={() => {
              setSampleLoaded(false);
              if (state.tabId !== null) send({ type: "clear", tabId: state.tabId });
            }}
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
            className={copiedAction === "playwright" ? "confirmed" : undefined}
            disabled={!selectedRun}
            onClick={() => void copyCode(generatePlaywrightMock, "Playwright mock", "playwright")}
          >
            {confirmationLabel("playwright", "Copy as Playwright Mock")}
          </button>
          <button
            className={copiedAction === "msw" ? "confirmed" : undefined}
            disabled={!selectedRun}
            onClick={() => void copyCode(generateMswHandler, "MSW handler", "msw")}
          >
            {confirmationLabel("msw", "Copy as MSW Handler")}
          </button>
          <button
            className={copiedAction === "copy-json" ? "confirmed" : undefined}
            disabled={!selectedRun}
            onClick={() => void copyJson()}
          >
            {confirmationLabel("copy-json", "Copy JSON")}
          </button>
          <button
            className={copiedAction === "export" ? "confirmed" : undefined}
            onClick={exportState}
          >
            {copiedAction === "export" ? "Exported!" : "Export"}
          </button>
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
        <RunList runs={runs} selectedId={selectedRun?.id ?? null} onSelect={setSelectedRunId} />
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
            <EmptyState
              canAttach={connected && state.tabId !== null}
              onAttach={() => {
                if (state.tabId !== null) send({ type: "attach", tabId: state.tabId });
              }}
              onLoadSample={loadSample}
            />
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
        <span>{totalEventsShown} events captured</span>
        <span>{droppedEventsShown} dropped</span>
        <span>{runs.length} runs</span>
      </footer>
    </div>
  );
}

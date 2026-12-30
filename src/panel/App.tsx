import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { generateMswHandler, generatePlaywrightMock } from "../lib/codegen";
import { MAX_TRACE_BYTES, parseTraceImport } from "../lib/traceImport";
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
const SAMPLE_NOTICE = "Sample run loaded into local panel state.";

function clampRunsWidth(width: number, workspaceWidth: number): number {
  const maxWidth = Math.max(
    MIN_RUNS_WIDTH,
    workspaceWidth - MIN_DETAIL_WIDTH - RESIZER_WIDTH
  );
  return Math.min(maxWidth, Math.max(MIN_RUNS_WIDTH, width));
}

function downloadChunks(jsonl: string): void {
  const url = URL.createObjectURL(new Blob([jsonl], { type: "application/x-ndjson" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `ag-ui-chunks-${Date.now()}.jsonl`;
  link.click();
  URL.revokeObjectURL(url);
}

export default function App({ tabId }: { tabId: number }) {
  const { state, connected, notice, notify, send, dismissNotice, recordChunks } = useInspectorPort(tabId, downloadChunks);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [view, setView] = useState<DetailView>("events");
  const [includeRawFrames, setIncludeRawFrames] = useState(false);
  const [sampleLoaded, setSampleLoaded] = useState(false);
  const [importedRuns, setImportedRuns] = useState<CapturedRun[]>([]);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [copiedAction, setCopiedAction] = useState<string | null>(null);
  const [runsWidth, setRunsWidth] = useState(DEFAULT_RUNS_WIDTH);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  const sampleActive = sampleLoaded && state.runs.length === 0 && importedRuns.length === 0;
  const runs = useMemo(
    () => (sampleActive ? [SAMPLE_RUN] : [...importedRuns, ...state.runs]),
    [sampleActive, state.runs, importedRuns]
  );
  const totalEventsShown = sampleActive ? SAMPLE_RUN.events.length : state.totalEvents + importedRuns.reduce((sum, run) => sum + run.events.length, 0);
  const droppedEventsShown = sampleActive ? 0 : state.droppedEvents + importedRuns.reduce((sum, run) => sum + run.droppedEvents, 0);

  async function importTrace(file: File): Promise<void> {
    setImporting(true);
    setImportMessage("");
    try {
      if (file.size > MAX_TRACE_BYTES) throw new Error("Trace files must be 10 MB or smaller.");
      const imported = parseTraceImport(await file.text(), crypto.randomUUID());
      setImportedRuns(imported);
      setSampleLoaded(false);
      setSelectedRunId(imported[0].id);
      setSelectedEventId(imported[0].events[0]?.id ?? null);
      setQuery("");
      setFamily("all");
      setView("events");
      setImportMessage(`Imported ${imported.length} run(s). Available until cleared or this panel closes. Raw frames were rebuilt from redacted events.`);
    } catch (error) {
      setImportMessage(`Import failed: ${error instanceof Error ? error.message : "Unable to read this file."}`);
    } finally {
      setImporting(false);
    }
  }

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
      diagnostics: [...importedRuns.flatMap(run => run.diagnostics), ...state.diagnostics],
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
    notify(SAMPLE_NOTICE);
  }

  const statusText = !connected ? "Reconnecting" : state.attached ? "Capturing" : "Not attached";
  const visibleNotice = state.captureError || (notice === SAMPLE_NOTICE && !sampleActive ? "" : notice);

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
            disabled={importing || ((!connected || state.tabId === null) && !importedRuns.length && !sampleLoaded)}
            onClick={() => {
              setSampleLoaded(false);
              setImportedRuns([]);
              setImportMessage("");
              if (connected && state.tabId !== null) send({ type: "clear", tabId: state.tabId });
            }}
          >
            Clear
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            aria-label="Import JSON trace file"
            hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void importTrace(file);
            }}
          />
          <button disabled={importing} onClick={() => fileInputRef.current?.click()}>
            {importing ? "Importing…" : "Import trace"}
          </button>
          <label className="raw-toggle">
            <input
              type="checkbox"
              checked={includeRawFrames}
              onChange={(event) => setIncludeRawFrames(event.target.checked)}
            />
            Include raw frames
          </label>
          <label className="raw-toggle">
            <input type="checkbox" checked={recordChunks} disabled={!connected}
              onChange={event => send({ type: "record-chunks", tabId, enabled: event.target.checked })} />
            Record unredacted chunks
          </label>
          {recordChunks && (
            <>
              <button disabled={!connected || !selectedRun || sampleActive || selectedRun.imported}
                onClick={() => selectedRun && send({ type: "export-chunks", tabId, runId: selectedRun.id })}>
                Export raw JSONL
              </button>
              <a href="ag-ui-replay.mjs" download>Download replay helper</a>
            </>
          )}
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

      {importMessage && (
        <div className="notice" role="status" aria-live="polite">
          {importMessage}
          <button onClick={() => setImportMessage("")}>Dismiss</button>
        </div>
      )}

      {visibleNotice && (
        <div className="notice" role="status" aria-live="polite">
          {visibleNotice}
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

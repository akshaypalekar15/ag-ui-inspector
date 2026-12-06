import { useEffect, useMemo, useRef, useState } from "react";
import type { CapturedRun } from "../../shared/types";
import { buildStateTimeline, pathIsTouched, type StateFrame } from "../../lib/stateTimeline";
import JsonBlock from "./JsonBlock";

type RightMode = "tree" | "raw";

function formatValue(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return JSON.stringify(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function opBadgeClass(op: string): string {
  switch (op) {
    case "add": return "op-add";
    case "remove": return "op-remove";
    case "replace": return "op-replace";
    case "move": return "op-move";
    case "copy": return "op-copy";
    case "test": return "op-test";
    default: return "";
  }
}

function isExpandable(value: unknown): value is Record<string, unknown> | unknown[] {
  return value !== null && typeof value === "object";
}

function JsonTree({
  value,
  path,
  touched,
  depth
}: {
  value: unknown;
  path: string;
  touched: string[];
  depth: number;
}) {
  const [open, setOpen] = useState(depth < 2);
  const hit = pathIsTouched(path, touched);

  if (!isExpandable(value)) {
    return <span className={hit ? "json-hit" : undefined}>{formatValue(value)}</span>;
  }

  const entries = Array.isArray(value)
    ? value.map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const openBracket = Array.isArray(value) ? "[" : "{";
  const closeBracket = Array.isArray(value) ? "]" : "}";
  const label = Array.isArray(value) ? `Array(${value.length})` : `Object(${entries.length})`;

  return (
    <span className={`json-tree-node ${hit ? "json-hit" : ""}`}>
      <button
        type="button"
        className="json-tree-toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="json-tree-caret">{open ? "▾" : "▸"}</span>
        <span className="json-tree-bracket">{openBracket}</span>
        {!open && <span className="json-tree-preview"> {label} {closeBracket}</span>}
      </button>
      {open && (
        <>
          <div className="json-tree-children">
            {entries.map(([key, child], idx) => {
              const childPath = path === "" ? `/${escapePointerToken(key)}` : `${path}/${escapePointerToken(key)}`;
              const childHit = pathIsTouched(childPath, touched);
              return (
                <div key={childPath} className={`json-tree-line ${childHit ? "touched" : ""}`}>
                  <span className={`json-tree-key ${childHit ? "json-hit" : ""}`}>
                    {Array.isArray(value) ? key : JSON.stringify(key)}
                  </span>
                  <span className="json-tree-colon">: </span>
                  <JsonTree value={child} path={childPath} touched={touched} depth={depth + 1} />
                  {idx < entries.length - 1 ? <span className="json-tree-comma">,</span> : null}
                </div>
              );
            })}
          </div>
          <div className="json-tree-bracket">{closeBracket}</div>
        </>
      )}
    </span>
  );
}

function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

export default function StateView({
  run,
  selectedEventId,
  onJumpToEvent
}: {
  run: CapturedRun;
  selectedEventId: string | null;
  onJumpToEvent: (eventId: string) => void;
}) {
  const timeline = useMemo(() => buildStateTimeline(run.events), [run.events]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [followLatest, setFollowLatest] = useState(true);
  const [mode, setMode] = useState<RightMode>("tree");
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // When switching runs, reset to latest and re-enable follow.
  useEffect(() => {
    setFollowLatest(true);
    setActiveIndex(timeline.length > 0 ? timeline.length - 1 : 0);
  }, [run.id]);

  useEffect(() => {
    if (timeline.length === 0) {
      setActiveIndex(0);
      return;
    }
    if (followLatest) {
      setActiveIndex(timeline.length - 1);
    } else {
      setActiveIndex((i) => Math.min(i, timeline.length - 1));
    }
  }, [timeline.length, followLatest]);

  const frame: StateFrame | undefined = timeline[activeIndex];
  const hasFrames = timeline.length > 0;

  function goTo(index: number): void {
    if (timeline.length === 0) return;
    const clamped = Math.max(0, Math.min(index, timeline.length - 1));
    setFollowLatest(false);
    setActiveIndex(clamped);
  }

  async function copyJson(): Promise<void> {
    if (!frame) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(frame.state ?? null, null, 2));
      setCopied(true);
      if (copyTimerRef.current !== undefined) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = undefined;
      }, 1200);
    } catch {
      // ignore
    }
  }

  if (!hasFrames) {
    return (
      <div className="state-view">
        <div className="empty">No STATE_SNAPSHOT or STATE_DELTA events captured for this run.</div>
      </div>
    );
  }

  return (
    <div className="state-view state-view-timeline">
      <div className="state-scrubber">
        <div className="state-scrubber-left">
          <button type="button" onClick={() => goTo(activeIndex - 1)} disabled={activeIndex <= 0} aria-label="Previous frame">
            Prev
          </button>
          <button
            type="button"
            onClick={() => goTo(activeIndex + 1)}
            disabled={activeIndex >= timeline.length - 1}
            aria-label="Next frame"
          >
            Next
          </button>
          <span className="state-frame-label">
            Frame {activeIndex + 1} of {timeline.length}
          </span>
          <input
            className="state-slider"
            type="range"
            min={0}
            max={Math.max(0, timeline.length - 1)}
            value={activeIndex}
            onChange={(e) => goTo(Number(e.target.value))}
            aria-label="State frame"
          />
        </div>
        <div className="state-scrubber-right">
          <label className="raw-toggle">
            <input
              type="checkbox"
              checked={followLatest}
              onChange={(e) => {
                setFollowLatest(e.target.checked);
                if (e.target.checked && timeline.length > 0) setActiveIndex(timeline.length - 1);
              }}
            />
            Follow Latest
          </label>
          <button type="button" onClick={() => frame && onJumpToEvent(frame.eventId)} disabled={!frame}>
            Jump to Event
          </button>
        </div>
      </div>

      <div className="state-frame-meta">
        <span className={`event-family family-state`}>{frame?.eventType}</span>
        <span className="state-frame-seq">event #{frame?.seq}</span>
        {frame?.timestamp && <span className="state-frame-time">{frame.timestamp}</span>}
        {frame?.ops.length ? <span className="state-frame-ops">{frame.ops.length} op{frame.ops.length === 1 ? "" : "s"}</span> : null}
      </div>

      {frame?.warning && <div className="state-warning" role="status">{frame.warning}</div>}
      {frame?.error && <div className="state-error" role="alert">{frame.error}</div>}

      <div className="state-split">
        <section className="state-pane state-pane-ops">
          <div className="pane-heading">
            <span>Patch Operations</span>
            <span className="count">{frame?.ops.length ?? 0}</span>
          </div>
          <div className="state-ops-list">
            {frame?.eventType === "STATE_SNAPSHOT" ? (
              <div className="empty">Snapshot baseline (no patch operations).</div>
            ) : frame?.ops.length ? (
              frame.ops.map((op, i) => (
                <div key={`${frame.eventId}-${i}`} className="state-op-card">
                  <div className="state-op-head">
                    <span className={`op-badge ${opBadgeClass(op.op)}`}>{op.op.toUpperCase()}</span>
                    <code className="state-op-path">{op.path || "/"}</code>
                    {op.from !== undefined && <span className="state-op-from">from <code>{op.from || "/"}</code></span>}
                  </div>
                  <div className="state-op-values">
                    {(op.op === "remove" || op.op === "replace" || op.op === "move" || op.op === "copy" || op.op === "test") && (
                      <div className="state-op-value">
                        <span className="state-op-label">Previous</span>
                        <pre className="state-op-json">{formatValue(op.previousValue)}</pre>
                      </div>
                    )}
                    {(op.op === "add" || op.op === "replace" || op.op === "move" || op.op === "copy" || op.op === "test") && (
                      <div className="state-op-value">
                        <span className="state-op-label">{op.op === "test" ? "Expected" : "New"}</span>
                        <pre className="state-op-json">{formatValue(op.op === "test" ? op.value : op.nextValue)}</pre>
                      </div>
                    )}
                    {op.op === "add" && op.previousValue !== undefined && (
                      <div className="state-op-note">Overwrote existing value at path.</div>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <div className="empty">{frame?.error ? "Patch failed; no operations applied." : "No operations."}</div>
            )}
          </div>
        </section>

        <section className="state-pane state-pane-state">
          <div className="pane-heading">
            <span>Reconstructed State</span>
            <div className="state-pane-actions">
              <div className="view-toggle" role="group" aria-label="State view mode">
                <button type="button" className={mode === "tree" ? "active" : ""} onClick={() => setMode("tree")}>Tree</button>
                <button type="button" className={mode === "raw" ? "active" : ""} onClick={() => setMode("raw")}>Raw JSON</button>
              </div>
              <button type="button" onClick={() => void copyJson()}>{copied ? "Copied!" : "Copy JSON"}</button>
            </div>
          </div>
          <div className="state-state-body">
            {frame?.state === undefined ? (
              <div className="empty">No state.</div>
            ) : mode === "raw" ? (
              <JsonBlock value={frame.state} />
            ) : (
              <div className="json-tree">
                <JsonTree value={frame.state} path="" touched={frame.touchedPaths} depth={0} />
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

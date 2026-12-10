import { memo } from "react";
import type { CapturedRun } from "../../shared/types";
import { duration, formatTime } from "../format";

const RunCard = memo(function RunCard({
  run,
  selected,
  onSelect
}: {
  run: CapturedRun;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={`run-card ${selected ? "selected" : ""}`}
      onClick={() => onSelect(run.id)}
    >
      <div className="run-card-top">
        {run.imported && <span className="run-status">Imported</span>}
        <span className={`run-status status-${run.statusLabel}`}>{run.statusLabel}</span>
        <span className="run-time">{duration(run)}</span>
      </div>
      <div className="run-id">{run.runId ?? "implicit run"}</div>
      <div className="run-url" title={run.url}>
        {run.url.replace(/^https?:\/\//, "")}
      </div>
      <div className="run-meta">
        <span>{formatTime(run.startedAt)}</span>
        <span>{run.events.length} events</span>
        <span>{run.transport}</span>
      </div>
    </button>
  );
});

export default function RunList({
  runs,
  selectedId,
  onSelect
}: {
  runs: CapturedRun[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <aside className="runs-pane" aria-label="Captured runs">
      <div className="pane-heading">
        <span>Runs</span>
        <span className="count">{runs.length}</span>
      </div>
      <div className="runs-list">
        {runs.length === 0 ? (
          <div className="empty">
            <strong>No runs captured yet</strong>
            <span>Reload the inspected page and trigger an agent request.</span>
          </div>
        ) : (
          runs.map((run) => (
            <RunCard
              key={run.id}
              run={run}
              selected={run.id === selectedId}
              onSelect={onSelect}
            />
          ))
        )}
      </div>
    </aside>
  );
}

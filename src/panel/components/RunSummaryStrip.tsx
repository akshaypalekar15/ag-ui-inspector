import type { CapturedRun } from "../../shared/types";
import { duration } from "../format";

export default function RunSummaryStrip({ run }: { run: CapturedRun }) {
  return (
    <div className="run-summary-strip" aria-label="Selected run summary">
      <span
        className={`run-status status-${run.statusLabel} ${
          run.statusLabel === "running" && !run.imported ? "pulsing" : ""
        }`}
      >
        {run.statusLabel}
      </span>
      <span className="summary-metric">
        <span>Duration</span>
        <strong>{duration(run)}</strong>
      </span>
      <span className="summary-metric">
        <span>Events</span>
        <strong>{run.events.length}</strong>
      </span>
      <span className="summary-metric">
        <span>Diagnostics</span>
        <strong>{run.diagnostics.length}</strong>
      </span>
      <span className="run-url summary-url" title={run.url}>
        {run.url.replace(/^https?:\/\//, "")}
      </span>
    </div>
  );
}

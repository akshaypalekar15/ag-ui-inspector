import type { CapturedRun } from "../../shared/types";
import JsonBlock from "./JsonBlock";

export default function RunInputView({ run }: { run: CapturedRun }) {
  return (
    <>
      <h3>RunAgentInput</h3>
      <JsonBlock value={run.input ?? "No run input was captured."} />
      <div className="request-grid">
        <div>
          <span>URL</span>
          <strong>{run.url}</strong>
        </div>
        <div>
          <span>Method</span>
          <strong>{run.method}</strong>
        </div>
        <div>
          <span>Status</span>
          <strong>{run.status ?? "pending"}</strong>
        </div>
        <div>
          <span>Content type</span>
          <strong>{run.contentType ?? "unknown"}</strong>
        </div>
        <div>
          <span>Transport</span>
          <strong>{run.transport}</strong>
        </div>
        <div>
          <span>Thread</span>
          <strong>{run.threadId ?? "unknown"}</strong>
        </div>
      </div>
    </>
  );
}

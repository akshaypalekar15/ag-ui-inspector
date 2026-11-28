import type { Diagnostic } from "../../shared/types";
import { formatTime } from "../format";

export default function DiagnosticsView({ diagnostics }: { diagnostics: Diagnostic[] }) {
  if (diagnostics.length === 0) return <div className="empty">No diagnostics for this run.</div>;

  return (
    <>
      {diagnostics.map((item) => (
        <div key={item.id} className={`diagnostic diagnostic-${item.level}`}>
          <div>
            <span className="diagnostic-level">{item.level}</span>
            <span>{formatTime(item.timestamp)}</span>
          </div>
          <p>{item.message}</p>
        </div>
      ))}
    </>
  );
}

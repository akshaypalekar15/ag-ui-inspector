export default function EmptyState({
  canAttach,
  onAttach,
  onLoadSample
}: {
  canAttach: boolean;
  onAttach: () => void;
  onLoadSample: () => void;
}) {
  return (
    <div className="empty large" role="status">
      <div className="empty-state-card">
        <div className="empty-state-mark" aria-hidden="true">
          AG-UI
        </div>
        <div className="empty-state-copy">
          <h2>No runs captured yet</h2>
          <p>
            Attach to the inspected tab and trigger an agent request, or load a sample run to explore
            the timeline, state time-travel, and mock codegen immediately.
          </p>
        </div>
        <div className="empty-state-actions">
          <button type="button" className="primary-action" disabled={!canAttach} onClick={onAttach}>
            Attach
          </button>
          <button type="button" onClick={onLoadSample}>
            Load Sample Run
          </button>
        </div>
      </div>
    </div>
  );
}

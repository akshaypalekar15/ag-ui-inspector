import type { KeyboardEvent } from "react";
import type { CapturedRun } from "../../shared/types";
import type { FamilyFilter } from "../filters";
import DiagnosticsView from "./DiagnosticsView";
import EventDetail from "./EventDetail";
import EventTable from "./EventTable";
import RunInputView from "./RunInputView";
import StateInspector from "./StateInspector";

export type DetailView = "events" | "diagnostics" | "input" | "state";

const TAB_ORDER: DetailView[] = ["events", "diagnostics", "input", "state"];

const TAB_LABELS: Record<DetailView, string> = {
  events: "Events",
  diagnostics: "Diagnostics",
  input: "Input",
  state: "State"
};

export default function RunDetails({
  run,
  view,
  onViewChange,
  query,
  family,
  onQueryChange,
  onFamilyChange,
  selectedEventId,
  onSelectEvent,
  selectedEventHidden
}: {
  run: CapturedRun;
  view: DetailView;
  onViewChange: (view: DetailView) => void;
  query: string;
  family: FamilyFilter;
  onQueryChange: (value: string) => void;
  onFamilyChange: (value: FamilyFilter) => void;
  selectedEventId: string | null;
  onSelectEvent: (id: string) => void;
  selectedEventHidden: boolean;
}) {
  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const index = TAB_ORDER.indexOf(view);
    let next = index;

    if (event.key === "ArrowRight") next = (index + 1) % TAB_ORDER.length;
    else if (event.key === "ArrowLeft") next = (index + TAB_ORDER.length - 1) % TAB_ORDER.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TAB_ORDER.length - 1;
    else return;

    event.preventDefault();
    onViewChange(TAB_ORDER[next]);
    document.getElementById(`tab-${TAB_ORDER[next]}`)?.focus();
  }

  const selectedEvent = run.events.find((event) => event.id === selectedEventId) ?? null;

  return (
    <>
      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Run details" onKeyDown={handleTabKeyDown}>
          {TAB_ORDER.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              id={`tab-${item}`}
              aria-controls={`panel-${item}`}
              aria-selected={view === item}
              tabIndex={view === item ? 0 : -1}
              className={view === item ? "active" : ""}
              onClick={() => onViewChange(item)}
            >
              {TAB_LABELS[item]}
            </button>
          ))}
        </div>
      </div>

      <div
        className="events-layout"
        role="tabpanel"
        id="panel-events"
        aria-labelledby="tab-events"
        hidden={view !== "events"}
      >
        <EventTable
          runId={run.id}
          events={run.events}
          protocolVersion={run.protocolVersion}
          query={query}
          family={family}
          onQueryChange={onQueryChange}
          onFamilyChange={onFamilyChange}
          selectedId={selectedEventId}
          onSelect={onSelectEvent}
        />
        <div className="event-detail">
          <EventDetail event={selectedEvent} hidden={selectedEventHidden} />
        </div>
      </div>

      <div
        className="diagnostics-view"
        role="tabpanel"
        id="panel-diagnostics"
        aria-labelledby="tab-diagnostics"
        hidden={view !== "diagnostics"}
      >
        <DiagnosticsView diagnostics={run.diagnostics} />
      </div>

      <div
        className="input-view"
        role="tabpanel"
        id="panel-input"
        aria-labelledby="tab-input"
        hidden={view !== "input"}
      >
        <RunInputView run={run} />
      </div>

      <div
        className="state-panel"
        role="tabpanel"
        id="panel-state"
        aria-labelledby="tab-state"
        hidden={view !== "state"}
      >
        <StateInspector run={run} selectedEventId={selectedEventId} />
      </div>
    </>
  );
}

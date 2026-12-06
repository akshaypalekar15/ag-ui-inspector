import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { CapturedRun } from "../../shared/types";
import type { FamilyFilter } from "../filters";
import DiagnosticsView from "./DiagnosticsView";
import EventDetail from "./EventDetail";
import EventTable from "./EventTable";
import MessagesView from "./MessagesView";
import RunInputView from "./RunInputView";
import RunSummaryStrip from "./RunSummaryStrip";
import StateView from "./StateView";

export type DetailView = "events" | "messages" | "diagnostics" | "input" | "state";

const TAB_ORDER: DetailView[] = ["events", "messages", "diagnostics", "input", "state"];

const TAB_LABELS: Record<DetailView, string> = {
  events: "Events",
  messages: "Messages",
  diagnostics: "Diagnostics",
  input: "Input",
  state: "State"
};

const DEFAULT_EVENTS_RATIO = 0.42;
const MIN_EVENTS_WIDTH = 300;
const MIN_EVENT_DETAIL_WIDTH = 320;
const RESIZER_WIDTH = 6;
const RESIZE_STEP = 24;

function clampEventsWidth(width: number, layoutWidth: number): number {
  const maxWidth = Math.max(
    MIN_EVENTS_WIDTH,
    layoutWidth - MIN_EVENT_DETAIL_WIDTH - RESIZER_WIDTH
  );
  return Math.min(maxWidth, Math.max(MIN_EVENTS_WIDTH, width));
}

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
  const [eventsWidth, setEventsWidth] = useState<number | null>(null);
  const eventsLayoutRef = useRef<HTMLDivElement | null>(null);
  const eventsDragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(
    null
  );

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

  useEffect(() => {
    const element = eventsLayoutRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width === undefined || width === 0) return;
      setEventsWidth((current) => (current === null ? null : clampEventsWidth(current, width)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function maxEventsWidth(): number {
    return Math.max(
      MIN_EVENTS_WIDTH,
      (eventsLayoutRef.current?.clientWidth ?? 0) - MIN_EVENT_DETAIL_WIDTH - RESIZER_WIDTH
    );
  }

  function currentEventsWidth(): number {
    const layoutWidth = eventsLayoutRef.current?.clientWidth ?? 0;
    return eventsWidth ?? Math.round(layoutWidth * DEFAULT_EVENTS_RATIO);
  }

  function startEventsResize(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    eventsDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: clampEventsWidth(
        currentEventsWidth(),
        eventsLayoutRef.current?.clientWidth ?? 0
      )
    };
  }

  function updateEventsResize(event: PointerEvent<HTMLDivElement>): void {
    const drag = eventsDragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    setEventsWidth(
      clampEventsWidth(
        drag.startWidth + event.clientX - drag.startX,
        eventsLayoutRef.current?.clientWidth ?? 0
      )
    );
  }

  function stopEventsResize(event: PointerEvent<HTMLDivElement>): void {
    if (eventsDragRef.current?.pointerId !== event.pointerId) return;
    eventsDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function resizeEventsWithKeyboard(event: KeyboardEvent<HTMLDivElement>): void {
    const step = event.shiftKey ? RESIZE_STEP * 4 : RESIZE_STEP;
    let next = currentEventsWidth();

    if (event.key === "ArrowLeft") next = currentEventsWidth() - step;
    else if (event.key === "ArrowRight") next = currentEventsWidth() + step;
    else if (event.key === "Home") next = MIN_EVENTS_WIDTH;
    else if (event.key === "End") next = maxEventsWidth();
    else return;

    event.preventDefault();
    setEventsWidth(clampEventsWidth(next, eventsLayoutRef.current?.clientWidth ?? 0));
  }

  const selectedEvent = run.events.find((event) => event.id === selectedEventId) ?? null;

  function jumpToEvent(eventId: string): void {
    onQueryChange("");
    onFamilyChange("all");
    onSelectEvent(eventId);
    onViewChange("events");
  }

  return (
    <>
      <RunSummaryStrip run={run} />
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
        ref={eventsLayoutRef}
        role="tabpanel"
        id="panel-events"
        aria-labelledby="tab-events"
        hidden={view !== "events"}
        style={{
          gridTemplateColumns:
            eventsWidth === null
              ? `minmax(${MIN_EVENTS_WIDTH}px, ${DEFAULT_EVENTS_RATIO * 100}%) ${RESIZER_WIDTH}px minmax(0, 1fr)`
              : `${eventsWidth}px ${RESIZER_WIDTH}px minmax(0, 1fr)`
        }}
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
        <div
          className="pane-resizer"
          role="separator"
          aria-label="Resize event table"
          aria-orientation="vertical"
          aria-valuemin={MIN_EVENTS_WIDTH}
          aria-valuemax={maxEventsWidth()}
          aria-valuenow={Math.round(currentEventsWidth())}
          tabIndex={0}
          onPointerDown={startEventsResize}
          onPointerMove={updateEventsResize}
          onPointerUp={stopEventsResize}
          onPointerCancel={stopEventsResize}
          onKeyDown={resizeEventsWithKeyboard}
        />
        <div className="event-detail">
          <EventDetail event={selectedEvent} hidden={selectedEventHidden} />
        </div>
      </div>

      <div
        className="messages-view"
        role="tabpanel"
        id="panel-messages"
        aria-labelledby="tab-messages"
        hidden={view !== "messages"}
      >
        <MessagesView key={run.id} run={run} onJumpToEvent={jumpToEvent} />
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
        <StateView run={run} selectedEventId={selectedEventId} onJumpToEvent={jumpToEvent} />
      </div>
    </>
  );
}

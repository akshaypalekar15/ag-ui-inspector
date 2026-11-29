import { memo, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { eventSummary } from "../lib/agui";
import type { CapturedEvent } from "../shared/types";
import { badgeFamily } from "./filters";

const ROW_HEIGHT = 29;
const OVERSCAN = 6;

export type EventListRow =
  | { kind: "event"; id: string; event: CapturedEvent }
  | {
      kind: "group";
      id: string;
      event: CapturedEvent;
      count: number;
      expanded: boolean;
      onToggle: () => void;
    };

const EventRow = memo(function EventRow({
  event,
  selected,
  onSelect
}: {
  event: CapturedEvent;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      className={`event-row ${selected ? "selected" : ""}`}
      style={{ height: ROW_HEIGHT }}
      onClick={() => onSelect(event.id)}
    >
      <span className="event-seq">{event.seq}</span>
      <span className={`event-family family-${badgeFamily(event.event)}`}>
        {badgeFamily(event.event)}
      </span>
      <span className="event-type" title={event.event.type}>
        {event.event.type}
      </span>
      <span className="event-summary" title={eventSummary(event.event)}>
        {eventSummary(event.event)}
      </span>
    </button>
  );
});

const GroupRow = memo(function GroupRow({
  row,
  onSelect
}: {
  row: Extract<EventListRow, { kind: "group" }>;
  onSelect: (id: string) => void;
}) {
  const messageId = row.event.event.messageId;
  return (
    <button
      type="button"
      role="option"
      aria-selected={false}
      aria-expanded={row.expanded}
      className="event-row group-row"
      style={{ height: ROW_HEIGHT }}
      onClick={row.onToggle}
      onDoubleClick={() => onSelect(row.event.id)}
    >
      <span className="event-caret" aria-hidden="true">
        {row.expanded ? "−" : "+"}
      </span>
      <span className={`event-family family-${badgeFamily(row.event.event)}`}>
        {badgeFamily(row.event.event)}
      </span>
      <span className="event-type" title={`${row.event.event.type} ×${row.count}`}>
        {row.event.event.type} ×{row.count}
      </span>
      <span
        className="event-summary"
        title={typeof messageId === "string" ? messageId : "group"}
      >
        {typeof messageId === "string" ? messageId : "group"}
      </span>
    </button>
  );
});

export default function EventList({
  rows,
  selectedId,
  onSelect
}: {
  rows: EventListRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const scrollBehaviorRef = useRef<ScrollBehavior>("auto");
  const [viewportHeight, setViewportHeight] = useState(480);
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    const element = scrollerRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height;
      if (height !== undefined) setViewportHeight(height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = scrollerRef.current;
    const index = rows.findIndex(
      (row) => row.kind === "event" && row.id === selectedId
    );
    if (!element || index < 0) return;

    const top = index * ROW_HEIGHT;
    if (top < element.scrollTop) {
      element.scrollTo({ top, behavior: scrollBehaviorRef.current });
    } else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) {
      element.scrollTo({
        top: top + ROW_HEIGHT - element.clientHeight,
        behavior: scrollBehaviorRef.current
      });
    }
  }, [rows, selectedId]);

  useEffect(() => {
    scrollBehaviorRef.current = "smooth";
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;

    const eventIds = rows
      .filter((row) => row.kind === "event")
      .map((row) => row.id);
    if (eventIds.length === 0) return;

    event.preventDefault();
    const current = eventIds.indexOf(selectedId ?? "");
    const next =
      event.key === "ArrowDown"
        ? Math.min(eventIds.length - 1, current + 1)
        : Math.max(0, current <= 0 ? 0 : current - 1);
    onSelect(eventIds[next]);
  }

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
  const visible = rows.slice(start, end);

  return (
    <div
      className="event-scroller"
      ref={scrollerRef}
      role="listbox"
      aria-label="Captured events"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div aria-hidden="true" style={{ height: start * ROW_HEIGHT }} />
      {visible.map((row) =>
        row.kind === "event" ? (
          <EventRow
            key={row.id}
            event={row.event}
            selected={row.id === selectedId}
            onSelect={onSelect}
          />
        ) : (
          <GroupRow key={row.id} row={row} onSelect={onSelect} />
        )
      )}
      <div aria-hidden="true" style={{ height: (rows.length - end) * ROW_HEIGHT }} />
    </div>
  );
}

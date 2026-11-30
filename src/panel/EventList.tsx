import { memo, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { eventSummary } from "../lib/agui";
import type { VisibleTreeRow } from "../lib/eventTree";
import type { CapturedEvent } from "../shared/types";
import { badgeFamily } from "./filters";
import { formatDurationMs } from "./format";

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
    }
  | (VisibleTreeRow & { kind: "tree"; onToggle: () => void; chunkCount?: number });

type NavigableRow = Extract<EventListRow, { kind: "event" | "tree" }>;

function isNavigable(row: EventListRow): row is NavigableRow {
  return row.kind === "event" || row.kind === "tree";
}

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
        <span className="event-type-label">{event.event.type}</span>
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
        <span className="event-type-label">{row.event.event.type}</span>
        <span className="chunk-count">×{row.count}</span>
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

const TreeRow = memo(function TreeRow({
  row,
  selected,
  onSelect
}: {
  row: Extract<EventListRow, { kind: "tree" }>;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-expanded={row.hasChildren ? !row.collapsed : undefined}
      className={`event-row tree-row ${selected ? "selected" : ""}`}
      style={{ height: ROW_HEIGHT }}
      onClick={() => onSelect(row.id)}
    >
      <span className="tree-cell">
        <span
          className="tree-indent"
          style={{ width: row.depth * 16 }}
          aria-hidden="true"
        />
        {row.hasChildren ? (
          <span
            className="tree-chevron"
            aria-hidden="true"
            onClick={(event) => {
              event.stopPropagation();
              row.onToggle();
            }}
          >
            {row.collapsed ? "▸" : "▾"}
          </span>
        ) : (
          <span className="tree-chevron placeholder" aria-hidden="true" />
        )}
        <span className="event-seq">{row.event.seq}</span>
        {row.collapsed && (
          <span className="tree-count" title={`${row.descendantCount} hidden descendants`}>
            +{row.descendantCount}
          </span>
        )}
      </span>
      <span className={`event-family family-${badgeFamily(row.event.event)}`}>
        {badgeFamily(row.event.event)}
      </span>
      <span className="event-type" title={row.event.event.type}>
        <span className="event-type-label">{row.event.event.type}</span>
        {row.chunkCount !== undefined && row.chunkCount > 1 && (
          <span className="chunk-count" title={`${row.chunkCount} collapsed chunks`}>
            ×{row.chunkCount}
          </span>
        )}
        {row.durationMs !== null && (
          <span className="tree-duration">{formatDurationMs(row.durationMs)}</span>
        )}
      </span>
      <span
        className="event-summary"
        title={eventSummary(row.event.event)}
      >
        {eventSummary(row.event.event)}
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
    const index = rows.findIndex((row) => isNavigable(row) && row.id === selectedId);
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
    const navigable = rows.filter(isNavigable);
    if (navigable.length === 0) return;

    const currentId = selectedId ?? "";
    const currentIndex = navigable.findIndex((row) => row.id === currentId);

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        event.key === "ArrowDown"
          ? Math.min(navigable.length - 1, currentIndex + 1)
          : Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1);
      onSelect(navigable[next].id);
      return;
    }

    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;

    const current = navigable.find((row) => row.id === currentId);
    if (current === undefined || current.kind !== "tree") return;

    if (event.key === "ArrowRight" && current.hasChildren && current.collapsed) {
      event.preventDefault();
      current.onToggle();
      return;
    }

    if (event.key !== "ArrowLeft") return;

    if (current.hasChildren && !current.collapsed) {
      event.preventDefault();
      current.onToggle();
      return;
    }

    if (current.parentId !== null) {
      event.preventDefault();
      onSelect(current.parentId);
    }
  }

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
  const visible = rows.slice(start, end);
  const treeMode = rows.some((row) => row.kind === "tree");

  return (
    <div
      className={`event-scroller ${treeMode ? "tree-mode" : ""}`}
      ref={scrollerRef}
      role="listbox"
      aria-label="Captured events"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div aria-hidden="true" style={{ height: start * ROW_HEIGHT }} />
      {visible.map((row) => {
        if (row.kind === "tree") {
          return (
            <TreeRow
              key={row.id}
              row={row}
              selected={row.id === selectedId}
              onSelect={onSelect}
            />
          );
        }
        if (row.kind === "event") {
          return (
            <EventRow
              key={row.id}
              event={row.event}
              selected={row.id === selectedId}
              onSelect={onSelect}
            />
          );
        }
        return <GroupRow key={row.id} row={row} onSelect={onSelect} />;
      })}
      <div aria-hidden="true" style={{ height: (rows.length - end) * ROW_HEIGHT }} />
    </div>
  );
}

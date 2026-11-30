import { useEffect, useMemo, useState } from "react";
import { eventSummary, isChunkContentEvent } from "../../lib/agui";
import { buildEventTree, flattenEventTree } from "../../lib/eventTree";
import type { CapturedEvent } from "../../shared/types";
import EventList, { type EventListRow } from "../EventList";
import { badgeFamily, type FamilyFilter } from "../filters";

type EventViewMode = "flat" | "tree";

const FAMILIES: FamilyFilter[] = [
  "all",
  "lifecycle",
  "text",
  "tool",
  "state",
  "reasoning",
  "activity",
  "subagent",
  "passthrough",
  "error",
  "unknown"
];

export function filterEvents(
  events: CapturedEvent[],
  query: string,
  family: FamilyFilter
): CapturedEvent[] {
  const needle = query.trim().toLowerCase();
  return events.filter((item) => {
    if (family !== "all" && badgeFamily(item.event) !== family) return false;
    if (!needle) return true;

    const haystack = [item.event.type, eventSummary(item.event), item.rawFrame, item.requestId]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

export default function EventTable({
  runId,
  events,
  protocolVersion,
  query,
  family,
  onQueryChange,
  onFamilyChange,
  selectedId,
  onSelect
}: {
  runId: string;
  events: CapturedEvent[];
  protocolVersion?: string;
  query: string;
  family: FamilyFilter;
  onQueryChange: (value: string) => void;
  onFamilyChange: (value: FamilyFilter) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [collapseChunks, setCollapseChunks] = useState(true);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<EventViewMode>("flat");
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(new Set());

  useEffect(() => {
    setExpandedGroups(new Set());
    setCollapsedNodes(new Set());
  }, [runId]);

  const filtered = useMemo(() => filterEvents(events, query, family), [events, query, family]);

  const rows = useMemo<EventListRow[]>(() => {
    if (!collapseChunks) {
      return filtered.map((event): EventListRow => ({ kind: "event", id: event.id, event }));
    }

    const output: EventListRow[] = [];
    let index = 0;

    while (index < filtered.length) {
      const event = filtered[index];
      const messageId = event.event.messageId;

      if (isChunkContentEvent(event.event) && typeof messageId === "string") {
        let end = index + 1;
        while (
          end < filtered.length &&
          isChunkContentEvent(filtered[end].event) &&
          filtered[end].event.messageId === messageId
        ) {
          end += 1;
        }

        const group = filtered.slice(index, end);
        if (group.length > 1) {
          const id = `group:${messageId}:${event.id}`;
          const expanded = expandedGroups.has(id);
          output.push({
            kind: "group",
            id,
            event,
            count: group.length,
            expanded,
            onToggle: () => {
              setExpandedGroups((previous) => {
                const next = new Set(previous);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              });
            }
          });
          if (expanded) {
            output.push(
              ...group.map((item): EventListRow => ({ kind: "event", id: item.id, event: item }))
            );
          }
          index = end;
          continue;
        }
      }

      output.push({ kind: "event", id: event.id, event });
      index += 1;
    }

    return output;
  }, [collapseChunks, expandedGroups, filtered]);

  const { treeEvents, chunkCounts } = useMemo(() => {
    const counts = new Map<string, number>();
    if (!collapseChunks) return { treeEvents: filtered, chunkCounts: counts };

    const output: CapturedEvent[] = [];
    let index = 0;
    while (index < filtered.length) {
      const event = filtered[index];
      const messageId = event.event.messageId;
      if (isChunkContentEvent(event.event) && typeof messageId === "string") {
        let end = index + 1;
        while (
          end < filtered.length &&
          isChunkContentEvent(filtered[end].event) &&
          filtered[end].event.messageId === messageId
        ) {
          end += 1;
        }
        if (end - index > 1) counts.set(event.id, end - index);
        output.push(event);
        index = end;
        continue;
      }
      output.push(event);
      index += 1;
    }
    return { treeEvents: output, chunkCounts: counts };
  }, [collapseChunks, filtered]);

  const treeRows = useMemo<EventListRow[]>(() => {
    const roots = buildEventTree(treeEvents);
    return flattenEventTree(roots, collapsedNodes, (event) => event.id).map((row) => ({
      kind: "tree" as const,
      ...row,
      chunkCount: chunkCounts.get(row.id),
      onToggle: () => {
        setCollapsedNodes((previous) => {
          const next = new Set(previous);
          if (next.has(row.id)) next.delete(row.id);
          else next.add(row.id);
          return next;
        });
      }
    }));
  }, [chunkCounts, collapsedNodes, treeEvents]);

  const renderedRows = viewMode === "tree" ? treeRows : rows;

  return (
    <div className="event-list">
      <div className="event-filters">
        <input
          aria-label="Filter events"
          placeholder="Filter by type, id, delta, raw frame..."
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />
        <select
          aria-label="Filter event family"
          value={family}
          onChange={(event) => onFamilyChange(event.target.value as FamilyFilter)}
        >
          {FAMILIES.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <div className="view-toggle" role="group" aria-label="Event view mode">
          {(["flat", "tree"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={viewMode === mode}
              className={viewMode === mode ? "active" : undefined}
              onClick={() => setViewMode(mode)}
            >
              {mode === "flat" ? "Flat" : "Tree"}
            </button>
          ))}
        </div>
      </div>
      <div className="list-heading">
        <span>{filtered.length} events</span>
        <label className="collapse-toggle">
          <input
            type="checkbox"
            checked={collapseChunks}
            onChange={(event) => setCollapseChunks(event.target.checked)}
          />
          Collapse chunks
        </label>
        {protocolVersion && <span>AG-UI {protocolVersion}</span>}
      </div>
      {filtered.length === 0 ? (
        <div className="empty">No events match this filter.</div>
      ) : (
        <EventList
          key={runId}
          rows={renderedRows}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      )}
    </div>
  );
}

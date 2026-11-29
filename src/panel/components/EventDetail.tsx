import type { CapturedEvent } from "../../shared/types";
import { formatTime } from "../format";
import { badgeFamily } from "../filters";
import JsonBlock from "./JsonBlock";

export default function EventDetail({
  event,
  hidden
}: {
  event: CapturedEvent | null;
  hidden: boolean;
}) {
  if (!event) return <div className="empty">Select an event to inspect it.</div>;

  return (
    <>
      <div className="detail-heading">
        <div>
          <strong>{event.event.type}</strong>
          <span className={`event-family family-${badgeFamily(event.event)}`}>
            {badgeFamily(event.event)}
          </span>
          <span>Event #{event.seq}</span>
          {hidden && <span className="selection-hidden">hidden by filter</span>}
        </div>
        <span>{formatTime(event.receivedAt)}</span>
      </div>
      <h3>Parsed event</h3>
      <JsonBlock value={event.event} />
      <h3>Raw SSE frame</h3>
      <JsonBlock value={event.rawFrame} />
    </>
  );
}

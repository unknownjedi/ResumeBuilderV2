/** Maximum cursor that a fresh leader may replay from. */
export function buildEventsPath(lastEventId: number | null): string {
  return lastEventId !== null && Number.isInteger(lastEventId) && lastEventId >= 0
    ? `/api/events?lastEventId=${lastEventId}`
    : "/api/events";
}

/**
 * A new leader subscribes at the server's current cursor. If the announced
 * `ready` cursor is newer than the last event this tab has seen, events were
 * emitted during the leader takeover gap (or the server ignored the resume
 * cursor), so subscribers must be told to resynchronize instead of staying
 * silently stale.
 */
export function shouldRequestResync(
  lastSeenEventId: number | null,
  readyCursor: number
): boolean {
  if (!Number.isInteger(readyCursor) || readyCursor < 0) return false;
  if (lastSeenEventId === null) return false;
  return readyCursor > lastSeenEventId;
}

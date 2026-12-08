import type { ClaimVerificationStatus, UserEditedState } from "./types";

/**
 * Browsers cap keepalive request bodies (headers + body) at 64 KiB. Stay
 * comfortably below the limit so a large resume falls back to a normal save
 * instead of silently failing during unmount.
 */
export const KEEPALIVE_BODY_LIMIT_BYTES = 60 * 1024;

export function canUseKeepalive(body: string): boolean {
  if (typeof TextEncoder === "undefined") {
    return body.length <= KEEPALIVE_BODY_LIMIT_BYTES;
  }
  return new TextEncoder().encode(body).length <= KEEPALIVE_BODY_LIMIT_BYTES;
}

/**
 * The claim PATCH endpoint derives verification status from userEditedState,
 * and only maps `verified` explicitly. Keep the two fields in sync so that
 * detaching the last evidence from a verified claim can move it to
 * needs_review instead of being rejected by the server.
 */
export function deriveClaimUserEditedState(
  nextVerificationStatus: ClaimVerificationStatus,
  currentState: UserEditedState
): UserEditedState {
  if (nextVerificationStatus === "verified") {
    return "user_verified";
  }
  if (nextVerificationStatus === "needs_review") {
    // The server only maps user_edited to needs_review. Falling back to the
    // previous state would keep a verified/generated claim verified even after
    // its last evidence ref was removed.
    return "user_edited";
  }
  return currentState;
}

/**
 * A server event only concerns the resume list when it names a resume resource
 * or a resume-related task. Matching every `resource.updated` refetched the
 * whole list on unrelated source/job/backup events (BUG-037).
 */
export function isResumeListRefreshEvent(event: {
  resourceType?: string;
  taskType?: string;
}): boolean {
  if (event.resourceType === "resume") return true;
  const taskType = event.taskType ?? "";
  return taskType.startsWith("resume.") || taskType === "document.export";
}

/**
 * True when a reload response must not be applied because local state changed
 * while it was in flight: either the user edited the draft, a newer save was
 * queued, or the buffer is dirty and the reload was not explicitly requested.
 */
export function isReloadPayloadStale(input: {
  startedEditEpoch: number;
  currentEditEpoch: number;
  startedSaveSequence: number;
  currentSaveSequence: number;
  isDirty: boolean;
  allowWhileDirty: boolean;
}): boolean {
  if (input.startedEditEpoch !== input.currentEditEpoch) return true;
  if (input.startedSaveSequence !== input.currentSaveSequence) return true;
  return input.isDirty && !input.allowWhileDirty;
}

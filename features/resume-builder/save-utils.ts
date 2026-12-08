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

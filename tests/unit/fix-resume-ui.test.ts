import { describe, expect, it } from "vitest";
import {
  canUseKeepalive,
  deriveClaimUserEditedState,
  KEEPALIVE_BODY_LIMIT_BYTES,
} from "@/features/resume-builder/save-utils";

describe("resume save keepalive budget", () => {
  it("allows bodies up to the keepalive limit", () => {
    expect(canUseKeepalive("a".repeat(KEEPALIVE_BODY_LIMIT_BYTES))).toBe(true);
  });

  it("rejects bodies larger than the keepalive limit", () => {
    expect(canUseKeepalive("a".repeat(KEEPALIVE_BODY_LIMIT_BYTES + 1))).toBe(
      false
    );
  });

  it("measures UTF-8 bytes rather than character count", () => {
    const multiByte = "é".repeat(Math.floor(KEEPALIVE_BODY_LIMIT_BYTES / 2) + 1);
    expect(canUseKeepalive(multiByte)).toBe(false);
  });
});

describe("claim verification status mapping", () => {
  it("marks verified claims as user_verified", () => {
    expect(deriveClaimUserEditedState("verified", "generated")).toBe(
      "user_verified"
    );
    expect(deriveClaimUserEditedState("verified", "user_edited")).toBe(
      "user_verified"
    );
  });

  it("downgrades verified and generated claims to needs_review when evidence is removed", () => {
    expect(deriveClaimUserEditedState("needs_review", "user_verified")).toBe(
      "user_edited"
    );
    expect(deriveClaimUserEditedState("needs_review", "generated")).toBe(
      "user_edited"
    );
  });

  it("keeps user_edited state for needs_review claims", () => {
    expect(deriveClaimUserEditedState("needs_review", "user_edited")).toBe(
      "user_edited"
    );
  });
});

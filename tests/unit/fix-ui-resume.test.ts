import { describe, expect, it } from "vitest";
import {
  KEEPALIVE_BODY_LIMIT_BYTES,
  canUseKeepalive,
  deriveClaimUserEditedState,
} from "@/features/resume-builder/save-utils";

describe("fix-ui-resume: keepalive body cap", () => {
  it("allows a body at the limit", () => {
    expect(canUseKeepalive("x".repeat(KEEPALIVE_BODY_LIMIT_BYTES))).toBe(true);
  });

  it("rejects a body one byte over the limit", () => {
    expect(canUseKeepalive("x".repeat(KEEPALIVE_BODY_LIMIT_BYTES + 1))).toBe(
      false
    );
  });

  it("counts multi-byte characters by encoded byte length", () => {
    const body = "é".repeat(Math.ceil(KEEPALIVE_BODY_LIMIT_BYTES / 2) + 1);
    expect(body.length).toBeLessThanOrEqual(KEEPALIVE_BODY_LIMIT_BYTES);
    expect(canUseKeepalive(body)).toBe(false);
  });
});

describe("fix-ui-resume: claim verification status mapping", () => {
  it("marks an explicitly verified claim as user_verified", () => {
    expect(deriveClaimUserEditedState("verified", "generated")).toBe(
      "user_verified"
    );
    expect(deriveClaimUserEditedState("verified", "user_edited")).toBe(
      "user_verified"
    );
  });

  it("downgrades a verified claim to user_edited when evidence is detached", () => {
    expect(deriveClaimUserEditedState("needs_review", "user_verified")).toBe(
      "user_edited"
    );
  });

  it("maps a claim kept in review to user_edited so the server agrees", () => {
    expect(deriveClaimUserEditedState("needs_review", "generated")).toBe(
      "user_edited"
    );
  });

  it("preserves an existing user edit", () => {
    expect(deriveClaimUserEditedState("needs_review", "user_edited")).toBe(
      "user_edited"
    );
  });
});

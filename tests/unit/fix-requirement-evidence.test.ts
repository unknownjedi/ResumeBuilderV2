import { describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { updateJobRequirementOverride } from "@/server/services/matching";

function seedJobAndRequirement(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  const ts = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO jobs (id, company_name, title, description_text, description_hash,
        first_seen_at, last_seen_at, last_verified_at, created_at, updated_at, status)
       VALUES ('job-1', 'Acme', 'Backend Engineer', 'Build APIs', 'hash-a', ?, ?, ?, ?, ?, 'open')`
    )
    .run(ts, ts, ts, ts, ts);
  sqlite
    .prepare(
      `INSERT INTO job_requirements (id, job_id, requirement_key, requirement_text,
        normalized_skill, category, priority, machine_support_state, candidate_response,
        analysis_source, analysis_version, stable_signature, sort_order, created_at, updated_at)
       VALUES ('req-1', 'job-1', 'req-1', 'React', 'react', 'must_have', 'must_have',
        'supported', 'not_reviewed', 'deterministic', 'v1', 'sig-1', 0, ?, ?)`
    )
    .run(ts, ts);
}

describe("BUG-155 requirement evidence link persistence", () => {
  it("persists selected evidence link ids and returns them", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    seedJobAndRequirement(sqlite);

    const result = updateJobRequirementOverride(
      {
        jobId: "job-1",
        requirementId: "req-1",
        candidateResponse: "candidate_confirms_has",
        evidenceLinkIds: ["link-a", "link-b", "link-a"],
        recomputeMatches: false,
      },
      db,
      sqlite
    );

    const stored = sqlite
      .prepare(
        `SELECT evidence_link_ids_json FROM job_requirements WHERE id = 'req-1'`
      )
      .get() as { evidence_link_ids_json: string };
    expect(JSON.parse(stored.evidence_link_ids_json)).toEqual([
      "link-a",
      "link-b",
    ]);
    expect(result.requirement.evidenceLinkIds).toEqual(["link-a", "link-b"]);

    cleanup();
  });

  it("keeps existing evidence links when a later update omits them", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    seedJobAndRequirement(sqlite);

    updateJobRequirementOverride(
      {
        jobId: "job-1",
        requirementId: "req-1",
        evidenceLinkIds: ["link-a"],
        recomputeMatches: false,
      },
      db,
      sqlite
    );

    const updated = updateJobRequirementOverride(
      {
        jobId: "job-1",
        requirementId: "req-1",
        userPriorityOverride: "must_have",
        recomputeMatches: false,
      },
      db,
      sqlite
    );

    expect(updated.requirement.evidenceLinkIds).toEqual(["link-a"]);

    cleanup();
  });
});

import { describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { createSkill, deleteSkill, mergeSkills } from "@/server/services/profile";

function seed(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  const ts = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO jobs (id, company_name, title, description_text, description_hash,
        first_seen_at, last_seen_at, last_verified_at, created_at, updated_at, status)
       VALUES ('job-1', 'Acme', 'Engineer', 'Build', 'hash', ?, ?, ?, ?, ?, 'open')`
    )
    .run(ts, ts, ts, ts, ts);
  sqlite
    .prepare(
      `INSERT INTO search_profiles (id, name, created_at, updated_at)
       VALUES ('profile-1', 'Default', ?, ?)`
    )
    .run(ts, ts);
  sqlite
    .prepare(
      `INSERT INTO resume_drafts (id, job_id, search_profile_id,
        career_profile_snapshot_json, career_profile_hash, job_snapshot_json,
        job_description_hash, structured_content_json, created_at, updated_at)
       VALUES ('draft-1', 'job-1', 'profile-1', '{}', 'h1', '{}', 'h2', ?, ?, ?)`
    )
    .run("{}", ts, ts);
  sqlite
    .prepare(
      `INSERT INTO resume_claims (id, resume_draft_id, stable_claim_id, stable_entry_id,
        section_id, section_type, text, sort_order, user_edited_state,
        verification_status, created_at, updated_at)
       VALUES ('claim-1', 'draft-1', 'claim-a', 'entry-a', 'skills', 'skills',
        'TypeScript', 0, 'generated', 'verified', ?, ?)`
    )
    .run(ts, ts);
  sqlite
    .prepare(
      `INSERT INTO cover_letters (id, job_id, search_profile_id, structured_content_json,
        evidence_refs_json, content_hash, created_at, updated_at)
       VALUES ('letter-1', 'job-1', 'profile-1', ?, ?, 'hash', ?, ?)`
    )
    .run(
      JSON.stringify({
        greeting: "Hi",
        paragraphs: [
          {
            id: "p1",
            text: "I use TypeScript.",
            evidenceRefs: [{ factType: "skill", factId: "SKILL_ID" }],
          },
        ],
        closing: "Thanks",
        signature: "Test",
      }),
      JSON.stringify([{ factType: "skill", factId: "SKILL_ID" }]),
      ts,
      ts
    );
  sqlite
    .prepare(
      `INSERT INTO career_persona_items (id, persona_id, item_type, item_id, included, sort_order, priority_boost)
       VALUES ('pi-1', 'default', 'skill', 'SKILL_ID', 1, 0, 0)`
    )
    .run();
}

function replaceSkillId(
  sqlite: ReturnType<typeof createTestDatabase>["sqlite"],
  id: string
) {
  sqlite
    .prepare(
      `UPDATE resume_drafts
       SET structured_content_json = json_set(structured_content_json,
         '$.sections[0].skillGroups[0].items[0].factId', ?,
         '$.sections[0].skillGroups[0].items[0].evidenceRefs[0].factId', ?)`
    )
    .run(id, id);
  sqlite
    .prepare(
      `UPDATE resume_claim_evidence SET fact_id = ? WHERE id = 'claim-ev-1'`
    )
    .run(id);
  sqlite
    .prepare(`UPDATE cover_letters SET structured_content_json = ?, evidence_refs_json = ?`)
    .run(
      JSON.stringify({
        greeting: "Hi",
        paragraphs: [
          {
            id: "p1",
            text: "I use TypeScript.",
            evidenceRefs: [{ factType: "skill", factId: id }],
          },
        ],
        closing: "Thanks",
        signature: "Test",
      }),
      JSON.stringify([{ factType: "skill", factId: id }])
    );
  sqlite
    .prepare(`UPDATE career_persona_items SET item_id = ? WHERE id = 'pi-1'`)
    .run(id);
}

describe("BUG-143 fact reference cleanup", () => {
  it("removes dangling draft/claim/cover-letter/persona references on delete", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    seed(sqlite);
    const skill = createSkill({ canonicalName: "TypeScript" }, db);
    sqlite
      .prepare(
        `INSERT INTO resume_claim_evidence (id, resume_claim_id, fact_type, fact_id, created_at)
         VALUES ('claim-ev-1', 'claim-1', 'skill', ?, ?)`
      )
      .run(skill.id, new Date().toISOString());
    replaceSkillId(sqlite, skill.id);

    expect(deleteSkill(skill.id, db)).toBe(true);

    expect(
      sqlite.prepare(`SELECT COUNT(*) AS c FROM resume_claim_evidence`).get()
    ).toEqual({ c: 0 });
    expect(
      sqlite
        .prepare(`SELECT user_edited_state, verification_status FROM resume_claims WHERE id = 'claim-1'`)
        .get()
    ).toEqual({ user_edited_state: "user_edited", verification_status: "needs_review" });
    const draft = sqlite
      .prepare(`SELECT structured_content_json AS json FROM resume_drafts WHERE id = 'draft-1'`)
      .get() as { json: string };
    expect(draft.json).not.toContain(skill.id);
    const letter = sqlite
      .prepare(`SELECT evidence_refs_json AS refs, structured_content_json AS content FROM cover_letters WHERE id = 'letter-1'`)
      .get() as { refs: string; content: string };
    expect(letter.refs).not.toContain(skill.id);
    expect(letter.content).not.toContain(skill.id);
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS c FROM career_persona_items`).get()
    ).toEqual({ c: 0 });

    cleanup();
  });

  it("re-points references on skill merge", () => {
    const { db, sqlite, cleanup } = createTestDatabase();
    seed(sqlite);
    const source = createSkill({ canonicalName: "TypeScript" }, db);
    const target = createSkill({ canonicalName: "TS" }, db);
    sqlite
      .prepare(
        `INSERT INTO resume_claim_evidence (id, resume_claim_id, fact_type, fact_id, created_at)
         VALUES ('claim-ev-1', 'claim-1', 'skill', ?, ?)`
      )
      .run(source.id, new Date().toISOString());
    replaceSkillId(sqlite, source.id);

    mergeSkills(source.id, target.id, db);

    expect(
      sqlite
        .prepare(`SELECT fact_id FROM resume_claim_evidence WHERE id = 'claim-ev-1'`)
        .get()
    ).toEqual({ fact_id: target.id });
    expect(
      sqlite
        .prepare(`SELECT item_id FROM career_persona_items WHERE id = 'pi-1'`)
        .get()
    ).toEqual({ item_id: target.id });
    const draft = sqlite
      .prepare(`SELECT structured_content_json AS json FROM resume_drafts WHERE id = 'draft-1'`)
      .get() as { json: string };
    expect(draft.json).toContain(target.id);
    expect(draft.json).not.toContain(source.id);

    cleanup();
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTestDatabase } from "@/server/db/client";
import { importResumeDocument } from "@/server/ai/workflows/parse-resume";
import { getFullCareerProfile } from "@/server/services/profile";
import { updateSettings } from "@/server/services/settings";

describe("BUG-045 resume-import skill key normalization", () => {
  it("uses the canonical NFKC/underscore normalizer and dedupes skills", async () => {
    const previousAppData = process.env.APP_DATA_DIR;
    process.env.APP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "fix-ai-import-"));
    const { db, sqlite } = createTestDatabase();
    try {
      updateSettings(
        {
          ai: {
            provider: "custom",
            cliCommand: "node",
            cliArgsTemplate: "-",
            model: "mock-model",
            dataSharingAccepted: true,
          },
        },
        db
      );

      const result = await importResumeDocument(
        {
          fileName: "resume.txt",
          buffer: Buffer.from(
            "Alex Doe\nSkills: Type_Script, Type Script\nExperience: Engineer at Acme.\n"
          ),
          useAi: true,
        },
        {
          db,
          generateStructured: (async () => ({
            model: "mock-model",
            provider: "custom",
            latencyMs: 1,
            data: {
              experiences: [],
              projects: [],
              achievements: [],
              skills: [
                {
                  canonicalName: "Type_Script",
                  sourceExcerpt: "Type_Script",
                  confidence: 0.9,
                },
                {
                  canonicalName: "Type Script",
                  sourceExcerpt: "Type Script",
                  confidence: 0.9,
                },
              ],
              education: [],
              certifications: [],
              languages: [],
            },
          })) as never,
        }
      );

      expect(result.aiStatus).toBe("extracted");
      const skills = getFullCareerProfile(db).skills;
      expect(skills).toHaveLength(1);
      expect(skills[0].normalizedKey).toBe("type script");
    } finally {
      sqlite.close();
      if (previousAppData === undefined) delete process.env.APP_DATA_DIR;
      else process.env.APP_DATA_DIR = previousAppData;
    }
  });
});

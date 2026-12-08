import { describe, expect, it } from "vitest";
import type { StructuredResumeDocument } from "@/server/ai/schemas/resume-generation";
import { auditPdfParseIntegrity } from "@/server/services/ats/parse-integrity";

interface PdfTextLine {
  x: number;
  y: number;
  text: string;
}

function escapePdfString(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildPositionedPdfBuffer(pages: PdfTextLine[][]): Buffer {
  const objects: string[] = [];
  const pageCount = pages.length;
  const pageObjectIds = pages.map((_, i) => 4 + i * 2);

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds
      .map((id) => `${id} 0 R`)
      .join(" ")}] /Count ${pageCount} >>\nendobj\n`
  );
  objects.push(
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
  );

  for (let i = 0; i < pageCount; i++) {
    const pageObjId = 4 + i * 2;
    const contentObjId = pageObjId + 1;
    const streamCommands = pages[i]
      .map(
        (line) =>
          `BT /F1 10 Tf 1 0 0 1 ${line.x} ${line.y} Tm (${escapePdfString(line.text)}) Tj ET`
      )
      .join("\n");
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamCommands, "utf8")} >>\nstream\n${streamCommands}\nendstream\nendobj\n`
    );
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function makeDoc(): StructuredResumeDocument {
  return {
    version: 1,
    header: {
      fullName: "Aarav Sharma",
      headline: "Senior Backend Engineer",
      email: "aarav.sharma@example.com",
      phone: "+1-555-0199",
      location: "Seattle, WA",
      links: [{ label: "GitHub", url: "https://github.com/aaravsharma" }],
    },
    sections: [
      {
        id: "sec-summary",
        type: "summary",
        title: "Summary",
        sortOrder: 0,
        summaryText: "Distributed systems engineer building Kubernetes and TypeScript services.",
        summaryClaimId: "claim-sum",
        summaryUserEditedState: "generated",
        summaryVerificationStatus: "verified",
        summaryEvidenceRefs: [{ factType: "profile", factId: "1" }],
        entries: [],
        skillGroups: [],
      },
      {
        id: "sec-exp",
        type: "experience",
        title: "Experience",
        sortOrder: 1,
        summaryEvidenceRefs: [],
        skillGroups: [],
        entries: [
          {
            id: "exp-1",
            heading: "Acme Cloud - Software Engineer II",
            location: "Seattle, WA",
            dateRange: "Jan 2020 - Present",
            sortOrder: 0,
            bullets: [
              {
                id: "b1",
                sectionId: "sec-exp",
                stableEntryId: "exp-1",
                text: "Architected high-throughput TypeScript microservices on Kubernetes handling 12k RPS.",
                sortOrder: 0,
                userEditedState: "generated",
                verificationStatus: "verified",
                evidenceRefs: [{ factType: "experience", factId: "exp-1" }],
              },
            ],
          },
          {
            id: "exp-2",
            heading: "Beta Labs - Software Engineer",
            location: "Austin, TX",
            dateRange: "2020-01 - 2022-03",
            sortOrder: 1,
            bullets: [
              {
                id: "b2",
                sectionId: "sec-exp",
                stableEntryId: "exp-2",
                text: "Built event-driven data pipelines and reduced p99 latency by 38%.",
                sortOrder: 0,
                userEditedState: "generated",
                verificationStatus: "verified",
                evidenceRefs: [{ factType: "experience", factId: "exp-2" }],
              },
            ],
          },
          {
            id: "exp-3",
            heading: "Gamma Systems - Junior Engineer",
            location: "Winston-Salem, NC",
            dateRange: "2018–2020",
            sortOrder: 2,
            bullets: [
              {
                id: "b3",
                sectionId: "sec-exp",
                stableEntryId: "exp-3",
                text: "Implemented automated integration tests across the reporting platform.",
                sortOrder: 0,
                userEditedState: "generated",
                verificationStatus: "verified",
                evidenceRefs: [{ factType: "experience", factId: "exp-3" }],
              },
            ],
          },
        ],
      },
      {
        id: "sec-skills",
        type: "skills",
        title: "Skills",
        sortOrder: 2,
        summaryEvidenceRefs: [],
        entries: [],
        skillGroups: [
          {
            id: "sg-1",
            label: "Languages",
            items: [
              {
                factId: "sk-ts",
                name: "TypeScript",
                evidenceRefs: [{ factType: "skill", factId: "sk-ts" }],
              },
            ],
          },
        ],
      },
      {
        id: "sec-edu",
        type: "education",
        title: "Education",
        sortOrder: 3,
        summaryEvidenceRefs: [],
        skillGroups: [],
        entries: [
          {
            id: "edu-1",
            heading: "University of Washington - B.S. Computer Science",
            sortOrder: 0,
            bullets: [],
          },
        ],
      },
    ],
  };
}

function makeSingleColumnPdf(dateLabels: string[]): Buffer {
  const lines: PdfTextLine[] = [
    { x: 54, y: 740, text: "Aarav Sharma" },
    {
      x: 54,
      y: 724,
      text: "aarav.sharma@example.com | Seattle, WA | github.com/aaravsharma",
    },
    { x: 54, y: 696, text: "Summary" },
    {
      x: 54,
      y: 680,
      text: "Distributed systems engineer building Kubernetes and TypeScript services.",
    },
    { x: 54, y: 650, text: "Experience" },
  ];

  let y = 634;
  for (let i = 0; i < dateLabels.length; i++) {
    lines.push({ x: 54, y, text: `Company ${i + 1} - Software Engineer` });
    lines.push({ x: 470, y, text: dateLabels[i] });
    lines.push({
      x: 54,
      y: y - 16,
      text: "Architected TypeScript microservices on Kubernetes handling 12k RPS.",
    });
    y -= 34;
  }

  lines.push({ x: 54, y: y - 4, text: "Skills" });
  lines.push({
    x: 54,
    y: y - 20,
    text: "Languages: TypeScript, Kubernetes, PostgreSQL, Go, Docker",
  });
  lines.push({ x: 54, y: y - 48, text: "Education" });
  lines.push({
    x: 54,
    y: y - 64,
    text: "University of Washington - B.S. Computer Science",
  });

  return buildPositionedPdfBuffer([lines]);
}

describe("BUG-105 right-aligned date ranges are not column bleed", () => {
  it("keeps single-column resumes with 3+ month/ISO/en-dash date bands clean", async () => {
    const dateLabels = [
      "Jan 2020 - Present",
      "2020-01 - 2022-03",
      "2018–2020",
      "January 2016 – March 2018",
    ];
    const result = await auditPdfParseIntegrity(
      makeSingleColumnPdf(dateLabels),
      makeDoc()
    );

    expect(result.columnBleedDetected).toBe(false);
    expect(result.contactParsedOk).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(80);
  });
});

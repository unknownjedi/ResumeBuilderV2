import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { checkLocalMutation, parseJsonBody } from "@/app/api/jobs/_helpers";
import {
  ClaimEvidenceRefSchema,
  CoverLetterContentSchema,
  PaperSizeSchema,
  ResumeTemplateSettingsSchema,
  type CoverLetterContent,
} from "@/server/ai/schemas/resume-generation";
import { getDb } from "@/server/db/client";
import { jobs } from "@/server/db/schema/jobs";
import {
  buildPreviewCacheKey,
  buildPreviewPdfHeaders,
  getOrRenderPreviewPdf,
} from "@/server/documents/preview-cache";
import {
  PdfBrowserMissingError,
  renderCoverLetterHtml,
  type CoverLetterRenderMeta,
} from "@/server/documents/resume-renderer";
import {
  getCoverLetterDetail,
  mapMaterialsServiceError,
} from "@/server/services/applications";
import { getFullCareerProfile } from "@/server/services/profile";
import { getSearchProfileById } from "@/server/services/search-profiles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CoverLetterParagraphInputSchema = z.union([
  z.string().trim().min(1),
  z
    .object({
      id: z.string().trim().min(1).optional(),
      text: z.string().trim().min(1),
      evidenceRefs: z.array(ClaimEvidenceRefSchema).optional(),
    })
    .strict(),
]);

const CoverLetterContentOverrideSchema = z
  .object({
    greeting: z.string().trim().min(1).optional(),
    paragraphs: z.array(CoverLetterParagraphInputSchema).min(1).optional(),
    closing: z.string().trim().min(1).optional(),
    signature: z.string().trim().min(1).optional(),
  })
  .strict();

const CoverLetterMetaOverrideSchema = z
  .object({
    senderName: z.string().trim().max(200).nullable().optional(),
    senderEmail: z.string().trim().max(200).nullable().optional(),
    senderPhone: z.string().trim().max(100).nullable().optional(),
    senderLocation: z.string().trim().max(200).nullable().optional(),
    dateText: z.string().trim().max(100).nullable().optional(),
    companyName: z.string().trim().max(200).nullable().optional(),
    roleTitle: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

const CoverLetterPreviewPdfRequestSchema = z
  .object({
    content: CoverLetterContentOverrideSchema.optional(),
    structuredContent: CoverLetterContentOverrideSchema.optional(),
    text: z.string().max(30000).optional(),
    templateSettings: ResumeTemplateSettingsSchema.partial().optional(),
    paperSize: PaperSizeSchema.optional(),
    meta: CoverLetterMetaOverrideSchema.optional(),
  })
  .strict();

function resolveEffectiveCoverLetterContent(
  input: z.infer<typeof CoverLetterPreviewPdfRequestSchema>,
  existing: CoverLetterContent
): CoverLetterContent {
  const overrideObj = input.content ?? input.structuredContent;
  if (overrideObj) {
    const paragraphs = overrideObj.paragraphs
      ? overrideObj.paragraphs.map((item, idx) => {
          const prev = existing.paragraphs[idx];
          if (typeof item === "string") {
            return {
              id: prev?.id ?? `p-${idx + 1}`,
              text: item,
              evidenceRefs: prev?.evidenceRefs ?? [],
            };
          }
          return {
            id: item.id ?? prev?.id ?? `p-${idx + 1}`,
            text: item.text,
            evidenceRefs: item.evidenceRefs ?? prev?.evidenceRefs ?? [],
          };
        })
      : existing.paragraphs;

    return CoverLetterContentSchema.parse({
      greeting: overrideObj.greeting ?? existing.greeting,
      paragraphs,
      closing: overrideObj.closing ?? existing.closing,
      signature: overrideObj.signature ?? existing.signature,
    });
  }

  if (typeof input.text === "string" && input.text.trim()) {
    const blocks = input.text
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);

    if (blocks.length >= 1) {
      let start = 0;
      let end = blocks.length;
      let greeting = existing.greeting;
      let closing = existing.closing;
      let signature = existing.signature;

      if (blocks.length >= 3 && /^(dear|hello|hi)\b/i.test(blocks[0])) {
        greeting = blocks[0];
        start = 1;
      }
      if (
        end - start >= 3 &&
        /^(sincerely|regards|best|warmly|thank you|respectfully)/i.test(
          blocks[end - 2]
        )
      ) {
        closing = blocks[end - 2];
        signature = blocks[end - 1];
        end -= 2;
      }

      const bodyBlocks = blocks.slice(start, end);
      const paragraphs = (
        bodyBlocks.length > 0 ? bodyBlocks : [input.text.trim()]
      ).map((text, idx) => ({
        id: existing.paragraphs[idx]?.id ?? `p-${idx + 1}`,
        text,
        evidenceRefs: existing.paragraphs[idx]?.evidenceRefs ?? [],
      }));

      return CoverLetterContentSchema.parse({
        greeting,
        paragraphs,
        closing,
        signature,
      });
    }
  }

  return existing;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const input = CoverLetterPreviewPdfRequestSchema.parse(parsedBody.data);
    const db = getDb();

    const detail = getCoverLetterDetail(id, db);
    if (!detail) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "COVER_LETTER_NOT_FOUND",
            message: `Cover letter not found: ${id}`,
          },
        },
        { status: 404 }
      );
    }

    const effectiveContent = resolveEffectiveCoverLetterContent(
      input,
      detail.content
    );

    const career = getFullCareerProfile(db);
    const profile = career.profile;
    const job =
      db.select().from(jobs).where(eq(jobs.id, detail.jobId)).get() ?? null;

    const baseMeta: CoverLetterRenderMeta = {
      senderName: profile?.fullName ?? null,
      senderEmail: profile?.email ?? null,
      senderPhone: profile?.phone ?? null,
      senderLocation: profile?.location ?? null,
      dateText: detail.createdAt.slice(0, 10),
      companyName: job?.companyName ?? null,
      roleTitle: job?.title ?? null,
    };

    const effectiveMeta: CoverLetterRenderMeta = {
      ...baseMeta,
      ...(input.meta ?? {}),
    };

    const searchProfile = getSearchProfileById(detail.searchProfileId, db);
    const defaultPaperSize =
      searchProfile?.resumePreferences.paperSize ?? "A4";

    const effectiveSettings = ResumeTemplateSettingsSchema.parse({
      paperSize: defaultPaperSize,
      ...(input.templateSettings ?? {}),
      ...(input.paperSize ? { paperSize: input.paperSize } : {}),
    });

    const html = renderCoverLetterHtml(
      effectiveContent,
      effectiveMeta,
      effectiveSettings
    );

    const cacheKey = buildPreviewCacheKey({
      kind: "cover-letter",
      html,
      paperSize: effectiveSettings.paperSize,
      templateSettings: effectiveSettings,
    });

    const result = await getOrRenderPreviewPdf({
      cacheKey,
      html,
      paperSize: effectiveSettings.paperSize,
    });

    return new NextResponse(Uint8Array.from(result.pdfBuffer), {
      status: 200,
      headers: buildPreviewPdfHeaders(result),
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to render cover letter PDF preview."
    );
    if (err instanceof PdfBrowserMissingError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            ...mapped.body.error,
            installCommand: err.installCommand,
          },
        },
        { status: mapped.status }
      );
    }
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

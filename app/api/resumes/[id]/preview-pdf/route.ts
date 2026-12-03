import { NextResponse } from "next/server";
import { z } from "zod";
import { checkLocalMutation, parseJsonBody } from "@/app/api/jobs/_helpers";
import {
  PaperSizeSchema,
  ResumeTemplateSettingsSchema,
  StructuredResumeDocumentSchema,
} from "@/server/ai/schemas/resume-generation";
import { getDb } from "@/server/db/client";
import {
  buildPreviewCacheKey,
  buildPreviewPdfHeaders,
  getOrRenderPreviewPdf,
} from "@/server/documents/preview-cache";
import {
  PdfBrowserMissingError,
  renderResumeHtml,
} from "@/server/documents/resume-renderer";
import { mapMaterialsServiceError } from "@/server/services/applications";
import { getResumeDraftDetail } from "@/server/services/resumes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ResumePreviewPdfRequestSchema = z
  .object({
    structuredContent: StructuredResumeDocumentSchema.optional(),
    templateSettings: ResumeTemplateSettingsSchema.partial().optional(),
    paperSize: PaperSizeSchema.optional(),
    versionId: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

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
    const input = ResumePreviewPdfRequestSchema.parse(parsedBody.data);
    const db = getDb();

    const draft = getResumeDraftDetail(id, db);
    if (!draft) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "RESUME_NOT_FOUND",
            message: `Resume draft not found: ${id}`,
          },
        },
        { status: 404 }
      );
    }

    const selectedVersion = input.versionId
      ? draft.versions.find((v) => v.id === input.versionId) ?? null
      : null;
    if (input.versionId && !selectedVersion) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "VERSION_NOT_FOUND",
            message: `Resume version not found: ${input.versionId}`,
          },
        },
        { status: 404 }
      );
    }

    const effectiveContent =
      input.structuredContent ??
      selectedVersion?.structuredContent ??
      draft.structuredContent;
    const baseSettings =
      selectedVersion?.templateSettings ?? draft.templateSettings;

    const effectiveSettings = ResumeTemplateSettingsSchema.parse({
      ...baseSettings,
      ...(input.templateSettings ?? {}),
      ...(input.paperSize ? { paperSize: input.paperSize } : {}),
    });

    const html = renderResumeHtml(effectiveContent, effectiveSettings, {
      title: `${effectiveContent.header.fullName} - ${draft.jobTitle}`,
    });

    const cacheKey = buildPreviewCacheKey({
      kind: "resume",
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
      "Failed to render resume PDF preview."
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

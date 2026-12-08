import { NextResponse } from "next/server";
import {
  checkLocalMutation,
  handleJobError,
  parseJsonBody,
} from "../_helpers";
import { parseManualJobImport } from "@/server/connectors/manual-import";
import { ConnectorError } from "@/server/connectors/types";
import { ManualJobImportSchema } from "@/server/services/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Fetches public job metadata without persisting it, so the import dialog can
 * show the title, company, location, and description before saving.
 */
export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const input = ManualJobImportSchema.parse(parsedBody.data);
    const normalized = await parseManualJobImport({
      url: input.url ?? input.canonicalUrl ?? null,
      title: input.title ?? null,
      companyName: input.companyName ?? null,
      locationText: input.locationText ?? null,
      workplaceType: input.workplaceType,
      employmentType: input.employmentType ?? null,
      descriptionText: input.descriptionText ?? null,
      descriptionHtml: input.descriptionHtml ?? null,
      employerPostedAt: input.employerPostedAt ?? null,
    });

    return NextResponse.json({
      ok: true,
      preview: {
        title: normalized.title,
        companyName: normalized.companyName,
        locationText: normalized.locationText,
        workplaceType: normalized.workplaceType,
        employmentType: normalized.employmentType,
        descriptionText: normalized.descriptionText,
        descriptionHtmlSanitized: normalized.descriptionHtmlSanitized,
        canonicalUrl: normalized.canonicalUrl,
        applyUrl: normalized.applyUrl,
        employerPostedAt: normalized.employerPostedAt,
        salaryMin: normalized.salaryMin,
        salaryMax: normalized.salaryMax,
        salaryCurrency: normalized.salaryCurrency,
        salaryPeriod: normalized.salaryPeriod,
      },
    });
  } catch (err) {
    if (err instanceof ConnectorError) {
      const status =
        err.code === "RESTRICTED_SOURCE"
          ? 403
          : err.code === "NOT_FOUND"
            ? 404
            : err.code === "RATE_LIMITED"
              ? 429
              : err.code === "NETWORK_TIMEOUT"
                ? 504
                : 400;
      return NextResponse.json(
        {
          ok: false,
          error: { code: err.code, message: err.message },
        },
        { status }
      );
    }
    return handleJobError(err, "Failed to fetch job details from that link.");
  }
}

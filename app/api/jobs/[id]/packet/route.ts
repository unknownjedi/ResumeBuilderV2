import { NextResponse } from "next/server";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import {
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { applications } from "@/server/db/schema/applications";
import {
  bundleApplicationPacketZip,
  createOrPrepareApplication,
  mapMaterialsServiceError,
} from "@/server/services/applications";
import { getJobDetail } from "@/server/services/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PacketExportBodySchema = z
  .object({
    searchProfileId: z.string().trim().min(1).max(128).nullable().optional(),
    resumeVersionId: z.string().trim().min(1).max(128).nullable().optional(),
    coverLetterId: z.string().trim().min(1).max(128).nullable().optional(),
    includePdf: z.boolean().optional(),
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
    const input = PacketExportBodySchema.parse(parsedBody.data);
    const db = getDb();

    const detail = getJobDetail(id, db, {
      searchProfileId: input.searchProfileId ?? undefined,
    });
    if (!detail) {
      return NextResponse.json(
        {
          ok: false,
          error: { code: "JOB_NOT_FOUND", message: `Job not found: ${id}` },
        },
        { status: 404 }
      );
    }

    const canonicalJobId = detail.job.id;
    const candidateApplications = db
      .select()
      .from(applications)
      .where(
        and(
          eq(applications.jobId, canonicalJobId),
          ne(applications.status, "archived")
        )
      )
      .orderBy(desc(applications.updatedAt))
      .all();

    const existing =
      (input.searchProfileId
        ? candidateApplications.find(
            (app) => app.searchProfileId === input.searchProfileId
          )
        : null) ?? candidateApplications[0] ?? null;

    const applicationId =
      existing?.id ??
      createOrPrepareApplication(
        {
          jobId: canonicalJobId,
          searchProfileId: input.searchProfileId ?? null,
          resumeVersionId: input.resumeVersionId ?? null,
          originalApplyUrl: detail.job.applyUrl ?? detail.job.canonicalUrl ?? null,
        },
        db
      ).id;

    const packet = await bundleApplicationPacketZip(applicationId, {
      resumeVersionId: input.resumeVersionId ?? undefined,
      coverLetterId: input.coverLetterId ?? undefined,
      includePdf: input.includePdf,
      db,
    });

    const safeFilename = packet.filename.replace(/["\r\n]/g, "");
    const encodedFilename = encodeURIComponent(packet.filename);

    return new NextResponse(new Uint8Array(packet.buffer), {
      status: 200,
      headers: {
        "Content-Type": packet.mimeType,
        "Content-Disposition": `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}`,
        "Content-Length": String(packet.buffer.byteLength),
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to export application packet."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

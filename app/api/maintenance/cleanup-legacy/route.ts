import { NextResponse } from "next/server";
import { z } from "zod";
import { checkLocalGet, checkLocalMutation, parseJsonBody } from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import {
  applyLegacyCleanup,
  LegacyCleanupError,
  previewLegacyCleanup,
} from "@/server/services/maintenance-cleanup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CleanupBodySchema = z
  .object({
    searchProfileId: z.string().trim().min(1).max(128).nullable().optional(),
  })
  .strict();

function mapCleanupError(err: unknown): NextResponse {
  if (err instanceof LegacyCleanupError) {
    return NextResponse.json(
      { ok: false, error: { code: err.code, message: err.message } },
      { status: err.status }
    );
  }
  return NextResponse.json(
    {
      ok: false,
      error: {
        code: "LEGACY_CLEANUP_FAILED",
        message:
          err instanceof Error ? err.message : "Legacy cleanup failed.",
      },
    },
    { status: 500 }
  );
}

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;
  try {
    const url = new URL(req.url);
    const searchProfileId = url.searchParams.get("searchProfileId");
    return NextResponse.json({
      ok: true,
      preview: previewLegacyCleanup({
        searchProfileId,
        db: getDb(),
      }),
    });
  } catch (err) {
    return mapCleanupError(err);
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;
  const parsedBody = await parseJsonBody(req, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const input = CleanupBodySchema.parse(parsedBody.data);
    const result = applyLegacyCleanup({
      searchProfileId: input.searchProfileId,
      db: getDb(),
    });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return mapCleanupError(err);
  }
}

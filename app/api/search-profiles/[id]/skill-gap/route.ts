import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import {
  getSkillGapReport,
  SkillGapServiceError,
} from "@/server/services/skill-gap";
import { checkLocalGet } from "../../_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const { id } = await context.params;
    const report = getSkillGapReport(id, getDb());
    return NextResponse.json({ ok: true, ...report });
  } catch (err) {
    if (err instanceof SkillGapServiceError) {
      return NextResponse.json(
        { ok: false, error: { code: err.code, message: err.message } },
        { status: err.status }
      );
    }
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "SKILL_GAP_INTERNAL_ERROR",
          message: "Failed to compute the skill gap report.",
        },
      },
      { status: 500 }
    );
  }
}

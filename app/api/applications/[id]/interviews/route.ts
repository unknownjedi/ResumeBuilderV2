import { NextResponse } from "next/server";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import {
  getApplicationDetail,
  mapMaterialsServiceError,
} from "@/server/services/applications";
import {
  createInterviewRound,
  listInterviewRounds,
  pickNextInterview,
} from "@/server/services/interviews";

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
    const rounds = listInterviewRounds(id, getDb());
    return NextResponse.json({
      ok: true,
      items: rounds,
      interviews: rounds,
      nextInterview: pickNextInterview(rounds),
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to load interview rounds."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const db = getDb();
    const interview = createInterviewRound(id, parsedBody.data, db);
    return NextResponse.json(
      {
        ok: true,
        interview,
        application: getApplicationDetail(id, db),
      },
      { status: 201 }
    );
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to create interview round."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

import { NextResponse } from "next/server";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import {
  deleteInterviewRound,
  getInterviewRound,
  updateInterviewRound,
} from "@/server/services/interviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string; roundId: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const { id, roundId } = await context.params;
    const interview = getInterviewRound(id, roundId, getDb());
    if (!interview) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "INTERVIEW_NOT_FOUND",
            message: `Interview round not found: ${roundId}`,
          },
        },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, interview });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to load interview round."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; roundId: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id, roundId } = await context.params;
    const interview = updateInterviewRound(id, roundId, parsedBody.data, getDb());
    return NextResponse.json({ ok: true, interview });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to update interview round."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string; roundId: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const { id, roundId } = await context.params;
    const deleted = deleteInterviewRound(id, roundId, getDb());
    if (!deleted) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "INTERVIEW_NOT_FOUND",
            message: `Interview round not found: ${roundId}`,
          },
        },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, deleted: true });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to delete interview round."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

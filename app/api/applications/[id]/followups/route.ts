import { NextResponse } from "next/server";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import {
  createApplicationFollowup,
  getApplicationDetail,
  listApplicationFollowups,
  mapMaterialsServiceError,
  updateApplicationFollowup,
} from "@/server/services/applications";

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
    const followups = listApplicationFollowups(id, getDb());
    return NextResponse.json({
      ok: true,
      items: followups,
      followups,
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to list application follow-ups."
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
    const followup = createApplicationFollowup(id, parsedBody.data, getDb());
    return NextResponse.json(
      {
        ok: true,
        followup,
      },
      { status: 201 }
    );
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to create application follow-up."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const followup = updateApplicationFollowup(id, parsedBody.data, getDb());
    const body = parsedBody.data as Record<string, unknown>;
    const applicationNote =
      typeof body.applicationNote === "string"
        ? body.applicationNote.trim()
        : "";
    const application = applicationNote
      ? getApplicationDetail(id, getDb())
      : null;
    return NextResponse.json({
      ok: true,
      followup,
      ...(application ? { application } : {}),
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to update application follow-up."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

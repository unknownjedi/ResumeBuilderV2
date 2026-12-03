import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import {
  UpdateSourceApprovalSchema,
  updateSourceApproval,
} from "@/server/services/sources";
import {
  checkLocalMutation,
  handleSourceError,
  parseJsonBody,
} from "../../_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
    const input = UpdateSourceApprovalSchema.parse(parsedBody.data);
    const source = updateSourceApproval(id, input, getDb());
    return NextResponse.json({ ok: true, source });
  } catch (err) {
    return handleSourceError(err, "Failed to update source approval status.");
  }
}

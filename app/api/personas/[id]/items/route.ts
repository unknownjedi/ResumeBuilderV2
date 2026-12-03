import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import {
  checkLocalMutation,
  handleProfileError,
  parseJsonBody,
} from "@/app/api/profile/_helpers";
import {
  PersonaItemsPutSchema,
  PersonaServiceError,
  putPersonaItems,
} from "@/server/services/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const input = PersonaItemsPutSchema.parse(parsedBody.data);
    const persona = putPersonaItems(id, input, getDb());
    return NextResponse.json({ ok: true, persona, items: persona.items });
  } catch (err) {
    if (err instanceof PersonaServiceError) {
      return NextResponse.json(
        { ok: false, error: { code: err.code, message: err.message } },
        { status: err.status }
      );
    }
    return handleProfileError(err, "Failed to update persona items.");
  }
}

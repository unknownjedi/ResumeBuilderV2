import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import {
  checkLocalGet,
  checkLocalMutation,
  handleProfileError,
  notFoundResponse,
  parseJsonBody,
} from "@/app/api/profile/_helpers";
import {
  deletePersona,
  getPersonaDetail,
  PersonaServiceError,
  PersonaUpdateSchema,
  updatePersona,
} from "@/server/services/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handlePersonaRouteError(err: unknown, fallback: string): NextResponse {
  if (err instanceof PersonaServiceError) {
    return NextResponse.json(
      { ok: false, error: { code: err.code, message: err.message } },
      { status: err.status }
    );
  }
  return handleProfileError(err, fallback);
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const { id } = await context.params;
    const persona = getPersonaDetail(id, getDb());
    if (!persona) {
      return notFoundResponse(`Persona not found: ${id}`);
    }
    return NextResponse.json({ ok: true, persona });
  } catch (err) {
    return handlePersonaRouteError(err, "Failed to load persona.");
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
    const input = PersonaUpdateSchema.parse(parsedBody.data);
    const persona = updatePersona(id, input, getDb());
    return NextResponse.json({ ok: true, persona });
  } catch (err) {
    return handlePersonaRouteError(err, "Failed to update persona.");
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const { id } = await context.params;
    const deleted = deletePersona(id, getDb());
    if (!deleted) {
      return notFoundResponse(`Persona not found: ${id}`);
    }
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return handlePersonaRouteError(err, "Failed to delete persona.");
  }
}

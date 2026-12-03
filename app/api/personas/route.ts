import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import {
  checkLocalGet,
  checkLocalMutation,
  handleProfileError,
  parseJsonBody,
} from "@/app/api/profile/_helpers";
import {
  createPersona,
  listPersonas,
  PersonaCreateSchema,
  PersonaServiceError,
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

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const items = listPersonas(getDb());
    return NextResponse.json({ ok: true, items });
  } catch (err) {
    return handlePersonaRouteError(err, "Failed to list personas.");
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const input = PersonaCreateSchema.parse(parsedBody.data);
    const persona = createPersona(input, getDb());
    return NextResponse.json({ ok: true, persona }, { status: 201 });
  } catch (err) {
    return handlePersonaRouteError(err, "Failed to create persona.");
  }
}

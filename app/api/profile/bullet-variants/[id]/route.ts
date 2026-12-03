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
  BulletVariantUpdateSchema,
  deleteBulletVariant,
  getBulletVariantById,
  PersonaServiceError,
  updateBulletVariant,
} from "@/server/services/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handleVariantRouteError(err: unknown, fallback: string): NextResponse {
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
    const bulletVariant = getBulletVariantById(id, getDb());
    if (!bulletVariant) {
      return notFoundResponse(`Bullet variant not found: ${id}`);
    }
    return NextResponse.json({ ok: true, bulletVariant });
  } catch (err) {
    return handleVariantRouteError(err, "Failed to load bullet variant.");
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
    const input = BulletVariantUpdateSchema.parse(parsedBody.data);
    const bulletVariant = updateBulletVariant(id, input, getDb());
    return NextResponse.json({ ok: true, bulletVariant });
  } catch (err) {
    return handleVariantRouteError(err, "Failed to update bullet variant.");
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
    const deleted = deleteBulletVariant(id, getDb());
    if (!deleted) {
      return notFoundResponse(`Bullet variant not found: ${id}`);
    }
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    return handleVariantRouteError(err, "Failed to delete bullet variant.");
  }
}

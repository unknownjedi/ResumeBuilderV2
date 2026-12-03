import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import {
  checkLocalGet,
  checkLocalMutation,
  handleProfileError,
  parseJsonBody,
} from "@/app/api/profile/_helpers";
import {
  auditMasterBulletStrength,
  BulletVariantCreateSchema,
  BulletVariantParentTypeSchema,
  createBulletVariant,
  listBulletVariants,
  PersonaServiceError,
  PersonaVerificationStatusSchema,
} from "@/server/services/personas";
import { getFullCareerProfile } from "@/server/services/profile";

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

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const url = new URL(req.url);
    const rawParentType = url.searchParams.get("parentType");
    const rawParentId = url.searchParams.get("parentId");
    const rawStatus = url.searchParams.get("verificationStatus");

    const parentType = rawParentType
      ? BulletVariantParentTypeSchema.parse(rawParentType)
      : undefined;
    const parentId = rawParentId?.trim() || undefined;
    const verificationStatus = rawStatus
      ? PersonaVerificationStatusSchema.parse(rawStatus)
      : undefined;

    const db = getDb();
    const items = listBulletVariants(
      { parentType, parentId, verificationStatus },
      db
    );
    const includeAudit = url.searchParams.get("includeAudit") !== "false";
    const audit = includeAudit
      ? auditMasterBulletStrength(getFullCareerProfile(db))
      : undefined;

    return NextResponse.json({
      ok: true,
      items,
      ...(audit ? { audit } : {}),
    });
  } catch (err) {
    return handleVariantRouteError(err, "Failed to list bullet variants.");
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const input = BulletVariantCreateSchema.parse(parsedBody.data);
    const bulletVariant = createBulletVariant(input, getDb());
    return NextResponse.json({ ok: true, bulletVariant }, { status: 201 });
  } catch (err) {
    return handleVariantRouteError(err, "Failed to create bullet variant.");
  }
}

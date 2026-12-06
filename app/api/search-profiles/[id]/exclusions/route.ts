import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getDb } from "@/server/db/client";
import {
  createExclusion,
  ExclusionServiceError,
  listExclusions,
} from "@/server/services/exclusions";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "../../_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handleExclusionError(
  err: unknown,
  fallback = "Exclusion rule operation failed."
): NextResponse {
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: err.issues[0]?.message ?? "Invalid exclusion payload.",
          issues: err.issues,
        },
      },
      { status: 400 }
    );
  }
  if (err instanceof ExclusionServiceError) {
    return NextResponse.json(
      { ok: false, error: { code: err.code, message: err.message } },
      { status: err.status }
    );
  }
  return NextResponse.json(
    {
      ok: false,
      error: { code: "EXCLUSION_INTERNAL_ERROR", message: fallback },
    },
    { status: 500 }
  );
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const { id } = await context.params;
    const items = listExclusions(id, getDb());
    return NextResponse.json({ ok: true, items });
  } catch (err) {
    return handleExclusionError(err, "Failed to list exclusion rules.");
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
    const exclusion = createExclusion(id, parsedBody.data, getDb());
    return NextResponse.json({ ok: true, exclusion }, { status: 201 });
  } catch (err) {
    return handleExclusionError(err, "Failed to create exclusion rule.");
  }
}

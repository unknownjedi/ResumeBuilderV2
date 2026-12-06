import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getDb } from "@/server/db/client";
import {
  deleteExclusion,
  ExclusionServiceError,
  updateExclusion,
} from "@/server/services/exclusions";
import {
  checkLocalMutation,
  parseJsonBody,
} from "../../../_helpers";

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

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; exclusionId: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id, exclusionId } = await context.params;
    const exclusion = updateExclusion(id, exclusionId, parsedBody.data, getDb());
    return NextResponse.json({ ok: true, exclusion });
  } catch (err) {
    return handleExclusionError(err, "Failed to update exclusion rule.");
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string; exclusionId: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const { id, exclusionId } = await context.params;
    const deleted = deleteExclusion(id, exclusionId, getDb());
    if (!deleted) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "EXCLUSION_NOT_FOUND",
            message: `Exclusion rule not found: ${exclusionId}`,
          },
        },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, deleted: true, id: exclusionId });
  } catch (err) {
    return handleExclusionError(err, "Failed to delete exclusion rule.");
  }
}

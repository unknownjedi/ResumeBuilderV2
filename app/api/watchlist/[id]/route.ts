import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import {
  deleteWatchlistEntry,
  updateWatchlistEntry,
  WatchlistServiceError,
} from "@/server/services/watchlist";
import {
  checkLocalMutation,
  parseJsonBody,
} from "../../sources/_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handleWatchlistError(
  err: unknown,
  fallback = "Watchlist operation failed."
): NextResponse {
  if (err instanceof WatchlistServiceError) {
    return NextResponse.json(
      { ok: false, error: { code: err.code, message: err.message } },
      { status: err.status }
    );
  }
  const issues =
    typeof err === "object" && err !== null && "issues" in err
      ? (err as { issues?: unknown }).issues
      : undefined;
  if (Array.isArray(issues)) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message:
            (issues[0] as { message?: string } | undefined)?.message ??
            "Invalid watchlist payload.",
          issues,
        },
      },
      { status: 400 }
    );
  }
  return NextResponse.json(
    { ok: false, error: { code: "WATCHLIST_INTERNAL_ERROR", message: fallback } },
    { status: 500 }
  );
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
    const entry = updateWatchlistEntry(id, parsedBody.data, getDb());
    return NextResponse.json({ ok: true, entry });
  } catch (err) {
    return handleWatchlistError(err, "Failed to update watchlist company.");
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
    const result = deleteWatchlistEntry(id, getDb());
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleWatchlistError(err, "Failed to remove watchlist company.");
  }
}

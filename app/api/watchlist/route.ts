import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getDb } from "@/server/db/client";
import {
  CreateWatchlistSchema,
  createWatchlistEntry,
  listWatchlist,
  WatchlistServiceError,
} from "@/server/services/watchlist";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "../sources/_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function handleWatchlistError(
  err: unknown,
  fallback = "Watchlist operation failed."
): NextResponse {
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: err.issues[0]?.message ?? "Invalid watchlist payload.",
          issues: err.issues,
        },
      },
      { status: 400 }
    );
  }
  if (err instanceof WatchlistServiceError) {
    return NextResponse.json(
      { ok: false, error: { code: err.code, message: err.message } },
      { status: err.status }
    );
  }
  return NextResponse.json(
    { ok: false, error: { code: "WATCHLIST_INTERNAL_ERROR", message: fallback } },
    { status: 500 }
  );
}

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const items = listWatchlist(getDb());
    return NextResponse.json({ ok: true, items });
  } catch (err) {
    return handleWatchlistError(err, "Failed to list watchlist companies.");
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const input = CreateWatchlistSchema.parse(parsedBody.data);
    const entry = createWatchlistEntry(input, getDb());
    return NextResponse.json({ ok: true, entry }, { status: 201 });
  } catch (err) {
    return handleWatchlistError(err, "Failed to add watchlist company.");
  }
}

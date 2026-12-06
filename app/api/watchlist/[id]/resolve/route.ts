import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import {
  resolveWatchlistEntry,
  WatchlistServiceError,
} from "@/server/services/watchlist";
import { checkLocalMutation } from "../../../sources/_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const { id } = await context.params;
    const result = await resolveWatchlistEntry(id, { db: getDb() });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof WatchlistServiceError) {
      return NextResponse.json(
        { ok: false, error: { code: err.code, message: err.message } },
        { status: err.status }
      );
    }
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "WATCHLIST_RESOLVE_FAILED",
          message: "Failed to resolve the company career portal.",
        },
      },
      { status: 500 }
    );
  }
}

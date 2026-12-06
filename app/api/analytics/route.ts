import { NextResponse } from "next/server";
import { checkLocalGet } from "@/app/api/jobs/_helpers";
import { getDb, getSqlite } from "@/server/db/client";
import {
  DEFAULT_WINDOW_DAYS,
  getAnalyticsData,
  MAX_WINDOW_DAYS,
} from "@/server/services/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseDays(raw: string | null): number {
  if (!raw) return DEFAULT_WINDOW_DAYS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_WINDOW_DAYS;
  return Math.min(Math.max(parsed, 1), MAX_WINDOW_DAYS);
}

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const url = new URL(req.url);
    const days = parseDays(url.searchParams.get("days"));
    const searchProfileId =
      url.searchParams.get("searchProfileId")?.trim() || null;

    const analytics = getAnalyticsData({
      days,
      searchProfileId,
      db: getDb(),
      sqlite: getSqlite(),
    });

    return NextResponse.json({ ok: true, analytics });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "ANALYTICS_INTERNAL_ERROR",
          message: "Failed to compute pipeline analytics.",
        },
      },
      { status: 500 }
    );
  }
}

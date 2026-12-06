import { NextResponse } from "next/server";
import { checkLocalMutation } from "@/app/api/jobs/_helpers";
import { getDb, getSqlite } from "@/server/db/client";
import { createWeeklyDigest } from "@/server/services/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const result = createWeeklyDigest({
      db: getDb(),
      sqlite: getSqlite(),
    });
    return NextResponse.json({
      ok: true,
      notification: result.notification,
      counts: result.counts,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "DIGEST_INTERNAL_ERROR",
          message: "Failed to create the weekly digest.",
        },
      },
      { status: 500 }
    );
  }
}

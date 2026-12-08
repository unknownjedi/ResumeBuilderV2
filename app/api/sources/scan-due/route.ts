import { NextResponse } from "next/server";
import { getSqlite } from "@/server/db/client";
import { enqueueAllSourceRuns } from "@/server/services/sources";
import { checkLocalMutation, handleSourceError } from "../_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Called when the app opens. Enqueues only sources whose refresh interval has
 * elapsed so recommendations can pick up newly posted roles without hammering
 * the whole registry on every visit.
 */
export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const result = enqueueAllSourceRuns(getSqlite(), { onlyDue: true });
    return NextResponse.json({ ok: true, ...result }, { status: 202 });
  } catch (err) {
    return handleSourceError(err, "Failed to enqueue due source scans.");
  }
}

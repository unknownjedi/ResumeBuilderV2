import { NextResponse } from "next/server";
import { getDb, getSqlite } from "@/server/db/client";
import { autoResolveDuplicateCandidates } from "@/server/services/jobs";
import { checkLocalMutation, handleJobError } from "../../jobs/_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Resolves every proposed duplicate pair by keeping the latest-created job.
 */
export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const result = autoResolveDuplicateCandidates(getDb(), getSqlite());
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleJobError(err, "Failed to auto-resolve duplicate jobs.");
  }
}

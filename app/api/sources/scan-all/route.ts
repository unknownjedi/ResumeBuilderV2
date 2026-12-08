import { NextResponse } from "next/server";
import { getSqlite } from "@/server/db/client";
import { enqueueAllSourceRuns } from "@/server/services/sources";
import { checkLocalMutation, handleSourceError } from "../_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const result = enqueueAllSourceRuns(getSqlite(), { onlyDue: false });
    return NextResponse.json({ ok: true, ...result }, { status: 202 });
  } catch (err) {
    return handleSourceError(err, "Failed to enqueue source scans.");
  }
}

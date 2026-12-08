import { NextResponse } from "next/server";
import { getDb, getSqlite } from "@/server/db/client";
import { repairSource } from "@/server/services/source-repair";
import { checkLocalMutation, handleSourceError } from "../../_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Runs the TypeScript deep-probe repair pass for one source and persists a
 * refreshed scrape recipe / native ATS mapping when one can be verified.
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const { id } = await context.params;
    const result = await repairSource(id, {
      db: getDb(),
      sqlite: getSqlite(),
      force: true,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleSourceError(err, "Failed to repair job source.");
  }
}

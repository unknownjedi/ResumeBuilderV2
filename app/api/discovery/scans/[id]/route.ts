import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { validateHostAndOrigin } from "@/server/security/host-origin";
import { getDiscoveryScan } from "@/server/services/discovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const hostCheck = validateHostAndOrigin(req);
  if (!hostCheck.ok) {
    return NextResponse.json(
      { ok: false, error: { code: hostCheck.code, message: hostCheck.message } },
      { status: hostCheck.status }
    );
  }

  const { id } = await context.params;
  const scan = getDiscoveryScan(id, getDb());
  if (!scan) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "DISCOVERY_SCAN_NOT_FOUND",
          message: `Discovery scan not found: ${id}`,
        },
      },
      { status: 404 }
    );
  }

  return NextResponse.json({ ok: true, scan });
}

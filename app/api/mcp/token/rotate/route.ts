import { NextResponse } from "next/server";
import { checkLocalMutation } from "@/app/api/jobs/_helpers";
import { rotateMcpToken } from "@/server/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const rotated = rotateMcpToken();
  return NextResponse.json(
    {
      ok: true,
      token: rotated.token,
      tokenPreview: rotated.tokenPreview,
      tokenPathRedacted: rotated.tokenPathRedacted,
      rotatedAt: rotated.rotatedAt,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

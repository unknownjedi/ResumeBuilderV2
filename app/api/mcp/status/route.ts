import { NextResponse } from "next/server";
import { checkLocalGet } from "@/app/api/jobs/_helpers";
import {
  buildMcpStdioSnippet,
  ensureMcpToken,
  getMcpTokenStatus,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
} from "@/server/mcp/server";
import { getSettings } from "@/server/services/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  ensureMcpToken();
  const tokenStatus = getMcpTokenStatus();
  const settings = getSettings();
  const stdioSnippet = buildMcpStdioSnippet();

  return NextResponse.json(
    {
      ok: true,
      status: {
        serverName: MCP_SERVER_NAME,
        serverVersion: MCP_SERVER_VERSION,
        httpEnabled: settings.mcp.httpEnabled,
        httpPort: settings.mcp.httpPort,
        httpEndpoint: `http://127.0.0.1:${settings.mcp.httpPort}/mcp`,
        tokenConfigured: tokenStatus.configured,
        tokenPreview: tokenStatus.tokenPreview,
        tokenPathRedacted: tokenStatus.tokenPathRedacted,
        tokenUpdatedAt: tokenStatus.updatedAt,
        stdioSnippet,
      },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

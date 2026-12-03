import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import { isRestrictedAutomatedSourceUrl } from "@/server/connectors/utils";
import {
  resolveCompanyCareerPortal,
  upsertDiscoveredCompanySource,
} from "@/server/services/sources";
import {
  checkLocalMutation,
  handleSourceError,
  parseJsonBody,
} from "../_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ResolveCompanySchema = z
  .object({
    companyName: z.string().trim().min(1, "companyName is required.").max(200),
    companyUrl: z.union([z.string().trim().max(2048), z.null()]).optional(),
    applyUrl: z.union([z.string().trim().max(2048), z.null()]).optional(),
    hintUrl: z.union([z.string().trim().max(2048), z.null()]).optional(),
    promote: z.boolean().optional(),
  })
  .strict();

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const input = ResolveCompanySchema.parse(parsedBody.data);

    const restrictedUrl = [input.companyUrl, input.applyUrl, input.hintUrl].find(
      (candidate) => candidate && isRestrictedAutomatedSourceUrl(candidate)
    );
    if (restrictedUrl) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "RESTRICTED_SOURCE",
            message:
              "Restricted job portals (LinkedIn/Naukri) cannot be resolved automatically.",
          },
        },
        { status: 403 }
      );
    }

    const resolved = await resolveCompanyCareerPortal({
      companyName: input.companyName,
      companyUrl: input.companyUrl,
      applyUrl: input.applyUrl,
      hintUrl: input.hintUrl,
    });

    if (!resolved) {
      return NextResponse.json({
        ok: true,
        resolved: null,
        promoted: null,
      });
    }

    let promoted = null;
    if (input.promote) {
      promoted = upsertDiscoveredCompanySource({
        resolvedPortal: resolved,
        companyName: input.companyName,
        db: getDb(),
      });
    }

    return NextResponse.json({
      ok: true,
      resolved,
      promoted,
    });
  } catch (err) {
    return handleSourceError(err, "Failed to resolve company career portal.");
  }
}

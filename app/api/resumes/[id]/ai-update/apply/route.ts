import { NextResponse } from "next/server";
import { z } from "zod";
import { checkLocalMutation, parseJsonBody } from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import { applyGroundedAiResumeContent } from "@/server/services/resumes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ApplyAiUpdateSchema = z
  .object({
    structuredContent: z.unknown(),
    templateSettings: z.unknown().optional(),
  })
  .strict();

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const input = ApplyAiUpdateSchema.parse(parsedBody.data);
    const draft = await applyGroundedAiResumeContent(
      id,
      {
        structuredContent: input.structuredContent,
        templateSettings: input.templateSettings,
      },
      getDb()
    );
    return NextResponse.json({ ok: true, draft });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to apply grounded AI update."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

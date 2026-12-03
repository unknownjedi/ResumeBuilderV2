import { NextResponse } from "next/server";
import { z } from "zod";
import { checkLocalMutation, parseJsonBody } from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import { evaluateDraftAts } from "@/server/services/resumes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AtsEvaluateRequestSchema = z
  .object({
    includePdfCheck: z.boolean().optional(),
    passNumber: z.number().int().min(0).max(20).optional(),
  })
  .strict();

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const input = AtsEvaluateRequestSchema.parse(parsedBody.data);
    const result = await evaluateDraftAts(id, {
      includePdfCheck: input.includePdfCheck,
      passNumber: input.passNumber,
      db: getDb(),
    });

    return NextResponse.json({
      ok: true,
      evaluation: result.evaluation,
      draft: result.draft,
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to run ATS evaluation."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

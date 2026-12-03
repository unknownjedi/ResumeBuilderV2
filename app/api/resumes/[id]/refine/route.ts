import { NextResponse } from "next/server";
import { z } from "zod";
import { checkLocalMutation, parseJsonBody } from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import {
  MaterialModeSchema,
  refineDraftById,
} from "@/server/services/resumes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RefineResumeRequestSchema = z
  .object({
    targetThreshold: z.number().min(50).max(95).optional(),
    maxPasses: z.number().int().min(1).max(5).optional(),
    instruction: z.string().trim().max(2000).optional(),
    mode: MaterialModeSchema.optional(),
    includePdfCheck: z.boolean().optional(),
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
    const input = RefineResumeRequestSchema.parse(parsedBody.data);
    const result = await refineDraftById({
      resumeDraftId: id,
      targetThreshold: input.targetThreshold,
      maxPasses: input.maxPasses,
      instruction: input.instruction,
      mode: input.mode,
      includePdfCheck: input.includePdfCheck,
      db: getDb(),
    });

    return NextResponse.json({
      ok: true,
      draft: result.draft,
      evaluations: result.evaluations,
      latestEvaluation: result.latestEvaluation,
      improved: result.improved,
      passesRun: result.passesRun,
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to refine resume draft."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

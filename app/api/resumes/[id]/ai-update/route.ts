import { NextResponse } from "next/server";
import { z } from "zod";
import { checkLocalMutation, parseJsonBody } from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import { AI_UPDATE_SCOPES } from "@/server/services/ats";
import { proposeAiResumeUpdate } from "@/server/services/resumes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AiUpdateRequestSchema = z
  .object({
    scope: z.enum(AI_UPDATE_SCOPES).default("full_resume"),
    targetEntryId: z.string().trim().min(1).max(128).optional(),
    instruction: z.string().trim().min(1).max(2000),
    focusKeywords: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
    apply: z.boolean().optional(),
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
    const input = AiUpdateRequestSchema.parse(parsedBody.data);
    const result = await proposeAiResumeUpdate({
      resumeDraftId: id,
      scope: input.scope,
      targetEntryId: input.targetEntryId,
      instruction: input.instruction,
      focusKeywords: input.focusKeywords,
      apply: input.apply,
      db: getDb(),
    });

    return NextResponse.json({
      ok: true,
      applied: result.applied,
      proposedContent: result.proposedContent,
      diffItems: result.diffItems,
      currentAtsScore: result.currentAtsScore,
      projectedAtsScore: result.projectedAtsScore,
      projectedEvaluation: result.projectedEvaluation,
      factualityPassed: result.factualityPassed,
      rejectionReason: result.rejectionReason,
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to generate resume AI update proposal."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

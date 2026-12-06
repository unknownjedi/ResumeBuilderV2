import { NextResponse } from "next/server";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import {
  applyAnswerBankEntry,
  deleteAnswerBankEntry,
  getAnswerBankEntry,
  updateAnswerBankEntry,
} from "@/server/services/answer-bank";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const { id } = await context.params;
    const entry = getAnswerBankEntry(id, getDb());
    if (!entry) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "ANSWER_BANK_ENTRY_NOT_FOUND",
            message: `Answer bank entry not found: ${id}`,
          },
        },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, entry });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to load answer bank entry."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const entry = updateAnswerBankEntry(id, parsedBody.data, getDb());
    return NextResponse.json({ ok: true, entry });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to update answer bank entry."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

/**
 * Inserts a bank entry into an existing application answer and increments the
 * entry's reuse counter.
 */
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
    const { entry, answer } = applyAnswerBankEntry(
      id,
      parsedBody.data,
      getDb()
    );
    return NextResponse.json({ ok: true, entry, answer });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to insert answer from the answer bank."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const { id } = await context.params;
    const deleted = deleteAnswerBankEntry(id, getDb());
    if (!deleted) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "ANSWER_BANK_ENTRY_NOT_FOUND",
            message: `Answer bank entry not found: ${id}`,
          },
        },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, deleted: true });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to delete answer bank entry."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

import { NextResponse } from "next/server";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import {
  listAnswerBankEntries,
  saveApplicationAnswerToBank,
} from "@/server/services/answer-bank";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const url = new URL(req.url);
    const query = url.searchParams.get("q")?.trim() || undefined;
    const tag = url.searchParams.get("tag")?.trim() || undefined;
    const limitRaw = url.searchParams.get("limit");
    const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
    const items = listAnswerBankEntries(getDb(), {
      query,
      tag,
      limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
    });
    return NextResponse.json({ ok: true, items, entries: items });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to load the answer bank."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { entry, created } = saveApplicationAnswerToBank(
      parsedBody.data,
      getDb()
    );
    return NextResponse.json(
      { ok: true, entry, created },
      { status: created ? 201 : 200 }
    );
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to save answer to the answer bank."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

import { NextResponse } from "next/server";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import {
  getApplicationDetail,
  mapMaterialsServiceError,
} from "@/server/services/applications";
import { compareOffers, createOffer, listOffers } from "@/server/services/offers";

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
    const offers = listOffers(id, getDb());
    return NextResponse.json({
      ok: true,
      items: offers,
      offers,
      comparison: compareOffers(offers),
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(err, "Failed to load offers.");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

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
    const db = getDb();
    const offer = createOffer(id, parsedBody.data, db);
    const offers = listOffers(id, db);
    return NextResponse.json(
      {
        ok: true,
        offer,
        items: offers,
        offers,
        comparison: compareOffers(offers),
        application: getApplicationDetail(id, db),
      },
      { status: 201 }
    );
  } catch (err) {
    const mapped = mapMaterialsServiceError(err, "Failed to create offer.");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

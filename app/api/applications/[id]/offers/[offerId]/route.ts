import { NextResponse } from "next/server";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import {
  compareOffers,
  deleteOffer,
  getOffer,
  listOffers,
  updateOffer,
} from "@/server/services/offers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string; offerId: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const { id, offerId } = await context.params;
    const offer = getOffer(id, offerId, getDb());
    if (!offer) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "OFFER_NOT_FOUND",
            message: `Offer not found: ${offerId}`,
          },
        },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, offer });
  } catch (err) {
    const mapped = mapMaterialsServiceError(err, "Failed to load offer.");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string; offerId: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id, offerId } = await context.params;
    const db = getDb();
    const offer = updateOffer(id, offerId, parsedBody.data, db);
    const offers = listOffers(id, db);
    return NextResponse.json({
      ok: true,
      offer,
      items: offers,
      comparison: compareOffers(offers),
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(err, "Failed to update offer.");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string; offerId: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const { id, offerId } = await context.params;
    const db = getDb();
    const deleted = deleteOffer(id, offerId, db);
    if (!deleted) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "OFFER_NOT_FOUND",
            message: `Offer not found: ${offerId}`,
          },
        },
        { status: 404 }
      );
    }
    const offers = listOffers(id, db);
    return NextResponse.json({
      ok: true,
      deleted: true,
      items: offers,
      comparison: compareOffers(offers),
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(err, "Failed to delete offer.");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

import { NextResponse } from "next/server";
import { checkLocalGet } from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { mapMaterialsServiceError } from "@/server/services/applications";
import {
  buildCalendarIcs,
  CALENDAR_CONTENT_TYPE,
  calendarFileName,
} from "@/server/services/calendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const ics = buildCalendarIcs({ db: getDb() });
    return new NextResponse(ics, {
      status: 200,
      headers: {
        "Content-Type": CALENDAR_CONTENT_TYPE,
        "Content-Disposition": `attachment; filename="${calendarFileName()}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to build pipeline calendar."
    );
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

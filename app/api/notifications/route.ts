import { NextResponse } from "next/server";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb, getSqlite } from "@/server/db/client";
import {
  listNotifications,
  markAllNotificationsRead,
  refreshNotifications,
} from "@/server/services/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const url = new URL(req.url);
    const refresh = url.searchParams.get("refresh");
    if (refresh === "1" || refresh === "true") {
      refreshNotifications({ db: getDb(), sqlite: getSqlite() });
    }

    const result = listNotifications({
      db: getDb(),
      sqlite: getSqlite(),
    });

    return NextResponse.json({
      ok: true,
      notifications: result.notifications,
      unreadCounts: result.unreadCounts,
      unreadTotal: result.unreadTotal,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "NOTIFICATIONS_INTERNAL_ERROR",
          message: "Failed to load notifications.",
        },
      },
      { status: 500 }
    );
  }
}

export async function PATCH(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const result = markAllNotificationsRead({
      db: getDb(),
      sqlite: getSqlite(),
    });
    return NextResponse.json({
      ok: true,
      updated: result.updated,
      unreadCounts: result.unreadCounts,
      unreadTotal: result.unreadTotal,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "NOTIFICATIONS_INTERNAL_ERROR",
          message: "Failed to mark notifications read.",
        },
      },
      { status: 500 }
    );
  }
}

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

function listResponse(): NextResponse {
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
}

/**
 * Read-only notification listing. Anything that mutates notification state
 * (including the `refresh` evaluation) must go through POST so the mutation
 * origin guard applies.
 */
export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    return listResponse();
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

/** Evaluates due notifications (a write) and returns the refreshed list. */
export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;

  try {
    refreshNotifications({ db: getDb(), sqlite: getSqlite() });
    return listResponse();
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "NOTIFICATIONS_INTERNAL_ERROR",
          message: "Failed to refresh notifications.",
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

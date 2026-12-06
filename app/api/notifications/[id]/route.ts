import { NextResponse } from "next/server";
import {
  checkLocalMutation,
  parseJsonBody,
} from "@/app/api/jobs/_helpers";
import { getDb, getSqlite } from "@/server/db/client";
import {
  dismissNotification,
  getUnreadNotificationCounts,
  markNotificationRead,
} from "@/server/services/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function notFound(id: string): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      error: {
        code: "NOTIFICATION_NOT_FOUND",
        message: `Notification not found: ${id}`,
      },
    },
    { status: 404 }
  );
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const notification = markNotificationRead(id, {
      db: getDb(),
      sqlite: getSqlite(),
    });
    if (!notification) return notFound(id);

    const counts = getUnreadNotificationCounts({
      db: getDb(),
      sqlite: getSqlite(),
    });
    return NextResponse.json({
      ok: true,
      notification,
      unreadCounts: counts.unreadCounts,
      unreadTotal: counts.unreadTotal,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "NOTIFICATIONS_INTERNAL_ERROR",
          message: "Failed to update notification.",
        },
      },
      { status: 500 }
    );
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
    const notification = dismissNotification(id, {
      db: getDb(),
      sqlite: getSqlite(),
    });
    if (!notification) return notFound(id);

    const counts = getUnreadNotificationCounts({
      db: getDb(),
      sqlite: getSqlite(),
    });
    return NextResponse.json({
      ok: true,
      notification,
      unreadCounts: counts.unreadCounts,
      unreadTotal: counts.unreadTotal,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "NOTIFICATIONS_INTERNAL_ERROR",
          message: "Failed to dismiss notification.",
        },
      },
      { status: 500 }
    );
  }
}

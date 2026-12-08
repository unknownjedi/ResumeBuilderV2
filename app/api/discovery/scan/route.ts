import { NextResponse } from "next/server";
import { ZodError } from "zod";
import {
  bodyTooLargeResponse,
  isRequestBodyTooLarge,
  readBodyText,
} from "@/app/api/_request-body";
import { getDb, getSqlite } from "@/server/db/client";
import { guardMutation, validateHostAndOrigin } from "@/server/security/host-origin";
import {
  DiscoveryServiceError,
  StartDiscoveryScanSchema,
  enqueueDiscoveryScan,
  listDiscoveryScans,
} from "@/server/services/discovery";
import { serializeTaskForApi } from "@/server/services/tasks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<NextResponse> {
  const hostCheck = validateHostAndOrigin(req);
  if (!hostCheck.ok) {
    return NextResponse.json(
      { ok: false, error: { code: hostCheck.code, message: hostCheck.message } },
      { status: hostCheck.status }
    );
  }

  const url = new URL(req.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? "10");
  const limit = Number.isFinite(rawLimit) ? rawLimit : 10;
  const items = listDiscoveryScans(limit, getDb());
  return NextResponse.json({ ok: true, items });
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutation(req);
  if (blocked) return blocked;

  const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
  let rawText = "";
  try {
    rawText = await readBodyText(req, MAX_JSON_BODY_BYTES);
  } catch (err) {
    if (isRequestBodyTooLarge(err)) {
      return bodyTooLargeResponse(MAX_JSON_BODY_BYTES);
    }
    return NextResponse.json(
      {
        ok: false,
        error: { code: "INVALID_JSON", message: "Unable to read request body." },
      },
      { status: 400 }
    );
  }

  let parsedBody: unknown = {};
  if (rawText.trim().length > 0) {
    try {
      parsedBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error: { code: "INVALID_JSON", message: "Request body must be valid JSON." },
        },
        { status: 400 }
      );
    }
  }

  try {
    const input = StartDiscoveryScanSchema.parse(parsedBody);
    const enqueued = enqueueDiscoveryScan(getSqlite(), input);

    return NextResponse.json(
      {
        ok: true,
        scanId: enqueued.scan.id,
        taskId: enqueued.taskId,
        deduplicated: enqueued.deduplicated,
        scan: enqueued.scan,
        task: serializeTaskForApi(enqueued.task),
      },
      { status: 202 }
    );
  } catch (err) {
    if (err instanceof ZodError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "VALIDATION_ERROR",
            message: err.issues[0]?.message ?? "Invalid discovery scan payload.",
            issues: err.issues,
          },
        },
        { status: 400 }
      );
    }
    if (err instanceof DiscoveryServiceError) {
      return NextResponse.json(
        { ok: false, error: { code: err.code, message: err.message } },
        { status: err.status }
      );
    }
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "DISCOVERY_INTERNAL_ERROR",
          message: "Failed to enqueue discovery scan.",
        },
      },
      { status: 500 }
    );
  }
}

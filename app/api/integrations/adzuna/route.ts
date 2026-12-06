import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getDb } from "@/server/db/client";
import {
  clearAdzunaCredentials,
  getAdzunaCredentialStatus,
  IntegrationCredentialError,
  saveAdzunaCredentials,
  testAdzunaCredentials,
} from "@/server/services/integration-credentials";
import {
  checkLocalGet,
  checkLocalMutation,
  parseJsonBody,
} from "../../sources/_helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function handleIntegrationError(
  err: unknown,
  fallback = "Adzuna integration operation failed."
): NextResponse {
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: err.issues[0]?.message ?? "Invalid Adzuna configuration.",
          issues: err.issues,
        },
      },
      { status: 400 }
    );
  }
  if (err instanceof IntegrationCredentialError) {
    return NextResponse.json(
      { ok: false, error: { code: err.code, message: err.message } },
      { status: err.status }
    );
  }
  return NextResponse.json(
    {
      ok: false,
      error: { code: "ADZUNA_INTERNAL_ERROR", message: fallback },
    },
    { status: 500 }
  );
}

export async function GET(req: Request): Promise<NextResponse> {
  const blocked = checkLocalGet(req);
  if (blocked) return blocked;

  try {
    const status = getAdzunaCredentialStatus(getDb());
    return NextResponse.json({ ok: true, status });
  } catch (err) {
    return handleIntegrationError(err, "Failed to load Adzuna status.");
  }
}

export async function PUT(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req);
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const db = getDb();
    // Save + validate: a tiny live probe prevents storing a broken key.
    const validation = await testAdzunaCredentials({
      db,
      override: parsedBody.data,
    });
    const status = saveAdzunaCredentials(parsedBody.data, db);
    return NextResponse.json({ ok: true, status, validation });
  } catch (err) {
    return handleIntegrationError(err, "Failed to save Adzuna credentials.");
  }
}

export async function DELETE(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  try {
    const cleared = clearAdzunaCredentials(getDb());
    return NextResponse.json({
      ok: true,
      cleared,
      status: getAdzunaCredentialStatus(getDb()),
    });
  } catch (err) {
    return handleIntegrationError(err, "Failed to clear Adzuna credentials.");
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;

  const body = parsedBody.data;
  const override =
    body && typeof body === "object" && !Array.isArray(body) &&
    Object.keys(body as Record<string, unknown>).length > 0
      ? body
      : undefined;

  try {
    const result = await testAdzunaCredentials({
      db: getDb(),
      override,
    });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return handleIntegrationError(err, "Adzuna connectivity test failed.");
  }
}

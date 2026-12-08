import { NextResponse } from "next/server";
import { checkLocalMutation } from "../_helpers";
import { importSourcesFromCsv } from "@/server/services/source-csv-import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export async function POST(req: Request): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "INVALID_FORM",
          message: "Upload a CSV file using multipart/form-data.",
        },
      },
      { status: 400 }
    );
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "FILE_REQUIRED",
          message: "A CSV file is required.",
        },
      },
      { status: 400 }
    );
  }
  if (!file.name.toLowerCase().endsWith(".csv")) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "INVALID_FILE_TYPE",
          message: "Upload a .csv file.",
        },
      },
      { status: 400 }
    );
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "FILE_TOO_LARGE",
          message: "CSV must be 10 MB or smaller.",
        },
      },
      { status: 400 }
    );
  }

  try {
    const csvText = await file.text();
    const enabled = form.get("enabled") !== "false";
    const summary = importSourcesFromCsv(csvText, { enabled });
    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "CSV_IMPORT_FAILED",
          message:
            err instanceof Error ? err.message : "Failed to import CSV sources.",
        },
      },
      { status: 400 }
    );
  }
}

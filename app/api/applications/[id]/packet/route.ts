import { NextResponse } from "next/server";
import { checkLocalMutation, parseJsonBody } from "@/app/api/jobs/_helpers";
import { getDb } from "@/server/db/client";
import { PdfBrowserMissingError } from "@/server/documents/resume-renderer";
import {
  buildPacketContentDisposition,
  bundleApplicationPacketZip,
  BundleApplicationPacketSchema,
  mapMaterialsServiceError,
  toHeaderSafeAscii,
} from "@/server/services/applications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const blocked = checkLocalMutation(req);
  if (blocked) return blocked;

  const parsedBody = await parseJsonBody(req, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;

  try {
    const { id } = await context.params;
    const input = BundleApplicationPacketSchema.parse(parsedBody.data);
    const packet = await bundleApplicationPacketZip(id, {
      resumeVersionId: input.resumeVersionId,
      coverLetterId: input.coverLetterId,
      includePdf: input.includePdf,
      db: getDb(),
    });

    return new NextResponse(Uint8Array.from(packet.buffer), {
      status: 200,
      headers: {
        "Content-Type": packet.mimeType,
        "Content-Disposition": buildPacketContentDisposition(
          packet.filename,
          packet.filenameUtf8
        ),
        "Content-Length": String(packet.buffer.byteLength),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Packet-Files": JSON.stringify(
          packet.includedFiles.map(toHeaderSafeAscii)
        ),
      },
    });
  } catch (err) {
    const mapped = mapMaterialsServiceError(
      err,
      "Failed to bundle application packet."
    );
    if (err instanceof PdfBrowserMissingError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            ...mapped.body.error,
            installCommand: err.installCommand,
          },
        },
        { status: mapped.status }
      );
    }
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

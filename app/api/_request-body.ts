import { NextResponse } from "next/server";

export class RequestBodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds the ${maxBytes} byte limit.`);
    this.name = "RequestBodyTooLargeError";
  }
}

export function isRequestBodyTooLarge(err: unknown): boolean {
  return err instanceof RequestBodyTooLargeError;
}

export function bodyTooLargeResponse(maxBytes: number): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: `Request body exceeds the ${maxBytes} byte limit.`,
      },
    },
    { status: 413 }
  );
}

/**
 * Reads a request body while enforcing a hard byte limit. `Content-Length` is
 * checked first; chunked requests are capped while streaming so an oversized
 * body is never buffered fully in memory.
 */
export async function readBodyBytes(
  req: Request,
  maxBytes: number
): Promise<Uint8Array> {
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new RequestBodyTooLargeError(maxBytes);
    }
  }

  if (!req.body) {
    return new Uint8Array(0);
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new RequestBodyTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream may already be cancelled/closed.
    }
  }

  if (chunks.length === 1) {
    return chunks[0];
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function readBodyText(
  req: Request,
  maxBytes: number
): Promise<string> {
  const bytes = await readBodyBytes(req, maxBytes);
  return new TextDecoder().decode(bytes);
}

export async function readBodyFormData(
  req: Request,
  maxBytes: number
): Promise<FormData> {
  const bytes = await readBodyBytes(req, maxBytes);
  const contentType = req.headers.get("content-type") ?? "";
  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
  return new Response(body, {
    headers: { "content-type": contentType },
  }).formData();
}

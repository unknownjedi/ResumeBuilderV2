import { describe, expect, it, vi } from "vitest";

const pdfMocks = vi.hoisted(() => ({
  destroy: vi.fn(async () => undefined),
  getDocument: vi.fn(() => ({
    promise: Promise.reject(new Error("invalid pdf payload")),
    destroy: pdfMocks.destroy,
  })),
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: pdfMocks.getDocument,
}));

import { extractPdfPreviewSummary } from "@/server/documents/preview-cache";
import { redactString, redactValue } from "@/server/security/redaction";

describe("BUG-104 query-secret redaction", () => {
  it("redacts secrets passed as common query parameter names", () => {
    const secrets: Record<string, string> = {
      api_key: "key-one-123",
      apikey: "key-two-456",
      token: "token-three-789",
      access_token: "access-four-000",
      refresh_token: "refresh-five-111",
      id_token: "id-six-222",
      key: "bare-key-333",
      secret: "secret-seven-444",
      password: "password-eight-555",
      passwd: "passwd-nine-666",
      sig: "sig-ten-777",
      signature: "signature-eleven-888",
      auth: "auth-twelve-999",
      authorization: "authorization-thirteen-000",
    };

    const query = Object.entries(secrets)
      .map(([name, value]) => `${name}=${value}`)
      .join("&");
    const redacted = redactString(`GET https://api.example.com/jobs?${query}`);

    expect(redacted).toContain("https://api.example.com/jobs?");
    for (const value of Object.values(secrets)) {
      expect(redacted).not.toContain(value);
    }
    expect(redacted).toContain("api_key=[REDACTED]");
    expect(redacted).toContain("apikey=[REDACTED]");
    expect(redacted).toContain("signature=[REDACTED]");
  });

  it("does not over-redact parameters that merely start with a sensitive prefix", () => {
    const redacted = redactString(
      "https://api.example.com/jobs?sig_algo=sha256&keyboard=us&authentication=basic"
    );
    expect(redacted).toContain("sig_algo=sha256");
    expect(redacted).toContain("keyboard=us");
    expect(redacted).toContain("authentication=basic");
  });

  it("redacts query-string secrets nested inside structured payloads", () => {
    const redacted = redactValue({
      url: "https://api.example.com/x?apikey=super-secret&sig=abc123",
      ok: true,
    }) as Record<string, unknown>;
    expect(redacted.url).not.toContain("super-secret");
    expect(redacted.url).not.toContain("abc123");
    expect(redacted.ok).toBe(true);
  });
});

describe("BUG-099 pdf.js loading-task cleanup", () => {
  it("destroys the pdf.js loading task when parsing fails", async () => {
    pdfMocks.destroy.mockClear();

    await expect(
      extractPdfPreviewSummary(Buffer.from("not-a-real-pdf"))
    ).rejects.toThrow("invalid pdf payload");

    expect(pdfMocks.getDocument).toHaveBeenCalledTimes(1);
    expect(pdfMocks.destroy).toHaveBeenCalledTimes(1);
  });
});

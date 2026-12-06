import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  AdzunaCredentialsSchema,
  fetchAdzunaSearch,
  normalizeAdzunaCountry,
  type AdzunaCredentials,
} from "../connectors/adzuna";
import { ConnectorError } from "../connectors/types";
import { getDb, type AppDatabase } from "../db/client";
import { integrationCredentials } from "../db/schema/ops";
import type { DnsLookupFn } from "../security/ssrf";

export class IntegrationCredentialError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "IntegrationCredentialError";
    this.code = code;
    this.status = status;
  }
}

export const ADZUNA_INTEGRATION_ID = "adzuna";

export const AdzunaConfigSaveSchema = z
  .object({
    appId: z.string().trim().min(1, "Adzuna app ID is required.").max(200),
    appKey: z.string().trim().min(1, "Adzuna app key is required.").max(200),
    country: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z]{2}$/, "Country must be a two-letter code.")
      .optional()
      .default("in"),
  })
  .strict();

export type AdzunaConfigSaveInput = z.input<typeof AdzunaConfigSaveSchema>;

export interface AdzunaCredentialStatus {
  id: typeof ADZUNA_INTEGRATION_ID;
  configured: boolean;
  appIdMasked: string | null;
  appKeyMasked: string | null;
  country: string;
  updatedAt: string | null;
}

export interface IntegrationCredentialRecord {
  id: string;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

function maskSecret(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value.length <= 4) return "••••";
  return `••••${value.slice(-4)}`;
}

function parseConfigJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function getIntegrationCredential(
  id: string,
  db: AppDatabase = getDb()
): IntegrationCredentialRecord | null {
  const row = db
    .select()
    .from(integrationCredentials)
    .where(eq(integrationCredentials.id, id))
    .get();
  if (!row) return null;
  return {
    id: row.id,
    config: parseConfigJson(row.configJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function saveIntegrationCredential(
  id: string,
  config: Record<string, unknown>,
  db: AppDatabase = getDb()
): IntegrationCredentialRecord {
  const nowIso = new Date().toISOString();
  const existing = db
    .select()
    .from(integrationCredentials)
    .where(eq(integrationCredentials.id, id))
    .get();

  if (existing) {
    db.update(integrationCredentials)
      .set({ configJson: JSON.stringify(config), updatedAt: nowIso })
      .where(eq(integrationCredentials.id, id))
      .run();
  } else {
    db.insert(integrationCredentials)
      .values({
        id,
        configJson: JSON.stringify(config),
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
  }

  const record = getIntegrationCredential(id, db);
  if (!record) {
    throw new IntegrationCredentialError(
      "CREDENTIAL_SAVE_FAILED",
      500,
      "Failed to persist integration credentials."
    );
  }
  return record;
}

export function clearIntegrationCredential(
  id: string,
  db: AppDatabase = getDb()
): boolean {
  const existing = db
    .select({ id: integrationCredentials.id })
    .from(integrationCredentials)
    .where(eq(integrationCredentials.id, id))
    .get();
  if (!existing) return false;
  db.delete(integrationCredentials)
    .where(eq(integrationCredentials.id, id))
    .run();
  return true;
}

/**
 * Reads and validates stored Adzuna credentials. Returns null when Adzuna has
 * not been configured. Never expose these values to the client.
 */
export function getAdzunaCredentials(
  db: AppDatabase = getDb()
): AdzunaCredentials | null {
  const record = getIntegrationCredential(ADZUNA_INTEGRATION_ID, db);
  if (!record) return null;
  const parsed = AdzunaCredentialsSchema.safeParse({
    appId: record.config.appId,
    appKey: record.config.appKey,
    country: record.config.country,
  });
  if (!parsed.success) return null;
  return parsed.data;
}

export function getAdzunaCredentialStatus(
  db: AppDatabase = getDb()
): AdzunaCredentialStatus {
  const record = getIntegrationCredential(ADZUNA_INTEGRATION_ID, db);
  const credentials = getAdzunaCredentials(db);
  return {
    id: ADZUNA_INTEGRATION_ID,
    configured: Boolean(credentials),
    appIdMasked: maskSecret(
      typeof record?.config.appId === "string" ? record.config.appId : null
    ),
    appKeyMasked: maskSecret(
      typeof record?.config.appKey === "string" ? record.config.appKey : null
    ),
    country: normalizeAdzunaCountry(record?.config.country),
    updatedAt: record?.updatedAt ?? null,
  };
}

export function saveAdzunaCredentials(
  rawInput: unknown,
  db: AppDatabase = getDb()
): AdzunaCredentialStatus {
  const input = AdzunaConfigSaveSchema.parse(rawInput);
  saveIntegrationCredential(
    ADZUNA_INTEGRATION_ID,
    {
      appId: input.appId.trim(),
      appKey: input.appKey.trim(),
      country: normalizeAdzunaCountry(input.country),
    },
    db
  );
  return getAdzunaCredentialStatus(db);
}

export function clearAdzunaCredentials(db: AppDatabase = getDb()): boolean {
  return clearIntegrationCredential(ADZUNA_INTEGRATION_ID, db);
}

export interface AdzunaTestResult {
  ok: boolean;
  message: string;
  sampleCount: number;
  country: string;
}

/**
 * Performs a tiny live Adzuna request. Accepts an optional override (used before
 * saving credentials) and otherwise uses the stored credentials.
 */
export async function testAdzunaCredentials(
  options: {
    db?: AppDatabase;
    override?: unknown;
    fetchImpl?: typeof fetch;
    lookup?: DnsLookupFn;
    timeoutMs?: number;
  } = {}
): Promise<AdzunaTestResult> {
  const db = options.db ?? getDb();
  let credentials: AdzunaCredentials | null = null;

  if (options.override !== undefined && options.override !== null) {
    const parsed = AdzunaConfigSaveSchema.safeParse(options.override);
    if (!parsed.success) {
      throw new IntegrationCredentialError(
        "INVALID_ADZUNA_CONFIG",
        400,
        parsed.error.issues[0]?.message ?? "Invalid Adzuna configuration."
      );
    }
    credentials = {
      appId: parsed.data.appId.trim(),
      appKey: parsed.data.appKey.trim(),
      country: normalizeAdzunaCountry(parsed.data.country),
    };
  } else {
    credentials = getAdzunaCredentials(db);
  }

  if (!credentials) {
    throw new IntegrationCredentialError(
      "ADZUNA_NOT_CONFIGURED",
      400,
      "Adzuna is not configured. Add a free API app ID and key first."
    );
  }

  try {
    const result = await fetchAdzunaSearch(credentials, {
      resultsPerPage: 1,
      fetchImpl: options.fetchImpl,
      lookup: options.lookup,
      timeoutMs: options.timeoutMs ?? 10_000,
    });
    return {
      ok: true,
      message:
        result.count > 0
          ? `Adzuna responded successfully with a live sample (${result.count} job${result.count === 1 ? "" : "s"}).`
          : "Adzuna credentials are valid, but the probe query returned no jobs.",
      sampleCount: result.count,
      country: normalizeAdzunaCountry(credentials.country),
    };
  } catch (err) {
    if (err instanceof ConnectorError) {
      throw new IntegrationCredentialError(err.code, 400, err.message);
    }
    throw err;
  }
}

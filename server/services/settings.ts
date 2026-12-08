import { eq } from "drizzle-orm";
import { z, ZodError } from "zod";
import {
  tokenizeArgsTemplate,
  validateExecutableCommand,
} from "../ai/providers/cli-provider";
import {
  AiConfigSchema,
  AiProviderError,
  AiProviderTypeSchema,
  type AiConfig,
} from "../ai/types";
import { getDb, type AppDatabase } from "../db/client";
import { appSettings } from "../db/schema/system";

const SETTINGS_SCHEMA_VERSION = 2;
const SETTINGS_KEY_APP = "app_settings_v1";

export const AtsWeightsSchema = z.object({
  requiredSkillsLexical: z.number().min(0).max(100).default(35),
  semanticAndSeniorityFit: z.number().min(0).max(100).default(30),
  preferredSkills: z.number().min(0).max(100).default(15),
  pdfParseIntegrity: z.number().min(0).max(100).default(10),
  engineeringQualityRubric: z.number().min(0).max(100).default(10),
});

export const AtsSettingsSchema = z.object({
  threshold: z.number().min(50).max(95).default(78),
  maxRefinementPasses: z.number().int().min(1).max(5).default(3),
  minImprovementDelta: z.number().min(1).max(10).default(2),
  autoRefineOnTailor: z.boolean().default(true),
  weights: AtsWeightsSchema.prefault({}),
  enableLocalEmbeddings: z.boolean().default(true),
  localEmbeddingModelDownloaded: z.boolean().default(false),
  enableHiringAgentRubric: z.boolean().default(true),
  hiringAgentCommand: z.string().trim().max(512).default(""),
});

export const DiscoverySettingsSchema = z.object({
  defaultRegion: z.string().trim().min(1).max(120).default("India + Remote"),
  defaultWorkplaceTypes: z
    .array(z.enum(["remote", "hybrid", "onsite", "unspecified"]))
    .min(1)
    .default(["remote", "hybrid", "onsite"]),
  promotionMode: z
    .enum(["auto_enable", "review_queue"])
    .default("auto_enable"),
  defaultIntervalMinutes: z.number().int().min(15).max(43_200).default(1440),
  maxNewSourcesPerScan: z.number().int().min(1).max(50).default(15),
  maxAutoSourcesTotal: z.number().int().min(1).max(500).default(100),
  autoDisableAfterFailures: z.number().int().min(1).max(20).default(5),
  resolveOriginalCareerPage: z.boolean().default(true),
});

export const McpSettingsSchema = z.object({
  httpEnabled: z.boolean().default(false),
  httpPort: z.number().int().min(1024).max(65535).default(3105),
});

export const FollowupSettingsSchema = z.object({
  appliedStaleDays: z.number().int().min(1).max(90).default(7),
  readyStaleDays: z.number().int().min(1).max(90).default(3),
});

export const AppSettingsSchema = z.object({
  ai: AiConfigSchema,
  autoAnalyzeJobs: z.boolean().default(false),
  defaultPaperSize: z.enum(["A4", "Letter"]).default("A4"),
  scheduledBackupsEnabled: z.boolean().default(false),
  backupRetentionCount: z.number().int().min(1).max(100).default(10),
  ats: AtsSettingsSchema.prefault({}),
  discovery: DiscoverySettingsSchema.prefault({}),
  mcp: McpSettingsSchema.prefault({}),
  followup: FollowupSettingsSchema.prefault({}),
});

export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const AiConfigPatchSchema = z
  .object({
    provider: AiProviderTypeSchema.optional(),
    cliCommand: z.string().trim().max(256).optional(),
    cliArgsTemplate: z.string().trim().max(1024).optional(),
    model: z.string().trim().max(128).optional(),
    baseUrl: z.string().trim().max(512).optional(),
    temperature: z.number().min(0).max(2).optional(),
    timeoutMs: z.number().int().min(5_000).max(600_000).optional(),
    dataSharingAccepted: z.boolean().optional(),
    dailyAnalysisCap: z.number().int().min(1).max(500).optional(),
    actionAnalysisCap: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const AtsWeightsPatchSchema = z
  .object({
    requiredSkillsLexical: z.number().min(0).max(100).optional(),
    semanticAndSeniorityFit: z.number().min(0).max(100).optional(),
    preferredSkills: z.number().min(0).max(100).optional(),
    pdfParseIntegrity: z.number().min(0).max(100).optional(),
    engineeringQualityRubric: z.number().min(0).max(100).optional(),
  })
  .strict();

export const AtsSettingsPatchSchema = z
  .object({
    threshold: z.number().min(50).max(95).optional(),
    maxRefinementPasses: z.number().int().min(1).max(5).optional(),
    minImprovementDelta: z.number().min(1).max(10).optional(),
    autoRefineOnTailor: z.boolean().optional(),
    weights: AtsWeightsPatchSchema.optional(),
    enableLocalEmbeddings: z.boolean().optional(),
    localEmbeddingModelDownloaded: z.boolean().optional(),
    enableHiringAgentRubric: z.boolean().optional(),
    hiringAgentCommand: z.string().trim().max(512).optional(),
  })
  .strict();

export const DiscoverySettingsPatchSchema = z
  .object({
    defaultRegion: z.string().trim().min(1).max(120).optional(),
    defaultWorkplaceTypes: z
      .array(z.enum(["remote", "hybrid", "onsite", "unspecified"]))
      .min(1)
      .optional(),
    promotionMode: z.enum(["auto_enable", "review_queue"]).optional(),
    defaultIntervalMinutes: z.number().int().min(15).max(43_200).optional(),
    maxNewSourcesPerScan: z.number().int().min(1).max(50).optional(),
    maxAutoSourcesTotal: z.number().int().min(1).max(500).optional(),
    autoDisableAfterFailures: z.number().int().min(1).max(20).optional(),
    resolveOriginalCareerPage: z.boolean().optional(),
  })
  .strict();

export const McpSettingsPatchSchema = z
  .object({
    httpEnabled: z.boolean().optional(),
    httpPort: z.number().int().min(1024).max(65535).optional(),
  })
  .strict();

export const FollowupSettingsPatchSchema = z
  .object({
    appliedStaleDays: z.number().int().min(1).max(90).optional(),
    readyStaleDays: z.number().int().min(1).max(90).optional(),
  })
  .strict();

export const AppSettingsPatchSchema = z
  .object({
    ai: AiConfigPatchSchema.optional(),
    autoAnalyzeJobs: z.boolean().optional(),
    defaultPaperSize: z.enum(["A4", "Letter"]).optional(),
    scheduledBackupsEnabled: z.boolean().optional(),
    backupRetentionCount: z.number().int().min(1).max(100).optional(),
    ats: AtsSettingsPatchSchema.optional(),
    discovery: DiscoverySettingsPatchSchema.optional(),
    mcp: McpSettingsPatchSchema.optional(),
    followup: FollowupSettingsPatchSchema.optional(),
  })
  .strict();

export type AppSettingsPatch = z.infer<typeof AppSettingsPatchSchema>;

export interface AppSettingsRecord extends AppSettings {
  schemaVersion: number;
  updatedAt: string | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function describeZodError(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

/**
 * Validates a persisted settings section independently. A single corrupt field
 * (e.g. an out-of-range interval written by an older build) must not discard
 * the rest of the section or the rest of the user's settings, so invalid keys
 * are logged and replaced with their defaults one by one.
 */
function mergeValidSection<T>(
  label: string,
  schema: z.ZodType<T>,
  defaults: T,
  raw: Record<string, unknown>
): T {
  const candidate = schema.safeParse({ ...defaults, ...raw });
  if (candidate.success) return candidate.data;

  console.warn(
    `[settings] Ignoring invalid persisted ${label} settings: ${describeZodError(candidate.error)}`
  );

  let current = defaults;
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.prototype.hasOwnProperty.call(defaults, key)) continue;
    const attempt = schema.safeParse({ ...current, [key]: value });
    if (attempt.success) {
      current = attempt.data;
      continue;
    }
    const message =
      attempt.error.issues
        .filter((issue) => issue.path[0] === key)
        .map((issue) => issue.message)
        .join("; ") || "invalid value";
    console.warn(
      `[settings] Ignoring invalid persisted field "${label}.${key}": ${message}`
    );
  }
  return current;
}


/**
 * Resolves first-run AI defaults from environment variables (non-secret values only).
 */
export function getDefaultAiConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): AiConfig {
  const rawProvider = env.AI_PROVIDER?.trim();
  const parsedProvider = AiProviderTypeSchema.safeParse(rawProvider);

  return AiConfigSchema.parse({
    provider: parsedProvider.success ? parsedProvider.data : "none",
    cliCommand: env.AI_CLI_COMMAND?.trim() ?? "",
    cliArgsTemplate: env.AI_CLI_ARGS_TEMPLATE?.trim() ?? "",
    model: env.AI_MODEL?.trim() ?? "",
    baseUrl: env.AI_BASE_URL?.trim() ?? "",
  });
}

export function getDefaultAppSettings(
  env: NodeJS.ProcessEnv = process.env
): AppSettings {
  return AppSettingsSchema.parse({
    ai: getDefaultAiConfigFromEnv(env),
    autoAnalyzeJobs: false,
    defaultPaperSize: "A4",
    scheduledBackupsEnabled: false,
    backupRetentionCount: 10,
  });
}

/**
 * Reads effective non-secret application settings, merging env defaults with
 * persisted overrides in `app_settings`.
 */
export function getSettings(db: AppDatabase = getDb()): AppSettingsRecord {
  const defaults = getDefaultAppSettings();
  const row = db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, SETTINGS_KEY_APP))
    .get();

  if (!row) {
    return {
      ...defaults,
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      updatedAt: null,
    };
  }

  let parsedJson: unknown = {};
  try {
    parsedJson = JSON.parse(row.valueJson);
  } catch {
    parsedJson = {};
  }

  const raw = asRecord(parsedJson);
  const rawAi = asRecord(raw.ai);
  const rawAts = asRecord(raw.ats);
  const rawAtsWeights = asRecord(rawAts.weights);
  const rawDiscovery = asRecord(raw.discovery);
  const rawMcp = asRecord(raw.mcp);
  const rawFollowup = asRecord(raw.followup);

  // Validate each section independently. A malformed persisted value in one
  // section must not discard every other valid persisted setting.
  const ai = mergeValidSection("ai", AiConfigSchema, defaults.ai, rawAi);
  const atsWeights = mergeValidSection(
    "ats.weights",
    AtsWeightsSchema,
    defaults.ats.weights,
    rawAtsWeights
  );
  const rawAtsFields = { ...rawAts };
  delete rawAtsFields.weights;
  const ats = mergeValidSection(
    "ats",
    AtsSettingsSchema,
    { ...defaults.ats, weights: atsWeights },
    rawAtsFields
  );
  const discovery = mergeValidSection(
    "discovery",
    DiscoverySettingsSchema,
    defaults.discovery,
    rawDiscovery
  );
  const mcp = mergeValidSection("mcp", McpSettingsSchema, defaults.mcp, rawMcp);
  const followup = mergeValidSection(
    "followup",
    FollowupSettingsSchema,
    defaults.followup,
    rawFollowup
  );

  const readBoolean = (label: string, value: unknown, fallback: boolean) => {
    if (value === undefined) return fallback;
    if (typeof value === "boolean") return value;
    console.warn(
      `[settings] Ignoring invalid persisted field "${label}": expected a boolean.`
    );
    return fallback;
  };

  const readNumber = (
    label: string,
    value: unknown,
    schema: z.ZodType<number>,
    fallback: number
  ) => {
    if (value === undefined) return fallback;
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    console.warn(
      `[settings] Ignoring invalid persisted field "${label}"${
        parsed.error.issues[0]?.message
          ? `: ${parsed.error.issues[0].message}`
          : ""
      }.`
    );
    return fallback;
  };

  const defaultPaperSize =
    raw.defaultPaperSize === undefined
      ? defaults.defaultPaperSize
      : raw.defaultPaperSize === "Letter" || raw.defaultPaperSize === "A4"
        ? raw.defaultPaperSize
        : (() => {
            console.warn(
              '[settings] Ignoring invalid persisted field "defaultPaperSize": expected "A4" or "Letter".'
            );
            return defaults.defaultPaperSize;
          })();

  return {
    ai,
    autoAnalyzeJobs: readBoolean(
      "autoAnalyzeJobs",
      raw.autoAnalyzeJobs,
      defaults.autoAnalyzeJobs
    ),
    defaultPaperSize,
    scheduledBackupsEnabled: readBoolean(
      "scheduledBackupsEnabled",
      raw.scheduledBackupsEnabled,
      defaults.scheduledBackupsEnabled
    ),
    backupRetentionCount: readNumber(
      "backupRetentionCount",
      raw.backupRetentionCount,
      z.number().int().min(1).max(100),
      defaults.backupRetentionCount
    ),
    ats,
    discovery,
    mcp,
    followup,
    schemaVersion: row.schemaVersion,
    updatedAt: row.updatedAt,
  };
}

/**
 * Validates and persists non-secret application settings in `app_settings`.
 * Unknown/secret keys are rejected by strict Zod schemas.
 */
export function updateSettings(
  patchInput: AppSettingsPatch,
  db: AppDatabase = getDb()
): AppSettingsRecord {
  const patch = AppSettingsPatchSchema.parse(patchInput);
  const current = getSettings(db);

  const nextSettings = AppSettingsSchema.parse({
    ai: {
      ...current.ai,
      ...(patch.ai ?? {}),
    },
    autoAnalyzeJobs: patch.autoAnalyzeJobs ?? current.autoAnalyzeJobs,
    defaultPaperSize: patch.defaultPaperSize ?? current.defaultPaperSize,
    scheduledBackupsEnabled:
      patch.scheduledBackupsEnabled ?? current.scheduledBackupsEnabled,
    backupRetentionCount:
      patch.backupRetentionCount ?? current.backupRetentionCount,
    ats: {
      ...current.ats,
      ...(patch.ats ?? {}),
      weights: {
        ...current.ats.weights,
        ...(patch.ats?.weights ?? {}),
      },
    },
    discovery: {
      ...current.discovery,
      ...(patch.discovery ?? {}),
    },
    mcp: {
      ...current.mcp,
      ...(patch.mcp ?? {}),
    },
    followup: {
      ...current.followup,
      ...(patch.followup ?? {}),
    },
  });

  if (nextSettings.ai.cliCommand.trim()) {
    try {
      validateExecutableCommand(nextSettings.ai.cliCommand);
    } catch (err) {
      throw new ZodError([
        {
          code: "custom",
          path: ["ai", "cliCommand"],
          message:
            err instanceof AiProviderError
              ? err.message
              : "Invalid CLI command.",
        },
      ]);
    }
  }

  if (nextSettings.ai.cliArgsTemplate.trim()) {
    try {
      tokenizeArgsTemplate(nextSettings.ai.cliArgsTemplate);
    } catch (err) {
      throw new ZodError([
        {
          code: "custom",
          path: ["ai", "cliArgsTemplate"],
          message:
            err instanceof AiProviderError
              ? err.message
              : "Invalid CLI arguments template.",
        },
      ]);
    }
  }

  const hiringAgentCommand = nextSettings.ats.hiringAgentCommand.trim();
  if (hiringAgentCommand) {
    try {
      const [executable] = tokenizeArgsTemplate(hiringAgentCommand);
      if (!executable) {
        throw new AiProviderError(
          "PROVIDER_NOT_CONFIGURED",
          "Hiring-agent command is empty."
        );
      }
      validateExecutableCommand(executable);
    } catch (err) {
      throw new ZodError([
        {
          code: "custom",
          path: ["ats", "hiringAgentCommand"],
          message:
            err instanceof AiProviderError
              ? err.message
              : "Invalid hiring-agent command.",
        },
      ]);
    }
  }

  const nowIso = new Date().toISOString();
  const valueJson = JSON.stringify(nextSettings);

  db.insert(appSettings)
    .values({
      key: SETTINGS_KEY_APP,
      valueJson,
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: {
        valueJson,
        schemaVersion: SETTINGS_SCHEMA_VERSION,
        updatedAt: nowIso,
      },
    })
    .run();

  return {
    ...nextSettings,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    updatedAt: nowIso,
  };
}

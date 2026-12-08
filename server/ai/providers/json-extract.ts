import { z } from "zod";
import { redactPaths, redactString } from "../../security/redaction";
import { AiProviderError, type TokenUsage } from "../types";

function stripMarkdownFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(trimmed);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function tryParseExactJson(raw: string): unknown | undefined {
  const cleaned = stripMarkdownFences(raw);
  try {
    return JSON.parse(cleaned);
  } catch {
    return undefined;
  }
}

// Bound the number of balanced JSON candidates we attempt so that a large,
// untrusted CLI transcript cannot turn extraction into unbounded work.
const MAX_JSON_CANDIDATES = 32;

interface BalancedPair {
  start: number;
  end: number;
}

/**
 * Scans `text` once and records every balanced `{...}` / `[...]` span. A single
 * stack pass keeps this linear in the input size: a truncated multi-megabyte
 * CLI transcript must never turn extraction into quadratic work.
 */
function collectBalancedSpans(text: string): BalancedPair[] {
  const spans: BalancedPair[] = [];
  const openStack: Array<{ index: number; char: string }> = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{" || ch === "[") {
      openStack.push({ index: i, char: ch });
      continue;
    }

    if (ch === "}" || ch === "]") {
      const top = openStack[openStack.length - 1];
      if (!top) continue;
      const expected = top.char === "{" ? "}" : "]";
      if (ch !== expected) {
        // Mismatched closer: mirror the previous per-bracket scan, which only
        // tracked a single bracket type and ignored the other kind.
        continue;
      }
      openStack.pop();
      spans.push({ start: top.index, end: i });
    }
  }

  return spans;
}

/**
 * Returns balanced `{...}` / `[...]` substrings in document order. CLI output
 * frequently includes preamble or log lines before the real payload, so callers
 * must be able to skip an invalid first bracket and try later ones.
 */
function collectBalancedJsonCandidates(text: string): string[] {
  const spans = collectBalancedSpans(text);
  if (spans.length === 0) return [];

  // For each start offset keep only the outermost span so a full payload is
  // tried before its nested fragments, then emit them in document order.
  const endByStart = new Map<number, number>();
  for (const span of spans) {
    const known = endByStart.get(span.start);
    if (known === undefined || span.end > known) {
      endByStart.set(span.start, span.end);
    }
  }

  const candidates: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < text.length; i++) {
    if (candidates.length >= MAX_JSON_CANDIDATES) break;
    const end = endByStart.get(i);
    if (end === undefined) continue;
    const balanced = text.slice(i, end + 1);
    if (seen.has(balanced)) continue;
    seen.add(balanced);
    candidates.push(balanced);
  }
  return candidates;
}

function extractFencedJsonBlocks(text: string): string[] {
  const blocks: string[] = [];
  const fenceRe = /```(?:json)?\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(text)) !== null) {
    const body = match[1].trim();
    if (body) blocks.push(body);
  }
  return blocks;
}

function tryParseJson(raw: string): unknown | undefined {
  const exact = tryParseExactJson(raw);
  if (exact !== undefined) return exact;

  const cleaned = stripMarkdownFences(raw);
  const balanced = collectBalancedJsonCandidates(cleaned);
  for (const candidate of balanced) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next balanced candidate.
    }
  }
  return undefined;
}

function extractUsageFromRecord(record: Record<string, unknown>): TokenUsage | undefined {
  const partObj =
    typeof record.part === "object" && record.part !== null
      ? (record.part as Record<string, unknown>)
      : null;

  const usageObj =
    (typeof record.usage === "object" && record.usage !== null
      ? (record.usage as Record<string, unknown>)
      : null) ??
    (typeof record.stats === "object" && record.stats !== null
      ? (record.stats as Record<string, unknown>)
      : null) ??
    (partObj && typeof partObj.tokens === "object" && partObj.tokens !== null
      ? (partObj.tokens as Record<string, unknown>)
      : null);

  if (!usageObj) {
    if (typeof record.total_cost_usd === "number") {
      return { costUsd: record.total_cost_usd };
    }
    if (partObj && typeof partObj.cost === "number") {
      return { costUsd: partObj.cost };
    }
    return undefined;
  }

  const inputTokens =
    typeof usageObj.input_tokens === "number"
      ? usageObj.input_tokens
      : typeof usageObj.prompt_tokens === "number"
        ? usageObj.prompt_tokens
        : typeof usageObj.input === "number"
          ? usageObj.input
          : undefined;
  const outputTokens =
    typeof usageObj.output_tokens === "number"
      ? usageObj.output_tokens
      : typeof usageObj.completion_tokens === "number"
        ? usageObj.completion_tokens
        : typeof usageObj.output === "number"
          ? usageObj.output
          : undefined;
  const totalTokens =
    typeof usageObj.total_tokens === "number"
      ? usageObj.total_tokens
      : typeof usageObj.total === "number"
        ? usageObj.total
        : inputTokens !== undefined && outputTokens !== undefined
          ? inputTokens + outputTokens
          : undefined;
  const costUsd =
    typeof record.total_cost_usd === "number"
      ? record.total_cost_usd
      : typeof usageObj.cost_usd === "number"
        ? usageObj.cost_usd
        : partObj && typeof partObj.cost === "number"
          ? partObj.cost
          : undefined;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    costUsd === undefined
  ) {
    return undefined;
  }

  return { inputTokens, outputTokens, totalTokens, costUsd };
}

function unwrapEnvelope(value: unknown, depth = 0): { payload: unknown; usage?: TokenUsage } {
  if (depth > 4 || value === null || typeof value !== "object" || Array.isArray(value)) {
    return { payload: value };
  }

  const record = value as Record<string, unknown>;
  const usage = extractUsageFromRecord(record);

  if (record.is_error === true) {
    throw new AiProviderError(
      "PROVIDER_UNAVAILABLE",
      "AI provider reported an execution error."
    );
  }

  if (record.structured_output !== undefined) {
    return { payload: record.structured_output, usage };
  }

  for (const key of ["result", "response", "output", "text", "content"] as const) {
    const inner = record[key];
    if (typeof inner === "string") {
      const parsedInner = tryParseJson(inner);
      if (parsedInner !== undefined) {
        const nested = unwrapEnvelope(parsedInner, depth + 1);
        return { payload: nested.payload, usage: usage ?? nested.usage };
      }
    } else if (inner !== undefined && typeof inner === "object") {
      const nested = unwrapEnvelope(inner, depth + 1);
      return { payload: nested.payload, usage: usage ?? nested.usage };
    }
  }

  if (typeof record.message === "object" && record.message !== null) {
    const nested = unwrapEnvelope(record.message, depth + 1);
    return { payload: nested.payload, usage: usage ?? nested.usage };
  }

  return { payload: value, usage };
}

function extractNdjsonErrorMessage(rec: Record<string, unknown>): string | null {
  if (rec.is_error !== true && rec.type !== "error") {
    return null;
  }
  const errObj =
    typeof rec.error === "object" && rec.error !== null
      ? (rec.error as Record<string, unknown>)
      : null;
  const rawMessage =
    (errObj && typeof errObj.message === "string" && errObj.message) ||
    (typeof rec.message === "string" && rec.message) ||
    (typeof rec.result === "string" && rec.result) ||
    "AI CLI reported an execution error.";
  const safe = redactPaths(redactString(rawMessage)).trim().slice(0, 200);
  return safe || "AI CLI reported an execution error.";
}

function parseNdjsonFallback(rawText: string): { payload: unknown; usage?: TokenUsage } | null {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const textParts: string[] = [];
  let usage: TokenUsage | undefined;
  let lastValidPayload: unknown;
  let parsedJsonLineCount = 0;

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        parsedJsonLineCount++;
        const rec = parsed as Record<string, unknown>;

        const errorMsg = extractNdjsonErrorMessage(rec);
        if (errorMsg) {
          const lower = errorMsg.toLowerCase();
          if (lower.includes("rate limit") || lower.includes("429") || lower.includes("quota")) {
            throw new AiProviderError("RATE_LIMIT", errorMsg, { retryable: true });
          }
          throw new AiProviderError("PROVIDER_UNAVAILABLE", errorMsg, { retryable: false });
        }

        const lineUsage = extractUsageFromRecord(rec);
        if (lineUsage) usage = lineUsage;

        if (typeof rec.part === "object" && rec.part !== null) {
          const part = rec.part as Record<string, unknown>;
          if (
            (part.type === undefined || part.type === "text") &&
            typeof part.text === "string"
          ) {
            textParts.push(part.text);
          }
        }
        const unwrapped = unwrapEnvelope(rec);
        if (unwrapped.payload !== rec) {
          lastValidPayload = unwrapped.payload;
        }
      }
    } catch (err) {
      if (err instanceof AiProviderError) {
        throw err;
      }
      // Ignore non-JSON diagnostic lines in NDJSON output
    }
  }

  if (parsedJsonLineCount === 0) {
    return null;
  }

  if (textParts.length > 0) {
    const joined = tryParseJson(textParts.join(""));
    if (joined !== undefined) {
      return { payload: joined, usage };
    }
  }

  if (lastValidPayload !== undefined) {
    return { payload: lastValidPayload, usage };
  }

  return null;
}

/**
 * Extracts structured JSON from raw CLI or HTTP model output and validates it
 * strictly against the supplied Zod schema.
 */
export function parseAndValidateStructuredOutput<T>(
  rawText: string,
  schema: z.ZodType<T>
): { data: T; usage?: TokenUsage } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new AiProviderError("INVALID_OUTPUT", "AI provider returned an empty response.");
  }

  // Build a deterministic list of parsed candidates. This intentionally
  // unwraps known CLI envelopes *before* schema validation so an envelope with
  // every field optional can never masquerade as a successful empty result.
  const candidates: Array<{ value: unknown; usage?: TokenUsage }> = [];

  const exactParsed = tryParseExactJson(trimmed);
  if (exactParsed !== undefined) {
    candidates.push({ value: exactParsed });
  }

  for (const block of extractFencedJsonBlocks(trimmed)) {
    const parsedBlock = tryParseExactJson(block);
    if (parsedBlock !== undefined) {
      candidates.push({ value: parsedBlock });
    }
  }

  const ndjson = parseNdjsonFallback(trimmed);
  if (ndjson) {
    // Keep the usage parsed from the NDJSON stream: the payload itself does not
    // carry it, so dropping it here would silently lose token accounting.
    candidates.push({ value: ndjson.payload, usage: ndjson.usage });
  }

  for (const candidateText of collectBalancedJsonCandidates(trimmed)) {
    try {
      candidates.push({ value: JSON.parse(candidateText) });
    } catch {
      // Ignore unbalanced/invalid fragments and continue with the rest.
    }
  }

  let lastIssue: string | undefined;
  for (const candidate of candidates) {
    const unwrapped = unwrapEnvelope(candidate.value);
    const validated = schema.safeParse(unwrapped.payload);
    if (validated.success) {
      return { data: validated.data, usage: unwrapped.usage ?? candidate.usage };
    }
    lastIssue = validated.error.issues[0]?.message ?? lastIssue;
  }

  throw new AiProviderError(
    "INVALID_OUTPUT",
    `AI output failed schema validation: ${lastIssue ?? "schema mismatch"}`
  );
}

import fs from "node:fs";
import path from "node:path";
import {
  classifyJobSeniority,
  evaluateSeniorityMatch,
  type CanonicalSeniority,
  type SeniorityEvaluationConfig,
} from "../seniority";
import type { AtsStage3SemanticSeniorityResult } from "./types";

const SEMANTIC_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "have",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "our",
  "that",
  "the",
  "their",
  "this",
  "to",
  "we",
  "will",
  "with",
  "you",
  "your",
]);

export interface LocalOnnxEmbeddingOptions {
  enableLocalEmbeddings?: boolean;
  localEmbeddingModelDownloaded?: boolean;
  modelDir?: string | null;
  modelId?: string;
}

export interface SemanticSeniorityInput {
  jdTitle: string;
  jdText: string;
  verifiedResumeText: string;
  seniorityConfig: SeniorityEvaluationConfig;
  precomputedSeniority?: {
    detectedSeniority: CanonicalSeniority;
    minYears: number | null;
    maxYears: number | null;
  };
  localOnnxOptions?: LocalOnnxEmbeddingOptions;
}

interface TransformersPipelineOutput {
  data?: Float32Array | number[];
}

type FeatureExtractionFn = (
  text: string,
  options: { pooling: "mean"; normalize: boolean }
) => Promise<TransformersPipelineOutput>;

interface TransformersModuleShape {
  env?: {
    allowRemoteModels?: boolean;
    allowLocalModels?: boolean;
    localModelPath?: string;
    cacheDir?: string | null;
    useFSCache?: boolean;
  };
  pipeline?: (
    task: "feature-extraction",
    model: string,
    options?: { local_files_only?: boolean; cache_dir?: string }
  ) => Promise<FeatureExtractionFn>;
}

/**
 * Local ONNX embedding model shared by the Settings download route and the
 * inference hook below. Both sides must use the same id/layout or cached
 * downloads will not be found offline.
 */
export const LOCAL_EMBEDDING_MODEL_ID = "Xenova/bge-small-en-v1.5";

/**
 * Returns true when the model directory contains at least one ONNX artifact.
 * Depth is bounded because the Transformers.js cache nests model files.
 */
export function hasLocalEmbeddingModel(modelDir: string | null | undefined): boolean {
  if (!modelDir) return false;
  const root = modelDir.trim();
  if (!root || !fs.existsSync(root)) return false;

  const maxDepth = 4;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".onnx")) {
        return true;
      }
      if (entry.isDirectory() && current.depth < maxDepth) {
        stack.push({
          dir: path.join(current.dir, entry.name),
          depth: current.depth + 1,
        });
      }
    }
  }
  return false;
}

function tokenizeForSemantics(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const rawTokens =
    normalized.match(/[a-z0-9]+(?:[+#./_-][a-z0-9]+)*[+#]*/g) ?? [];
  return rawTokens.filter(
    (tok) => tok.length > 1 && !SEMANTIC_STOPWORDS.has(tok)
  );
}

function buildWeightedNgramCounts(text: string): Map<string, number> {
  const tokens = tokenizeForSemantics(text);
  const weights = new Map<string, number>();

  for (const tok of tokens) {
    weights.set(`u:${tok}`, (weights.get(`u:${tok}`) ?? 0) + 1);
  }

  for (let i = 0; i < tokens.length - 1; i++) {
    const bigram = `b:${tokens[i]}_${tokens[i + 1]}`;
    weights.set(bigram, (weights.get(bigram) ?? 0) + 1.35);
  }

  return weights;
}

function cosineFromVectors(
  vecA: Map<string, number>,
  vecB: Map<string, number>
): number {
  if (vecA.size === 0 || vecB.size === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (const val of vecA.values()) {
    normA += val * val;
  }
  for (const val of vecB.values()) {
    normB += val * val;
  }
  for (const [term, valA] of vecA.entries()) {
    const valB = vecB.get(term);
    if (valB !== undefined) {
      dot += valA * valB;
    }
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom <= 0) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

/**
 * Deterministic TF-IDF + bigram cosine similarity between two texts (`0..1`).
 */
export function computeTfidfBigramCosine(textA: string, textB: string): number {
  const countsA = buildWeightedNgramCounts(textA);
  const countsB = buildWeightedNgramCounts(textB);
  if (countsA.size === 0 || countsB.size === 0) return 0;

  const allTerms = new Set<string>([...countsA.keys(), ...countsB.keys()]);
  const tfidfA = new Map<string, number>();
  const tfidfB = new Map<string, number>();

  for (const term of allTerms) {
    const inA = countsA.has(term) ? 1 : 0;
    const inB = countsB.has(term) ? 1 : 0;
    const df = inA + inB;
    // Smoothed 2-document IDF: shared terms retain weight 1.0, unique terms ~1.405
    const idf = Math.log((2 + 1) / (df + 1)) + 1;

    if (inA) {
      const tfA = 1 + Math.log(countsA.get(term) ?? 1);
      tfidfA.set(term, tfA * idf);
    }
    if (inB) {
      const tfB = 1 + Math.log(countsB.get(term) ?? 1);
      tfidfB.set(term, tfB * idf);
    }
  }

  return Number(cosineFromVectors(tfidfA, tfidfB).toFixed(4));
}

function denseCosineSimilarity(
  a: Float32Array | number[],
  b: Float32Array | number[]
): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom <= 0) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

/**
 * Optional local ONNX cosine hook using `@huggingface/transformers`.
 * Strictly refuses to import or download anything unless `enableLocalEmbeddings`
 * and `localEmbeddingModelDownloaded` are true AND `modelDir` exists on disk.
 * Falls back cleanly to `null` if unavailable.
 */
export async function tryComputeLocalOnnxCosine(params: {
  jdText: string;
  resumeText: string;
  enableLocalEmbeddings?: boolean;
  localEmbeddingModelDownloaded?: boolean;
  modelDir?: string | null;
  modelId?: string;
}): Promise<number | null> {
  if (
    params.enableLocalEmbeddings !== true ||
    params.localEmbeddingModelDownloaded !== true ||
    !params.modelDir ||
    !fs.existsSync(params.modelDir) ||
    !hasLocalEmbeddingModel(params.modelDir)
  ) {
    return null;
  }

  if (!params.jdText.trim() || !params.resumeText.trim()) {
    return null;
  }

  try {
    const pkgName = "@huggingface/transformers";
    const mod = (await import(/*turbopackIgnore: true*/ pkgName)) as TransformersModuleShape;
    if (!mod.pipeline) return null;

    if (mod.env) {
      mod.env.allowRemoteModels = false;
      mod.env.allowLocalModels = true;
      mod.env.localModelPath = params.modelDir;
      mod.env.cacheDir = params.modelDir;
      mod.env.useFSCache = true;
    }

    const modelName = params.modelId?.trim() || LOCAL_EMBEDDING_MODEL_ID;
    const extractor = await mod.pipeline("feature-extraction", modelName, {
      local_files_only: true,
    });

    const [jdOut, resumeOut] = await Promise.all([
      extractor(params.jdText.slice(0, 4000), {
        pooling: "mean",
        normalize: true,
      }),
      extractor(params.resumeText.slice(0, 4000), {
        pooling: "mean",
        normalize: true,
      }),
    ]);

    if (!jdOut.data || !resumeOut.data) return null;
    return Number(denseCosineSimilarity(jdOut.data, resumeOut.data).toFixed(4));
  } catch {
    return null;
  }
}

/**
 * Stage 3 Workday Skills Cloud semantic similarity + seniority scope alignment.
 */
export async function scoreSemanticAndSeniority(
  input: SemanticSeniorityInput
): Promise<AtsStage3SemanticSeniorityResult> {
  const tfidfCosine = computeTfidfBigramCosine(
    `${input.jdTitle}\n${input.jdText}`,
    input.verifiedResumeText
  );

  const onnxCosine = input.localOnnxOptions
    ? await tryComputeLocalOnnxCosine({
        jdText: `${input.jdTitle}\n${input.jdText}`,
        resumeText: input.verifiedResumeText,
        ...input.localOnnxOptions,
      })
    : null;

  const effectiveCosine = onnxCosine ?? tfidfCosine;
  const embeddingBackend = onnxCosine !== null ? "onnx_local" : "tfidf_bigram";

  // Calibrate cosine similarity (typical strong JD<->resume overlap is ~0.25-0.65)
  const semanticScore = Math.max(
    0,
    Math.min(100, Math.round(effectiveCosine * 165))
  );

  const classification = input.precomputedSeniority
    ? input.precomputedSeniority
    : (() => {
        const classified = classifyJobSeniority(input.jdTitle, input.jdText);
        return {
          detectedSeniority: classified.detectedSeniority,
          minYears: classified.minYears,
          maxYears: classified.maxYears,
        };
      })();

  const seniorityEval = evaluateSeniorityMatch(
    classification.detectedSeniority,
    classification.minYears,
    classification.maxYears,
    input.seniorityConfig
  );

  const combinedScore = seniorityEval.passed
    ? Math.round(semanticScore * 0.65 + seniorityEval.fitScore * 0.35)
    : Math.min(35, Math.round(semanticScore * 0.4));

  return {
    score: Math.max(0, Math.min(100, combinedScore)),
    semanticScore,
    tfidfCosine,
    onnxCosine,
    embeddingBackend,
    seniorityFitScore: seniorityEval.fitScore,
    seniorityPassed: seniorityEval.passed,
    seniorityReason: seniorityEval.reason,
    detectedJobSeniority: classification.detectedSeniority,
  };
}

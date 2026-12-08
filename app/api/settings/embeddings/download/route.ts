import fs from "node:fs";
import { NextResponse } from "next/server";
import { ensureAppDirectories } from "@/server/files/paths";
import { guardMutation } from "@/server/security/host-origin";
import { LOCAL_EMBEDDING_MODEL_ID } from "@/server/services/ats/semantic-seniority";
import { updateSettings } from "@/server/services/settings";
import { getLocalEmbeddingStatus } from "../status-info";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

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
    options?: { local_files_only?: boolean }
  ) => Promise<FeatureExtractionFn>;
}

let downloadInFlight = false;

function jsonError(
  code: string,
  message: string,
  status: number
): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code, message } },
    { status }
  );
}

function toShortMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw.replace(/\s+/g, " ").trim();
  return cleaned.length > 400 ? `${cleaned.slice(0, 397)}...` : cleaned;
}

/**
 * Downloads the optional local ONNX embedding model into APP_DATA_DIR/runtime/models.
 * Only runs on an explicit user action. The `@huggingface/transformers` package is
 * optional, so the module name is built dynamically and absence is reported cleanly.
 */
export async function POST(req: Request): Promise<NextResponse> {
  const blocked = guardMutation(req);
  if (blocked) return blocked;

  // Claim the download slot synchronously, before the first `await`. A double
  // click (or retry) that arrives while the module import / model download is
  // still in progress must see the guard, not race past it.
  if (downloadInFlight) {
    return jsonError(
      "DOWNLOAD_IN_PROGRESS",
      "A local embedding download is already running. Wait for it to finish.",
      409
    );
  }
  downloadInFlight = true;

  try {
    const paths = ensureAppDirectories();
    const modelDir = paths.modelsRuntime;
    try {
      fs.mkdirSync(modelDir, { recursive: true, mode: 0o700 });
    } catch (err) {
      return jsonError(
        "MODEL_DIR_UNAVAILABLE",
        `Could not create the local model directory: ${toShortMessage(err)}`,
        500
      );
    }

    let mod: TransformersModuleShape;
    try {
      const moduleName = ["@huggingface", "transformers"].join("/");
      mod = (await import(
        /* webpackIgnore: true */ /* turbopackIgnore: true */ moduleName
      )) as TransformersModuleShape;
    } catch {
      return jsonError(
        "TRANSFORMERS_UNAVAILABLE",
        "The optional @huggingface/transformers package is not installed. " +
          "Install optional dependencies (npm install) and try again, or keep using the TF-IDF fallback.",
        503
      );
    }

    if (typeof mod.pipeline !== "function") {
      return jsonError(
        "TRANSFORMERS_UNAVAILABLE",
        "The installed @huggingface/transformers package does not expose a pipeline() function.",
        503
      );
    }

    if (mod.env) {
      mod.env.allowRemoteModels = true;
      mod.env.allowLocalModels = true;
      mod.env.localModelPath = modelDir;
      mod.env.cacheDir = modelDir;
      mod.env.useFSCache = true;
    }

    const extractor = await mod.pipeline(
      "feature-extraction",
      LOCAL_EMBEDDING_MODEL_ID
    );

    // Probe inference ensures tokenizer + weights are fully usable offline
    // before we flip the settings flag.
    const probe = await extractor("local embeddings readiness probe", {
      pooling: "mean",
      normalize: true,
    });
    if (!probe.data || probe.data.length === 0) {
      throw new Error("Model loaded but produced no embedding vector.");
    }

    updateSettings({
      ats: {
        localEmbeddingModelDownloaded: true,
        enableLocalEmbeddings: true,
      },
    });

    return NextResponse.json({ ok: true, status: getLocalEmbeddingStatus() });
  } catch (err) {
    return jsonError(
      "EMBEDDING_DOWNLOAD_FAILED",
      `Could not download or load ${LOCAL_EMBEDDING_MODEL_ID}: ${toShortMessage(err)}. ` +
        "Check your network connection and try again; the TF-IDF fallback remains active.",
      502
    );
  } finally {
    // Only the request that claimed the slot reaches this point.
    downloadInFlight = false;
  }
}

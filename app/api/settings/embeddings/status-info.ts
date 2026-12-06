import fs from "node:fs";
import path from "node:path";
import { ensureAppDirectories } from "@/server/files/paths";
import {
  hasLocalEmbeddingModel,
  LOCAL_EMBEDDING_MODEL_ID,
} from "@/server/services/ats/semantic-seniority";
import { getSettings } from "@/server/services/settings";

export type LocalEmbeddingState = "ready" | "not_downloaded" | "tfidf_fallback";

export interface LocalEmbeddingStatus {
  state: LocalEmbeddingState;
  enabled: boolean;
  downloaded: boolean;
  modelPresent: boolean;
  packageInstalled: boolean;
  modelId: string;
  modelDirLabel: string;
}

function isTransformersPackageInstalled(): boolean {
  try {
    return fs.existsSync(
      path.resolve(
        process.cwd(),
        "node_modules",
        "@huggingface",
        "transformers",
        "package.json"
      )
    );
  } catch {
    return false;
  }
}

/**
 * Computes the local ONNX embedding readiness shown in Settings. The model is
 * only considered "ready" when the download flag is set, the user has enabled
 * local embeddings, and ONNX artifacts actually exist under runtime/models.
 */
export function getLocalEmbeddingStatus(): LocalEmbeddingStatus {
  const paths = ensureAppDirectories();
  const settings = getSettings();
  const modelPresent = hasLocalEmbeddingModel(paths.modelsRuntime);
  const downloaded = settings.ats.localEmbeddingModelDownloaded;
  const enabled = settings.ats.enableLocalEmbeddings;

  const state: LocalEmbeddingState =
    modelPresent && downloaded && enabled
      ? "ready"
      : !enabled
        ? "tfidf_fallback"
        : "not_downloaded";

  return {
    state,
    enabled,
    downloaded,
    modelPresent,
    packageInstalled: isTransformersPackageInstalled(),
    modelId: LOCAL_EMBEDDING_MODEL_ID,
    modelDirLabel: "APP_DATA_DIR/runtime/models",
  };
}

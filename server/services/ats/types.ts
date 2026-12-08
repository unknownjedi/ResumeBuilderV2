import type {
  RequirementCategory,
  RequirementPriority,
} from "../../db/schema/jobs";
import type { CanonicalSeniority } from "../seniority";

export interface AtsStage1ParseIntegrityResult {
  score: number;
  pageCount: number;
  charCount: number;
  columnBleedDetected: boolean;
  missingSections: string[];
  contactParsedOk: boolean;
  warnings: string[];
  readingOrderText?: string;
}

export interface AtsRequirementInput {
  id: string;
  text: string;
  requirementKey: string;
  normalizedSkill: string | null;
  priority: RequirementPriority;
  category: RequirementCategory;
}

export interface AtsStage2LexicalBm25Result {
  score: number;
  requiredScore: number;
  preferredScore: number;
  requiredCount?: number;
  preferredCount?: number;
  bm25RawScore: number;
  matchedKeywords: string[];
  missingRequired: string[];
  missingPreferred: string[];
  matchedRequirementIds: string[];
  missingRequiredIds: string[];
}

export type SemanticEmbeddingBackend = "tfidf_bigram" | "onnx_local";

export interface AtsStage3SemanticSeniorityResult {
  score: number;
  semanticScore: number;
  tfidfCosine: number;
  onnxCosine: number | null;
  embeddingBackend: SemanticEmbeddingBackend;
  seniorityFitScore: number;
  seniorityPassed: boolean;
  seniorityReason: string;
  detectedJobSeniority: CanonicalSeniority;
}

export interface AtsRubricCategoryBreakdown {
  score: number;
  maxScore: number;
  justifications: string[];
}

export interface AtsStage4EngineeringRubricResult {
  hiringAgentScore120: number;
  engineeringQualityScore: number;
  productionExperience: AtsRubricCategoryBreakdown;
  selfProjects: AtsRubricCategoryBreakdown;
  openSourceAndPublicCode: AtsRubricCategoryBreakdown;
  technicalSkillsDepth: AtsRubricCategoryBreakdown;
  quantifiedImpactBonus: AtsRubricCategoryBreakdown;
  vaguenessDeduction: {
    points: number;
    reasons: string[];
  };
  verifiedClaimsCount: number;
  ignoredUnverifiedCount: number;
  justifications: string[];
}

export type AtsRecommendationAction =
  | "mismatch_skip"
  | "verify_existing_facts"
  | "add_real_project_to_master"
  | "run_refinement";

export interface AtsMismatchDiagnosis {
  primaryReason: string;
  plainLanguageSummary: string;
  unmatchedRequiredKeywords: string[];
  unmatchedPreferredKeywords?: string[];
  unverifiedMasterHints: string[];
  recommendation: string;
  recommendationAction?: AtsRecommendationAction;
}

export interface AtsEvaluationBreakdown {
  overallScore: number;
  passedGate: boolean;
  stage1ParseIntegrity: AtsStage1ParseIntegrityResult;
  stage2LexicalBm25: AtsStage2LexicalBm25Result;
  stage3SemanticSeniority: AtsStage3SemanticSeniorityResult;
  stage4EngineeringRubric: AtsStage4EngineeringRubricResult;
  diagnosis: AtsMismatchDiagnosis;
  evaluatedAt: string;
}

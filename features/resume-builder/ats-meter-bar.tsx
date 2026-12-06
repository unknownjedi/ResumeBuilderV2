"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Gauge,
  Sparkles,
  Wand2,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import type { AtsEvaluationRecord, ResumeAtsStatus } from "./types";

export interface AtsMeterBarProps {
  evaluation: AtsEvaluationRecord | null;
  latestScore: number | null;
  atsStatus: ResumeAtsStatus;
  evaluating: boolean;
  refining: boolean;
  onEvaluateAts: () => void;
  onRefineToThreshold: () => void;
  onAddressGapsWithAi: (missingKeywords: string[]) => void;
}

function getAtsStatusMeta(
  status: ResumeAtsStatus | AtsEvaluationRecord["status"]
): { label: string; tone: BadgeTone } {
  switch (status) {
    case "threshold_met":
      return { label: "Threshold Met", tone: "accent" };
    case "below_threshold":
      return { label: "Below Threshold", tone: "warning" };
    case "mismatch":
      return { label: "Mismatch", tone: "danger" };
    default:
      return { label: "Pending Evaluation", tone: "neutral" };
  }
}

export function AtsMeterBar({
  evaluation,
  latestScore,
  atsStatus,
  evaluating,
  refining,
  onEvaluateAts,
  onRefineToThreshold,
  onAddressGapsWithAi,
}: AtsMeterBarProps) {
  const shouldReduceMotion = useReducedMotion();
  const [bannerExpanded, setBannerExpanded] = React.useState(true);

  const effectiveStatus = evaluation?.status ?? atsStatus;
  const effectiveScore = evaluation?.compositeScore ?? latestScore;
  const thresholdTarget = evaluation?.thresholdTarget ?? 78;
  const statusMeta = getAtsStatusMeta(effectiveStatus);

  const isUnmet =
    effectiveStatus === "below_threshold" || effectiveStatus === "mismatch";
  const missingKeywords = Array.from(
    new Set([
      ...(evaluation?.missingRequired ?? []),
      ...(evaluation?.missingPreferred ?? []),
      ...(evaluation?.mismatchDiagnosis?.unmatchedRequiredKeywords ?? []),
      ...(evaluation?.mismatchDiagnosis?.unmatchedPreferredKeywords ?? []),
    ])
  );

  const primaryReasonLabel = React.useMemo(() => {
    const reason = evaluation?.mismatchDiagnosis?.primaryReason ?? "";
    const labels: Record<string, string> = {
      threshold_met: "ATS threshold met",
      seniority_mismatch: "Seniority mismatch",
      hard_skill_gap: "Missing hard skills",
      domain_experience_gap: "Domain experience gap",
      insufficient_master_evidence: "Insufficient verified evidence",
      structural_constraint: "Structural / parse constraint",
    };
    return labels[reason] ?? reason;
  }, [evaluation?.mismatchDiagnosis?.primaryReason]);

  const scorePercent =
    effectiveScore !== null
      ? Math.max(0, Math.min(100, Math.round(effectiveScore)))
      : 0;

  return (
    <div className="space-y-2.5 border-t border-[#DAD9D2] pt-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Gauge className="h-4 w-4 shrink-0 text-[#416653]" aria-hidden="true" />
            <span className="text-[12px] font-semibold uppercase tracking-wide text-[#55584F]">
              ATS Gate
            </span>
          </div>

          <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
            <span className="text-[18px] font-bold text-[#22231F]">
              {effectiveScore !== null ? Math.round(effectiveScore) : "—"}
            </span>
            <span className="text-[12px] text-[#55584F]">
              / {Math.round(thresholdTarget)} target
            </span>
          </div>

          <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>

          {/* Progress Track */}
          <div
            aria-label="ATS score meter"
            className="relative h-2 w-36 overflow-hidden rounded-full border border-[#DAD9D2] bg-[#F5F4F0] sm:w-44"
          >
            <div
              className={cn(
                "h-full transition-[width] duration-200",
                effectiveStatus === "threshold_met"
                  ? "bg-[#416653]"
                  : effectiveStatus === "mismatch"
                    ? "bg-[#A33B32]"
                    : "bg-[#B58122]"
              )}
              style={{ width: `${scorePercent}%` }}
            />
            <div
              aria-hidden="true"
              title={`Target threshold: ${thresholdTarget}`}
              className="absolute top-0 bottom-0 w-0.5 bg-[#22231F]/65"
              style={{
                left: `${Math.max(0, Math.min(100, thresholdTarget))}%`,
              }}
            />
          </div>

          {evaluation ? (
            <div className="hidden flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums text-[#55584F] xl:flex">
              <span className="rounded-[3px] border border-[#DAD9D2] bg-[#F5F4F0] px-1.5 py-0.5">
                Lex {Math.round(evaluation.lexicalBm25Score)}
              </span>
              <span className="rounded-[3px] border border-[#DAD9D2] bg-[#F5F4F0] px-1.5 py-0.5">
                Sem {Math.round(evaluation.semanticSeniorityScore)}
              </span>
              <span className="rounded-[3px] border border-[#DAD9D2] bg-[#F5F4F0] px-1.5 py-0.5">
                Parse {Math.round(evaluation.parseIntegrityScore)}
              </span>
              <span className="rounded-[3px] border border-[#DAD9D2] bg-[#F5F4F0] px-1.5 py-0.5">
                Rubric {Math.round(evaluation.engineeringQualityScore)}
              </span>
              {evaluation.hiringAgentScore120 !== null ? (
                <span className="rounded-[3px] border border-[#DAD9D2] bg-[#F5F4F0] px-1.5 py-0.5">
                  Agent {Math.round(evaluation.hiringAgentScore120)}/120
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={evaluating}
            disabled={refining}
            onClick={onEvaluateAts}
          >
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Evaluate ATS</span>
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={refining}
            disabled={evaluating}
            onClick={onRefineToThreshold}
          >
            <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Refine to Threshold</span>
          </Button>
        </div>
      </div>

      {/* Collapsible Mismatch / Below-Threshold Diagnostic Banner */}
      {isUnmet && evaluation ? (
        <motion.div
          initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: -3 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: shouldReduceMotion ? 0.01 : 0.15 }}
          className={cn(
            "rounded-[6px] border px-3.5 py-2.5 text-[12px]",
            effectiveStatus === "mismatch"
              ? "border-[#E4B8B4] bg-[#F8EAE8] text-[#22231F]"
              : "border-[#DFC99B] bg-[#F5EFE2] text-[#22231F]"
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle
                className={cn(
                  "h-4 w-4 shrink-0",
                  effectiveStatus === "mismatch"
                    ? "text-[#A33B32]"
                    : "text-[#855F1B]"
                )}
                aria-hidden="true"
              />
              <span className="font-semibold">
                {primaryReasonLabel ||
                  `Score ${Math.round(evaluation.compositeScore)} is below the ${Math.round(thresholdTarget)} target`}
              </span>
              {missingKeywords.length > 0 ? (
                <Badge tone="warning" className="font-mono tabular-nums text-[11px]">
                  {missingKeywords.length} missing terms
                </Badge>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                className="h-7 px-2.5 text-[11px]"
                onClick={() => onAddressGapsWithAi(missingKeywords)}
              >
                <Sparkles className="h-3 w-3 text-[#416653]" aria-hidden="true" />
                <span>Address gaps with AI</span>
              </Button>
              <button
                type="button"
                onClick={() => setBannerExpanded((prev) => !prev)}
                aria-expanded={bannerExpanded}
                className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#DAD9D2] bg-[#FBFAF7] px-2 text-[11px] font-medium text-[#55584F] hover:text-[#22231F]"
              >
                <span>{bannerExpanded ? "Hide details" : "Details"}</span>
                {bannerExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {bannerExpanded ? (
            <div className="mt-2.5 space-y-2 border-t border-[#DAD9D2]/70 pt-2">
              {evaluation.mismatchDiagnosis?.plainLanguageSummary ? (
                <p className="text-[#55584F]">
                  {evaluation.mismatchDiagnosis.plainLanguageSummary}
                </p>
              ) : null}

              {missingKeywords.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-[#22231F]">
                    Missing JD keywords:
                  </span>
                  {missingKeywords.slice(0, 12).map((kw) => (
                    <span
                      key={kw}
                      className="rounded-[3px] border border-[#DFC99B] bg-[#FBFAF7] px-1.5 py-0.5 font-mono text-[11px] text-[#22231F]"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              ) : null}

              {evaluation.mismatchDiagnosis?.unverifiedMasterHints &&
              evaluation.mismatchDiagnosis.unverifiedMasterHints.length > 0 ? (
                <p className="text-[#855F1B]">
                  <strong className="font-medium">Unverified Master hints:</strong>{" "}
                  {evaluation.mismatchDiagnosis.unverifiedMasterHints.join(", ")}
                </p>
              ) : null}

              {evaluation.mismatchDiagnosis?.recommendation ? (
                <p className="text-[#416653]">
                  <strong className="font-medium">Next step:</strong>{" "}
                  {evaluation.mismatchDiagnosis.recommendation}
                </p>
              ) : null}
            </div>
          ) : null}
        </motion.div>
      ) : null}
    </div>
  );
}

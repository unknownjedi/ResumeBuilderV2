"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { proposeAiResumeUpdate } from "./api";
import type {
  AiUpdateDiffItem,
  AiUpdateProposalResult,
  AiUpdateScope,
  AtsEvaluationRecord,
  ResumeBullet,
  StructuredResumeContent,
} from "./types";

const SCOPE_OPTIONS: ReadonlyArray<{
  value: AiUpdateScope;
  label: string;
  description: string;
}> = [
  {
    value: "whole_resume",
    label: "Whole Resume",
    description: "Re-rank and sharpen phrasing across summary, bullets, and skills.",
  },
  {
    value: "summary_only",
    label: "Summary Only",
    description: "Rewrite the top professional summary for role alignment.",
  },
  {
    value: "selected_entry",
    label: "Selected Role / Project",
    description: "Focus improvements on one specific experience or project entry.",
  },
  {
    value: "address_gaps",
    label: "Address Unmet ATS Gaps",
    description: "Surface missing JD keywords using only verified Master Resume facts.",
  },
];

const QUICK_INSTRUCTION_CHIPS: ReadonlyArray<{
  label: string;
  instruction: string;
  scope?: AiUpdateScope;
}> = [
  {
    label: "Address missing ATS terms",
    instruction:
      "Surface the selected missing job description keywords naturally where supported by verified career facts.",
    scope: "address_gaps",
  },
  {
    label: "Sharpen quantified impact",
    instruction:
      "Tighten bullet points with concise action verbs and verified quantitative outcomes.",
  },
  {
    label: "Make summary punchier",
    instruction:
      "Condense the professional summary to 2-3 high-signal lines aligned to this job's core focus.",
    scope: "summary_only",
  },
  {
    label: "Emphasize architecture & scale",
    instruction:
      "Highlight system architecture, reliability, and production ownership from verified experience facts.",
  },
];

const MAX_FOCUS_KEYWORD_LENGTH = 80;

/**
 * ATS evaluators may surface long requirement phrases. The AI update endpoint
 * caps each focus keyword at 80 characters, so normalize here before sending.
 */
function normalizeFocusKeywords(keywords: readonly string[]): string[] {
  return Array.from(
    new Set(
      keywords
        .map((keyword) => keyword.trim().slice(0, MAX_FOCUS_KEYWORD_LENGTH))
        .filter((keyword) => keyword.length > 0)
    )
  );
}

export interface AiUpdateFormProps {
  draftId: string;
  structuredContent: StructuredResumeContent;
  latestEvaluation: AtsEvaluationRecord | null;
  prefillRequest: {
    nonce: number;
    scope: AiUpdateScope;
    keywords: string[];
  } | null;
  onBeforePreview?: () => Promise<void>;
  onApplyProposedContent: (nextContent: StructuredResumeContent) => Promise<void>;
}

function applyAcceptedDiffsToContent(
  current: StructuredResumeContent,
  proposal: AiUpdateProposalResult,
  acceptedIndices: Set<number>
): StructuredResumeContent {
  if (
    proposal.diffItems.length > 0 &&
    acceptedIndices.size === proposal.diffItems.length
  ) {
    return proposal.proposedContent;
  }

  const uncheckedItems: AiUpdateDiffItem[] = [];
  proposal.diffItems.forEach((item, idx) => {
    if (!acceptedIndices.has(idx)) {
      uncheckedItems.push(item);
    }
  });

  if (uncheckedItems.length === 0) {
    return proposal.proposedContent;
  }

  const currentSummarySection = current.sections.find(
    (sec) => sec.type === "summary"
  );
  const currentBulletsById = new Map<string, ResumeBullet>();
  const currentEntryBulletsByEntryId = new Map<string, ResumeBullet[]>();

  for (const sec of current.sections) {
    for (const ent of sec.entries) {
      currentEntryBulletsByEntryId.set(ent.id, ent.bullets);
      for (const bullet of ent.bullets) {
        currentBulletsById.set(bullet.id, bullet);
      }
    }
  }

  const uncheckedByClaimId = new Map<string, AiUpdateDiffItem>();
  const uncheckedByNewText = new Map<string, AiUpdateDiffItem>();
  const uncheckedRemovedByClaimId = new Set<string>();
  const uncheckedRemovedByOldText = new Set<string>();
  const uncheckedAddedSkillIds = new Set<string>();
  const uncheckedAddedSkillNames = new Set<string>();

  for (const item of uncheckedItems) {
    if (item.claimId) {
      uncheckedByClaimId.set(item.claimId, item);
    }
    if (item.newText) {
      uncheckedByNewText.set(item.newText, item);
    }
    if (item.oldText !== "" && item.newText === "") {
      if (item.claimId) uncheckedRemovedByClaimId.add(item.claimId);
      uncheckedRemovedByOldText.add(item.oldText);
    }
    if (item.oldText === "" && item.newText !== "") {
      if (item.claimId?.startsWith("skill-")) {
        uncheckedAddedSkillIds.add(item.claimId.slice("skill-".length));
      } else if (!item.claimId) {
        uncheckedAddedSkillNames.add(item.newText.toLowerCase());
      }
    }
  }

  return {
    ...proposal.proposedContent,
    sections: proposal.proposedContent.sections.map((sec) => {
      if (sec.type === "summary") {
        const uncheckedSummary =
          (sec.summaryClaimId
            ? uncheckedByClaimId.get(sec.summaryClaimId)
            : undefined) ??
          uncheckedByClaimId.get("claim-summary-1") ??
          (sec.summaryText
            ? uncheckedByNewText.get(sec.summaryText)
            : undefined) ??
          uncheckedItems.find(
            (item) =>
              item.entryHeading === "Professional Summary" ||
              item.sectionTitle.toLowerCase() === sec.title.toLowerCase()
          );

        if (uncheckedSummary) {
          return {
            ...sec,
            summaryText:
              currentSummarySection?.summaryText ??
              (uncheckedSummary.oldText || null),
            summaryClaimId:
              currentSummarySection?.summaryClaimId ?? sec.summaryClaimId,
            summaryEvidenceRefs:
              currentSummarySection?.summaryEvidenceRefs ??
              sec.summaryEvidenceRefs,
            summaryUserEditedState:
              currentSummarySection?.summaryUserEditedState ??
              sec.summaryUserEditedState,
            summaryVerificationStatus:
              currentSummarySection?.summaryVerificationStatus ??
              sec.summaryVerificationStatus,
          };
        }
      }

      return {
        ...sec,
        skillGroups: sec.skillGroups.map((sg) => ({
          ...sg,
          items: sg.items.filter((item) => {
            if (uncheckedAddedSkillIds.has(item.factId)) return false;
            if (uncheckedByClaimId.has(`skill-${item.factId}`)) return false;
            if (
              uncheckedAddedSkillNames.has(item.name.toLowerCase()) &&
              uncheckedItems.some(
                (d) =>
                  d.oldText === "" &&
                  d.newText.toLowerCase() === item.name.toLowerCase() &&
                  (!d.entryHeading || d.entryHeading === sg.label)
              )
            ) {
              return false;
            }
            return true;
          }),
        })),
        entries: sec.entries.map((ent) => {
          const keptOrRevertedBullets: ResumeBullet[] = [];
          const presentIds = new Set<string>();

          for (const bullet of ent.bullets) {
            const unchecked =
              uncheckedByClaimId.get(bullet.id) ??
              uncheckedByNewText.get(bullet.text);

            if (unchecked) {
              if (unchecked.oldText === "") {
                continue;
              }
              const original = currentBulletsById.get(bullet.id);
              const revertedText = (original?.text ?? unchecked.oldText).trim();
              if (revertedText.length > 0) {
                keptOrRevertedBullets.push(
                  original ?? {
                    ...bullet,
                    text: revertedText,
                  }
                );
                presentIds.add(bullet.id);
              }
              continue;
            }

            if (bullet.text.trim().length > 0) {
              keptOrRevertedBullets.push(bullet);
              presentIds.add(bullet.id);
            }
          }

          const currentEntryBullets =
            currentEntryBulletsByEntryId.get(ent.id) ?? [];
          for (const origBullet of currentEntryBullets) {
            if (presentIds.has(origBullet.id)) continue;
            if (
              uncheckedRemovedByClaimId.has(origBullet.id) ||
              uncheckedRemovedByOldText.has(origBullet.text)
            ) {
              if (origBullet.text.trim().length > 0) {
                keptOrRevertedBullets.push(origBullet);
              }
            }
          }

          return {
            ...ent,
            bullets: keptOrRevertedBullets.sort(
              (a, b) => a.sortOrder - b.sortOrder
            ),
          };
        }),
      };
    }),
  };
}

export function AiUpdateForm({
  draftId,
  structuredContent,
  latestEvaluation,
  prefillRequest,
  onBeforePreview,
  onApplyProposedContent,
}: AiUpdateFormProps) {
  const { toast } = useToast();

  const [providerInfo, setProviderInfo] = React.useState<{
    provider: string;
    model: string | null;
    cliCommand: string;
    dataSharingAccepted: boolean;
  } | null>(null);

  React.useEffect(() => {
    let active = true;
    void fetch("/api/settings", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const settings =
          data.settings && typeof data.settings === "object"
            ? (data.settings as Record<string, unknown>)
            : data;
        const ai =
          settings.ai && typeof settings.ai === "object"
            ? (settings.ai as Record<string, unknown>)
            : {};
        setProviderInfo({
          provider:
            typeof ai.provider === "string" ? ai.provider : "none",
          model: typeof ai.model === "string" && ai.model.trim() ? ai.model : null,
          cliCommand:
            typeof ai.cliCommand === "string" ? ai.cliCommand : "",
          dataSharingAccepted: ai.dataSharingAccepted === true,
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const providerLabel = React.useMemo(() => {
    if (!providerInfo || providerInfo.provider === "none") {
      return "No-AI deterministic mode";
    }
    const labels: Record<string, string> = {
      claude: "Claude Code",
      codex: "Codex",
      opencode: "OpenCode",
      agy: "Antigravity",
      gemini: "Gemini",
      custom: providerInfo.cliCommand || "Custom CLI",
      "openai-compatible": "Local OpenAI-compatible",
    };
    const base = labels[providerInfo.provider] ?? providerInfo.provider;
    if (providerInfo.provider === "openai-compatible" && providerInfo.model) {
      return `${base} · ${providerInfo.model}`;
    }
    return providerInfo.model ? `${base} · ${providerInfo.model}` : base;
  }, [providerInfo]);

  const entryOptions = React.useMemo(() => {
    const items: Array<{ id: string; label: string }> = [];
    for (const sec of structuredContent.sections) {
      for (const ent of sec.entries) {
        items.push({
          id: ent.id,
          label: `${sec.title}: ${ent.heading}${ent.subheading ? ` (${ent.subheading})` : ""}`,
        });
      }
    }
    return items;
  }, [structuredContent.sections]);

  const unmetKeywords = React.useMemo(() => {
    return normalizeFocusKeywords([
      ...(latestEvaluation?.missingRequired ?? []),
      ...(latestEvaluation?.missingPreferred ?? []),
      ...(latestEvaluation?.mismatchDiagnosis?.unmatchedRequiredKeywords ?? []),
    ]);
  }, [latestEvaluation]);

  const unmetKeywordsKey = unmetKeywords.join("\u0000");

  const [scope, setScope] = React.useState<AiUpdateScope>(
    () => prefillRequest?.scope ?? "address_gaps"
  );
  const [selectedEntryId, setSelectedEntryId] = React.useState<string>("");
  const targetEntryId = React.useMemo(() => {
    if (
      selectedEntryId &&
      entryOptions.some((opt) => opt.id === selectedEntryId)
    ) {
      return selectedEntryId;
    }
    return entryOptions[0]?.id ?? "";
  }, [entryOptions, selectedEntryId]);

  const [keywordSelection, setKeywordSelection] = React.useState<{
    baseKey: string;
    keywords: string[];
  } | null>(() =>
    prefillRequest && prefillRequest.keywords.length > 0
      ? {
          baseKey: unmetKeywordsKey,
          keywords: normalizeFocusKeywords(prefillRequest.keywords),
        }
      : null
  );
  const selectedKeywords = React.useMemo(() => {
    if (keywordSelection && keywordSelection.baseKey === unmetKeywordsKey) {
      return keywordSelection.keywords;
    }
    return unmetKeywords;
  }, [keywordSelection, unmetKeywords, unmetKeywordsKey]);

  const [instruction, setInstruction] = React.useState<string>(() =>
    prefillRequest
      ? `Address unmet ATS gaps by incorporating these verified keywords where grounded: ${prefillRequest.keywords.slice(0, 8).join(", ")}.`
      : "Surface missing verified skills and strengthen impact phrasing without fabricating any metrics or claims."
  );

  const [previewing, setPreviewing] = React.useState(false);
  const [applying, setApplying] = React.useState(false);
  const [proposal, setProposal] = React.useState<AiUpdateProposalResult | null>(
    null
  );
  const [acceptedDiffIndices, setAcceptedDiffIndices] = React.useState<Set<number>>(
    new Set()
  );

  const toggleKeyword = (kw: string) => {
    const next = selectedKeywords.includes(kw)
      ? selectedKeywords.filter((item) => item !== kw)
      : [...selectedKeywords, kw];
    setKeywordSelection({ baseKey: unmetKeywordsKey, keywords: next });
  };

  const handlePreviewDiff = async () => {
    const trimmed = instruction.trim();
    if (!trimmed) {
      toast({
        title: "Instruction required",
        description: "Describe how you want the AI update to adjust this resume.",
        tone: "warning",
      });
      return;
    }

    if (scope === "selected_entry" && !targetEntryId) {
      toast({
        title: "Select a role or project",
        description: "Choose a target entry before previewing a scoped update.",
        tone: "warning",
      });
      return;
    }

    setPreviewing(true);
    try {
      await onBeforePreview?.();
      const result = await proposeAiResumeUpdate(draftId, {
        scope,
        targetEntryId: scope === "selected_entry" ? targetEntryId : undefined,
        instruction: trimmed,
        focusKeywords: selectedKeywords,
        apply: false,
      });
      setProposal(result);
      setAcceptedDiffIndices(
        new Set(result.diffItems.map((_, idx) => idx))
      );
      if (!result.factualityPassed) {
        toast({
          title: "Grounded factuality check flagged proposal",
          description:
            result.rejectionReason ??
            "One or more proposed edits lacked verified career evidence.",
          tone: "warning",
        });
      }
    } catch (err) {
      toast({
        title: "Could not preview AI update",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setPreviewing(false);
    }
  };

  const handleApplyChanges = async () => {
    if (!proposal || !proposal.factualityPassed) return;
    const delta =
      proposal.currentAtsScore !== null && proposal.projectedAtsScore !== null
        ? Math.round(proposal.projectedAtsScore) -
          Math.round(proposal.currentAtsScore)
        : null;
    if (delta !== null && delta < 0) {
      toast({
        title: "Proposal lowers the ATS score",
        description:
          "Discard or adjust the instruction so the grounded update does not regress the ATS gate.",
        tone: "warning",
      });
      return;
    }
    setApplying(true);
    try {
      const nextContent =
        proposal.diffItems.length > 0
          ? applyAcceptedDiffsToContent(
              structuredContent,
              proposal,
              acceptedDiffIndices
            )
          : proposal.proposedContent;

      await onApplyProposedContent(nextContent);
      setProposal(null);
      toast({
        title: "Accepted AI changes applied",
        description: "Previous state saved to Undo history.",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not apply changes",
        description: err instanceof Error ? err.message : "Save failed.",
        tone: "danger",
      });
    } finally {
      setApplying(false);
    }
  };

  const scoreDelta =
    proposal &&
    proposal.currentAtsScore !== null &&
    proposal.projectedAtsScore !== null
      ? Math.round(proposal.projectedAtsScore) - Math.round(proposal.currentAtsScore)
      : null;

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-[8px] border border-[#DAD9D2] bg-[#FBFAF7] p-3.5">
        <div>
          <h3 className="text-[13px] font-semibold text-[#22231F]">
            Grounded AI Update Form
          </h3>
          <p className="mt-0.5 text-[12px] text-[#55584F]">
            Propose targeted edits constrained strictly to verified Master Resume
            facts. Review every line and projected ATS delta before applying.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-[6px] border border-[#DAD9D2] bg-[#F5F4F0] px-2.5 py-2 text-[11px] text-[#55584F]">
          <span className="font-medium text-[#22231F]">Model &amp; provider</span>
          <span className="rounded-full border border-[#DAD9D2] bg-[#FBFAF7] px-2 py-0.5 font-data text-[11px] text-[#22231F]">
            {providerLabel}
          </span>
          {providerInfo && providerInfo.provider !== "none" && !providerInfo.dataSharingAccepted ? (
            <span className="text-[#A15C1E]">Data-sharing consent required</span>
          ) : null}
          <Link
            href="/settings"
            className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-[#416653] hover:underline"
          >
            Configure in Settings
          </Link>
        </div>

        {/* Scoped Target Selector */}
        <div className="space-y-1.5">
          <label className="block text-[12px] font-medium text-[#22231F]">
            Target scope
          </label>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {SCOPE_OPTIONS.map((opt) => {
              const active = scope === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setScope(opt.value)}
                  className={cn(
                    "flex flex-col items-start rounded-[6px] border p-2.5 text-left transition-colors",
                    active
                      ? "border-[#416653] bg-[#E9F0EC]/70"
                      : "border-[#DAD9D2] bg-[#F5F4F0] hover:bg-[#ECEBE6]"
                  )}
                >
                  <span className="text-[12px] font-semibold text-[#22231F]">
                    {opt.label}
                  </span>
                  <span className="mt-0.5 text-[11px] leading-snug text-[#55584F]">
                    {opt.description}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Entry Picker for Selected Entry Scope */}
        {scope === "selected_entry" ? (
          <div className="space-y-1.5">
            <label className="block text-[12px] font-medium text-[#22231F]">
              Target role or project
            </label>
            <Select value={targetEntryId} onValueChange={setSelectedEntryId}>
              <SelectTrigger className="h-8 text-[12px]">
                <SelectValue placeholder="Choose role or project..." />
              </SelectTrigger>
              <SelectContent>
                {entryOptions.map((opt) => (
                  <SelectItem key={opt.id} value={opt.id}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {/* Quick Instruction Chips */}
        <div className="space-y-1.5">
          <span className="block text-[12px] font-medium text-[#22231F]">
            Quick instructions
          </span>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_INSTRUCTION_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => {
                  if (chip.scope) setScope(chip.scope);
                  setInstruction(chip.instruction);
                }}
                className="rounded-[4px] border border-[#DAD9D2] bg-[#F5F4F0] px-2 py-1 text-[11px] font-medium text-[#22231F] hover:border-[#416653] hover:bg-[#E9F0EC]/60"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* Pre-checked Unmet ATS Keywords Checklist */}
        {unmetKeywords.length > 0 ? (
          <div className="space-y-1.5 rounded-[6px] border border-[#DAD9D2] bg-[#F5F4F0] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[#22231F]">
                Unmet ATS keywords to address ({selectedKeywords.length}/
                {unmetKeywords.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  setKeywordSelection({
                    baseKey: unmetKeywordsKey,
                    keywords:
                      selectedKeywords.length === unmetKeywords.length
                        ? []
                        : unmetKeywords,
                  })
                }
                className="text-[11px] font-medium text-[#416653] hover:underline"
              >
                {selectedKeywords.length === unmetKeywords.length
                  ? "Clear all"
                  : "Select all"}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {unmetKeywords.map((kw) => {
                const checked = selectedKeywords.includes(kw);
                return (
                  <label
                    key={kw}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border px-2 py-0.5 font-mono text-[11px]",
                      checked
                        ? "border-[#416653] bg-[#E9F0EC] text-[#22231F]"
                        : "border-[#DAD9D2] bg-[#FBFAF7] text-[#55584F]"
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleKeyword(kw)}
                      className="h-3 w-3 accent-[#416653]"
                    />
                    <span>{kw}</span>
                  </label>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Custom Instruction Textarea */}
        <div className="space-y-1.5">
          <label
            htmlFor="ai-update-instruction"
            className="block text-[12px] font-medium text-[#22231F]"
          >
            Custom instruction
          </label>
          <Textarea
            id="ai-update-instruction"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={3}
            placeholder="Describe exact adjustments (e.g., rewrite summary for Staff Backend focus using verified Go & distributed systems experience)..."
            className="min-h-[76px] text-[12px]"
          />
        </div>

        <div className="flex items-center justify-end gap-2">
          <Button
            variant="primary"
            size="sm"
            loading={previewing}
            onClick={() => void handlePreviewDiff()}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Preview Grounded Diff</span>
          </Button>
        </div>
      </div>

      {/* Side-by-Side Grounded Diff Review Card */}
      {proposal ? (
        <div className="space-y-3 rounded-[8px] border border-[#DAD9D2] bg-[#FBFAF7] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DAD9D2] pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-[13px] font-semibold text-[#22231F]">
                Grounded Diff Review
              </h4>
              {proposal.factualityPassed ? (
                <Badge tone="accent" className="text-[11px]">
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  Factuality Passed
                </Badge>
              ) : (
                <Badge tone="danger" className="text-[11px]">
                  <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                  Factuality Rejected
                </Badge>
              )}
            </div>

            {proposal.currentAtsScore !== null &&
            proposal.projectedAtsScore !== null ? (
              <div className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#DAD9D2] bg-[#F5F4F0] px-2.5 py-1 font-mono text-[12px] font-semibold tabular-nums text-[#22231F]">
                <span>{Math.round(proposal.currentAtsScore)}</span>
                <ArrowRight className="h-3 w-3 text-[#55584F]" aria-hidden="true" />
                <span className="text-[#416653]">
                  {Math.round(proposal.projectedAtsScore)}
                </span>
                {scoreDelta !== null ? (
                  <span
                    className={cn(
                      "text-[11px]",
                      scoreDelta > 0
                        ? "text-[#416653]"
                        : scoreDelta < 0
                          ? "text-[#A33B32]"
                          : "text-[#55584F]"
                    )}
                  >
                    ({scoreDelta >= 0 ? `+${scoreDelta}` : scoreDelta})
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          {!proposal.factualityPassed ? (
            <div className="flex items-start gap-2 rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] p-2.5 text-[12px] text-[#A33B32]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {proposal.rejectionReason ??
                  "Proposal violated zero-hallucination verification rules and cannot be applied."}
              </span>
            </div>
          ) : null}

          {proposal.diffItems.length === 0 ? (
            <p className="text-[12px] text-[#55584F]">
              No textual line diffs returned. You can still apply the projected
              structural adjustment or adjust your instruction.
            </p>
          ) : (
            <div className="space-y-2.5">
              {proposal.diffItems.map((diff, idx) => {
                const accepted = acceptedDiffIndices.has(idx);
                return (
                  <div
                    key={`${diff.claimId ?? diff.sectionTitle}-${idx}`}
                    className={cn(
                      "space-y-2 rounded-[6px] border p-2.5 text-[12px]",
                      accepted
                        ? "border-[#416653]/60 bg-[#F5F4F0]"
                        : "border-[#DAD9D2] bg-[#FBFAF7] opacity-70"
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-[#22231F]">
                        <input
                          type="checkbox"
                          checked={accepted}
                          onChange={() =>
                            setAcceptedDiffIndices((prev) => {
                              const next = new Set(prev);
                              if (next.has(idx)) next.delete(idx);
                              else next.add(idx);
                              return next;
                            })
                          }
                          className="h-3.5 w-3.5 accent-[#416653]"
                        />
                        <span>
                          {diff.sectionTitle}
                          {diff.entryHeading ? ` · ${diff.entryHeading}` : ""}
                        </span>
                      </label>

                      <div className="flex flex-wrap gap-1">
                        {diff.evidenceRefs.map((ref, rIdx) => (
                          <Badge
                            key={`${ref.factType}:${ref.factId}-${rIdx}`}
                            tone="accent"
                            className="font-mono text-[10px]"
                          >
                            Master Fact: {ref.factType}:{ref.factId.slice(0, 8)}
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="rounded-[4px] border border-[#E4B8B4] bg-[#F8EAE8]/60 p-2">
                        <div className="mb-1 font-mono text-[10px] font-semibold uppercase text-[#A33B32]">
                          Old
                        </div>
                        <p className="text-[12px] leading-relaxed text-[#22231F]">
                          {diff.oldText || "—"}
                        </p>
                      </div>
                      <div className="rounded-[4px] border border-[#C4D6CA] bg-[#E9F0EC]/70 p-2">
                        <div className="mb-1 font-mono text-[10px] font-semibold uppercase text-[#416653]">
                          Proposed
                        </div>
                        <p className="text-[12px] leading-relaxed text-[#22231F]">
                          {diff.newText}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#DAD9D2] pt-2.5">
            {scoreDelta !== null && scoreDelta < 0 ? (
              <p className="mr-auto text-[11px] text-[#A33B32]">
                This proposal would lower the projected ATS score by{" "}
                {Math.abs(scoreDelta)}. Discard or adjust the instruction.
              </p>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              disabled={applying}
              onClick={() => setProposal(null)}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Discard</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={applying}
              disabled={
                !proposal.factualityPassed ||
                (scoreDelta !== null && scoreDelta < 0) ||
                (proposal.diffItems.length > 0 && acceptedDiffIndices.size === 0)
              }
              onClick={() => void handleApplyChanges()}
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Apply accepted changes</span>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

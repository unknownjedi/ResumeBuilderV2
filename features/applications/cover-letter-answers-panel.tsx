"use client";

import * as React from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  FileCode2,
  FileDown,
  FileText,
  Link2,
  Plus,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  PdfPreviewViewer,
  type PdfPreviewViewerError,
} from "@/components/documents/pdf-preview-viewer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { getCareerProfile } from "@/features/career-profile/api";
import type { CareerProfilePayload, EvidenceTargetType } from "@/features/career-profile/types";
import { formatShortDate } from "@/features/job-discovery/types";
import { ResumeApiError } from "@/features/resume-builder/api";
import type { ExportFormat, ResumeEvidenceRef } from "@/features/resume-builder/types";
import {
  exportApplicationAnswers,
  exportCoverLetter,
  fetchCoverLetterPdfPreview,
  generateApplicationAnswers,
  generateCoverLetter,
  saveAnswerToAnswerBank,
  updateApplicationAnswer,
  updateCoverLetter,
} from "./api";
import {
  buildClientCoverLetterPreviewHtml,
  COVER_LETTER_LENGTHS,
  COVER_LETTER_TONES,
  coverLetterToPlainText,
  isSensitiveApplicationPrompt,
  STANDARD_APPLICATION_PROMPTS,
  type ApplicationAnswerRecord,
  type CoverLetterLength,
  type CoverLetterRecord,
  type CoverLetterStructuredContent,
  type CoverLetterTone,
} from "./types";

export interface CoverLetterAnswersPanelProps {
  jobId: string;
  searchProfileId: string;
  applicationId: string;
  companyName?: string;
  roleTitle?: string;
  coverLetter: CoverLetterRecord | null;
  answers: ApplicationAnswerRecord[];
  onCoverLetterUpdated: (coverLetter: CoverLetterRecord) => void;
  onAnswersUpdated: (answers: ApplicationAnswerRecord[]) => void;
}

interface MasterStoryOption {
  key: string;
  factType: EvidenceTargetType;
  factId: string;
  label: string;
  summary: string;
  evidenceLinkId: string | null;
}

function triggerDownload(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function buildMasterStoryOptions(
  profile: CareerProfilePayload | null
): MasterStoryOption[] {
  if (!profile) return [];
  const linkByTarget = new Map<string, string>();
  for (const link of profile.evidenceLinks) {
    if (link.verificationStatus !== "rejected") {
      const k = `${link.targetType}:${link.targetId}`;
      if (!linkByTarget.has(k)) linkByTarget.set(k, link.id);
    }
  }

  const stories: MasterStoryOption[] = [];
  for (const exp of profile.experiences) {
    if (exp.verificationStatus !== "verified") continue;
    const text = exp.description?.trim() || `${exp.title} at ${exp.employer}`;
    stories.push({
      key: `experience:${exp.id}`,
      factType: "experience",
      factId: exp.id,
      label: `${exp.title} · ${exp.employer}`,
      summary: text,
      evidenceLinkId: linkByTarget.get(`experience:${exp.id}`) ?? null,
    });
  }
  for (const proj of profile.projects) {
    if (proj.verificationStatus !== "verified") continue;
    const text = (
      proj.outcomes ||
      proj.description ||
      proj.roleContribution ||
      proj.name
    ).trim();
    stories.push({
      key: `project:${proj.id}`,
      factType: "project",
      factId: proj.id,
      label: `Project · ${proj.name}`,
      summary: text,
      evidenceLinkId: linkByTarget.get(`project:${proj.id}`) ?? null,
    });
  }
  for (const ach of profile.achievements) {
    if (ach.verificationStatus !== "verified") continue;
    stories.push({
      key: `achievement:${ach.id}`,
      factType: "achievement",
      factId: ach.id,
      label: `Achievement`,
      summary: ach.text.trim(),
      evidenceLinkId: linkByTarget.get(`achievement:${ach.id}`) ?? null,
    });
  }
  return stories;
}

export function CoverLetterAnswersPanel({
  jobId,
  searchProfileId,
  applicationId,
  companyName,
  roleTitle,
  coverLetter,
  answers,
  onCoverLetterUpdated,
  onAnswersUpdated,
}: CoverLetterAnswersPanelProps) {
  const { toast } = useToast();

  // Cover letter local state
  const [tone, setTone] = React.useState<CoverLetterTone>("balanced");
  const [length, setLength] = React.useState<CoverLetterLength>("medium");
  const [structuredEdit, setStructuredEdit] = React.useState<{
    id: string;
    baseHash: string;
    content: CoverLetterStructuredContent;
  } | null>(null);
  const [previewMode, setPreviewMode] = React.useState<"html" | "pdf">("html");
  const [showStoryPicker, setShowStoryPicker] = React.useState(false);
  const [selectedStoryFactIds, setSelectedStoryFactIds] = React.useState<
    string[]
  >([]);
  const [careerProfile, setCareerProfile] =
    React.useState<CareerProfilePayload | null>(null);
  const [loadingStories, setLoadingStories] = React.useState(true);

  const [generatingLetter, setGeneratingLetter] = React.useState(false);
  const [aiProviderInfo, setAiProviderInfo] = React.useState<{
    provider: string;
    dataSharingAccepted: boolean;
  } | null>(null);
  const [savingLetter, setSavingLetter] = React.useState(false);
  const [exportingLetterFormat, setExportingLetterFormat] =
    React.useState<ExportFormat | null>(null);
  const [pdfMissingNotice, setPdfMissingNotice] = React.useState<{
    coverLetterId: string;
    message: string;
  } | null>(null);

  const [pdfPreviewBytes, setPdfPreviewBytes] =
    React.useState<Uint8Array | null>(null);
  const [pdfPreviewLoading, setPdfPreviewLoading] = React.useState(false);
  const [pdfPreviewError, setPdfPreviewError] =
    React.useState<PdfPreviewViewerError | null>(null);
  const [pdfPreviewMeta, setPdfPreviewMeta] = React.useState<{
    pageCount?: number;
    charCount?: number;
    warnings: string[];
  }>({ warnings: [] });
  const [pdfPreviewNonce, setPdfPreviewNonce] = React.useState(0);

  // Answers local state
  const [selectedPromptKeys, setSelectedPromptKeys] = React.useState<string[]>([
    "why_this_role",
    "why_good_fit",
  ]);
  const [customPrompt, setCustomPrompt] = React.useState("");
  const [generatingAnswers, setGeneratingAnswers] = React.useState(false);
  const [answerEdits, setAnswerEdits] = React.useState<
    Record<string, { baseText: string; draftText: string }>
  >({});
  const [savingAnswerIds, setSavingAnswerIds] = React.useState<
    Record<string, boolean>
  >({});
  const [savingToBankIds, setSavingToBankIds] = React.useState<
    Record<string, boolean>
  >({});
  const [exportingAnswersFormat, setExportingAnswersFormat] = React.useState<
    "txt" | "md" | null
  >(null);

  React.useEffect(() => {
    let active = true;
    void getCareerProfile()
      .then((profile) => {
        if (active) setCareerProfile(profile);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoadingStories(false);
      });
    return () => {
      active = false;
    };
  }, []);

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
        setAiProviderInfo({
          provider: typeof ai.provider === "string" ? ai.provider : "none",
          dataSharingAccepted: ai.dataSharingAccepted === true,
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const deterministicCoverLetterGeneration = Boolean(
    aiProviderInfo &&
      (aiProviderInfo.provider === "none" || !aiProviderInfo.dataSharingAccepted)
  );

  const masterStories = React.useMemo(
    () => buildMasterStoryOptions(careerProfile),
    [careerProfile]
  );

  const effectiveContent: CoverLetterStructuredContent | null =
    React.useMemo(() => {
      if (!coverLetter) return null;
      if (
        structuredEdit &&
        structuredEdit.id === coverLetter.id &&
        structuredEdit.baseHash === coverLetter.contentHash
      ) {
        return structuredEdit.content;
      }
      return coverLetter.structuredContent;
    }, [coverLetter, structuredEdit]);

  const letterDraftText = effectiveContent
    ? coverLetterToPlainText(effectiveContent)
    : "";
  const letterDirty = Boolean(
    coverLetter &&
      effectiveContent &&
      letterDraftText !== coverLetter.text
  );
  const pdfMissingMessage =
    coverLetter && pdfMissingNotice?.coverLetterId === coverLetter.id
      ? pdfMissingNotice.message
      : null;

  const updateDraftContent = (
    updater: (prev: CoverLetterStructuredContent) => CoverLetterStructuredContent
  ) => {
    if (!coverLetter || !effectiveContent) return;
    setStructuredEdit({
      id: coverLetter.id,
      baseHash: coverLetter.contentHash,
      content: updater(effectiveContent),
    });
  };

  // Debounced Cover Letter PDF Preview
  React.useEffect(() => {
    if (previewMode !== "pdf" || !coverLetter || !effectiveContent) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      const nonEmptyParagraphs = effectiveContent.paragraphs.filter(
        (p) => p.text.trim().length > 0
      );
      const sanitizedContent: CoverLetterStructuredContent = {
        ...effectiveContent,
        paragraphs: nonEmptyParagraphs,
      };
      const plainText = coverLetterToPlainText(sanitizedContent);
      setPdfPreviewLoading(true);
      setPdfPreviewError(null);
      void fetchCoverLetterPdfPreview(
        coverLetter.id,
        nonEmptyParagraphs.length > 0
          ? {
              structuredContent: sanitizedContent,
              text: plainText,
            }
          : {
              text: plainText || undefined,
            },
        controller.signal
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          setPdfPreviewBytes(res.pdfBytes);
          setPdfPreviewMeta({
            pageCount: res.pageCount,
            charCount: res.charCount,
            warnings: res.warnings,
          });
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          const installCommand =
            err instanceof ResumeApiError &&
            typeof err.details?.installCommand === "string"
              ? err.details.installCommand
              : err instanceof ResumeApiError &&
                  err.code === "PDF_BROWSER_MISSING"
                ? "npm run setup:pdf-browser"
                : undefined;
          setPdfPreviewError({
            message:
              err instanceof Error
                ? err.message
                : "Failed to render cover letter PDF preview.",
            installCommand,
          });
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setPdfPreviewLoading(false);
          }
        });
    }, 450);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [coverLetter, effectiveContent, pdfPreviewNonce, previewMode]);

  const htmlPreviewSrcDoc = React.useMemo(() => {
    if (!effectiveContent) return "";
    return buildClientCoverLetterPreviewHtml(effectiveContent, {
      senderName: careerProfile?.profile?.fullName ?? null,
      senderEmail: careerProfile?.profile?.email ?? null,
      senderPhone: careerProfile?.profile?.phone ?? null,
      senderLocation: careerProfile?.profile?.location ?? null,
      dateText: coverLetter?.createdAt?.slice(0, 10) ?? null,
      companyName: companyName ?? null,
      roleTitle: roleTitle ?? null,
    });
  }, [
    careerProfile?.profile,
    companyName,
    coverLetter?.createdAt,
    effectiveContent,
    roleTitle,
  ]);

  const handleGenerateCoverLetter = async () => {
    setGeneratingLetter(true);
    setPdfMissingNotice(null);
    try {
      const created = await generateCoverLetter(jobId, {
        searchProfileId,
        applicationId,
        tone,
        length,
        regenerate: Boolean(coverLetter),
        ...(selectedStoryFactIds.length > 0
          ? { storyFactIds: selectedStoryFactIds }
          : {}),
      });
      onCoverLetterUpdated(created);
      setStructuredEdit(null);
      toast({
        title: coverLetter ? "Cover letter regenerated" : "Cover letter generated",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not generate cover letter",
        description: err instanceof Error ? err.message : "Generation failed.",
        tone: "danger",
      });
    } finally {
      setGeneratingLetter(false);
    }
  };

  const handleSaveCoverLetter = async () => {
    if (!coverLetter || !effectiveContent) return;
    const sanitizedContent: CoverLetterStructuredContent = {
      ...effectiveContent,
      paragraphs: effectiveContent.paragraphs.filter(
        (p) => p.text.trim().length > 0
      ),
    };
    setSavingLetter(true);
    try {
      const updated = await updateCoverLetter(coverLetter.id, {
        text: coverLetterToPlainText(sanitizedContent),
        structuredContent: sanitizedContent,
        userEditedState: "user_edited",
      });
      onCoverLetterUpdated(updated);
      setStructuredEdit(null);
      toast({
        title: "Cover letter saved",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not save cover letter",
        description: err instanceof Error ? err.message : "Save failed.",
        tone: "danger",
      });
    } finally {
      setSavingLetter(false);
    }
  };

  const handleExportCoverLetter = async (format: ExportFormat) => {
    if (!coverLetter || !effectiveContent) return;
    setExportingLetterFormat(format);
    setPdfMissingNotice(null);
    try {
      if (letterDirty) {
        const sanitizedContent: CoverLetterStructuredContent = {
          ...effectiveContent,
          paragraphs: effectiveContent.paragraphs.filter(
            (p) => p.text.trim().length > 0
          ),
        };
        const saved = await updateCoverLetter(coverLetter.id, {
          text: coverLetterToPlainText(sanitizedContent),
          structuredContent: sanitizedContent,
          userEditedState: "user_edited",
        });
        onCoverLetterUpdated(saved);
        setStructuredEdit(null);
      }

      const res = await exportCoverLetter(coverLetter.id, format);
      if (res.downloadUrl) {
        triggerDownload(res.downloadUrl);
      }
      toast({
        title: `Cover letter exported (${format.toUpperCase()})`,
        tone: "accent",
      });
    } catch (err) {
      if (
        err instanceof ResumeApiError &&
        err.code === "PDF_BROWSER_MISSING"
      ) {
        setPdfMissingNotice({
          coverLetterId: coverLetter.id,
          message: err.message,
        });
        toast({
          title: "PDF browser runtime missing",
          description: "Run `npm run setup:pdf-browser` to enable PDF export.",
          tone: "warning",
        });
      } else {
        toast({
          title: `Could not export cover letter`,
          description: err instanceof Error ? err.message : "Export failed.",
          tone: "danger",
        });
      }
    } finally {
      setExportingLetterFormat(null);
    }
  };

  const toggleStoryFactSelection = (factId: string) => {
    setSelectedStoryFactIds((prev) =>
      prev.includes(factId)
        ? prev.filter((id) => id !== factId)
        : [...prev, factId]
    );
  };

  const handleSpotlightStory = (story: MasterStoryOption) => {
    setSelectedStoryFactIds((prev) =>
      prev.includes(story.factId) ? prev : [...prev, story.factId]
    );
    if (!coverLetter) {
      toast({
        title: `Selected "${story.label}" for cover letter generation`,
        tone: "accent",
      });
      return;
    }
    const ref: ResumeEvidenceRef = {
      factType: story.factType,
      factId: story.factId,
      excerpt: story.summary.slice(0, 160),
      label: story.label,
      evidenceLinkId: story.evidenceLinkId,
    };
    const snippet = `In my work as ${story.label}, ${story.summary}`;
    updateDraftContent((prev) => ({
      ...prev,
      paragraphs: [
        ...prev.paragraphs,
        {
          id: `p-${prev.paragraphs.length + 1}-${Date.now().toString(36)}`,
          text: snippet,
          evidenceRefs: [ref],
        },
      ],
    }));
    toast({
      title: `Inserted Master Story: ${story.label}`,
      tone: "accent",
    });
  };

  const handleTogglePromptKey = (key: string) => {
    setSelectedPromptKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleGenerateAnswers = async () => {
    const trimmedCustom = customPrompt.trim();
    if (selectedPromptKeys.length === 0 && !trimmedCustom) {
      toast({
        title: "Select at least one prompt",
        description: "Choose a standard question or enter a custom prompt.",
        tone: "warning",
      });
      return;
    }

    if (
      trimmedCustom &&
      isSensitiveApplicationPrompt("custom", trimmedCustom)
    ) {
      toast({
        title: "Sensitive question flagged for manual input",
        description:
          "Work authorization, visa, legal, and demographic questions are never auto-filled.",
        tone: "warning",
      });
    }

    setGeneratingAnswers(true);
    try {
      const generated = await generateApplicationAnswers(jobId, {
        searchProfileId,
        applicationId,
        promptKeys: selectedPromptKeys,
        customPrompt: trimmedCustom || undefined,
      });

      const mergedById = new Map<string, ApplicationAnswerRecord>();
      for (const existing of answers) mergedById.set(existing.id, existing);
      for (const next of generated) mergedById.set(next.id, next);
      onAnswersUpdated(Array.from(mergedById.values()));
      setCustomPrompt("");
      toast({
        title: `Prepared ${generated.length} application ${generated.length === 1 ? "answer" : "answers"}`,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not prepare application answers",
        description: err instanceof Error ? err.message : "Generation failed.",
        tone: "danger",
      });
    } finally {
      setGeneratingAnswers(false);
    }
  };

  const getAnswerDraftText = (ans: ApplicationAnswerRecord): string => {
    const entry = answerEdits[ans.id];
    if (entry && entry.baseText === ans.answerText) {
      return entry.draftText;
    }
    return ans.answerText;
  };

  const handleSaveAnswer = async (ans: ApplicationAnswerRecord) => {
    const nextText = getAnswerDraftText(ans);
    setSavingAnswerIds((prev) => ({ ...prev, [ans.id]: true }));
    try {
      const updated = await updateApplicationAnswer(ans.id, {
        answerText: nextText,
        userEditedState: "user_edited",
      });
      onAnswersUpdated(
        answers.map((item) => (item.id === ans.id ? updated : item))
      );
      setAnswerEdits((prev) => {
        const copy = { ...prev };
        delete copy[ans.id];
        return copy;
      });
      toast({
        title: "Application answer saved",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not save answer",
        description: err instanceof Error ? err.message : "Save failed.",
        tone: "danger",
      });
    } finally {
      setSavingAnswerIds((prev) => {
        const copy = { ...prev };
        delete copy[ans.id];
        return copy;
      });
    }
  };

  const handleSaveAnswerToBank = async (ans: ApplicationAnswerRecord) => {
    const text = getAnswerDraftText(ans);
    if (!text.trim()) {
      toast({
        title: "Answer is empty",
        description: "Write an answer before saving it to the bank.",
        tone: "warning",
      });
      return;
    }
    setSavingToBankIds((prev) => ({ ...prev, [ans.id]: true }));
    try {
      const { entry, created } = await saveAnswerToAnswerBank({
        question: ans.promptText,
        answerText: text,
        sourceApplicationId: ans.applicationId,
      });
      toast({
        title: created ? "Saved to answer bank" : "Answer bank entry updated",
        description: entry.question,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not save to answer bank",
        description: err instanceof Error ? err.message : "Save failed.",
        tone: "danger",
      });
    } finally {
      setSavingToBankIds((prev) => {
        const copy = { ...prev };
        delete copy[ans.id];
        return copy;
      });
    }
  };

  const handleExportAnswers = async (format: "txt" | "md") => {
    const answerIds = answers
      .filter((a) => getAnswerDraftText(a).trim().length > 0)
      .map((a) => a.id);
    if (answerIds.length === 0) {
      toast({
        title: "No non-empty answers to export",
        tone: "warning",
      });
      return;
    }
    setExportingAnswersFormat(format);
    try {
      const res = await exportApplicationAnswers({ answerIds, format });
      if (res.downloadUrl) {
        triggerDownload(res.downloadUrl);
      }
      toast({
        title: `Exported answers (${format.toUpperCase()})`,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not export answers",
        description: err instanceof Error ? err.message : "Export failed.",
        tone: "danger",
      });
    } finally {
      setExportingAnswersFormat(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* 2-Pane Cover Letter Mini-Studio */}
      <section
        id="cover-letter"
        className="space-y-3 scroll-mt-20 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Tailored cover letter studio
            </h4>
            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
              Grounded only in your verified career profile and disclosed job
              details — never fabricated company research.
            </p>
          </div>
          {coverLetter ? (
            <div className="flex items-center gap-1.5">
              <Badge tone="neutral" className="font-data text-[11px]">
                {coverLetter.userEditedState}
              </Badge>
              {coverLetter.evidenceRefs.length > 0 ? (
                <Badge tone="accent" className="font-data text-[11px]">
                  <Link2 className="h-3 w-3" aria-hidden="true" />
                  {coverLetter.evidenceRefs.length} facts
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Generation & AI Polish Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={tone}
            onValueChange={(v) => setTone(v as CoverLetterTone)}
          >
            <SelectTrigger className="h-8 w-[124px] text-[12px]">
              <SelectValue placeholder="Tone" />
            </SelectTrigger>
            <SelectContent>
              {COVER_LETTER_TONES.map((t) => (
                <SelectItem key={t} value={t}>
                  Tone: {t}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={length}
            onValueChange={(v) => setLength(v as CoverLetterLength)}
          >
            <SelectTrigger className="h-8 w-[132px] text-[12px]">
              <SelectValue placeholder="Length" />
            </SelectTrigger>
            <SelectContent>
              {COVER_LETTER_LENGTHS.map((l) => (
                <SelectItem key={l} value={l}>
                  Length: {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            variant="secondary"
            size="sm"
            loading={generatingLetter}
            onClick={() => void handleGenerateCoverLetter()}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            {coverLetter
              ? deterministicCoverLetterGeneration
                ? "Regenerate (deterministic)"
                : "AI Polish / Regenerate"
              : deterministicCoverLetterGeneration
                ? "Generate cover letter (deterministic)"
                : "Generate cover letter"}
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowStoryPicker((v) => !v)}
            aria-expanded={showStoryPicker}
          >
            <BookOpen className="h-3.5 w-3.5 text-[#416653]" aria-hidden="true" />
            <span>
              Master Story Spotlight ({masterStories.length}
              {selectedStoryFactIds.length > 0
                ? ` · ${selectedStoryFactIds.length} selected`
                : ""}
              )
            </span>
          </Button>
        </div>

        {deterministicCoverLetterGeneration ? (
          <p className="rounded-[6px] border border-[#DFC99B] bg-[#F5EFE2] px-3 py-2 text-[11px] text-[#55584F]">
            No AI provider is active, so generation uses verified deterministic
            drafting. Configure an AI provider in Settings to enable AI polish.
          </p>
        ) : null}

        {/* Master Story Spotlight Picker */}
        {showStoryPicker ? (
          <div className="space-y-2 rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[#22231F]">
                Verified Master Stories (select for AI generation or click to append)
              </span>
              <span className="text-[11px] text-[#55584F]">
                Only verified facts shown
              </span>
            </div>
            {loadingStories ? (
              <p className="text-[12px] text-[#55584F]">
                Loading verified Master Resume facts…
              </p>
            ) : masterStories.length === 0 ? (
              <p className="text-[12px] text-[#55584F]">
                No verified experiences, projects, or achievements found in Master
                Profile.
              </p>
            ) : (
              <div className="grid max-h-[190px] gap-2 overflow-y-auto sm:grid-cols-2">
                {masterStories.map((story) => {
                  const isSelected = selectedStoryFactIds.includes(story.factId);
                  return (
                    <div
                      key={story.key}
                      className={cn(
                        "flex flex-col gap-1.5 rounded-[5px] border p-2 text-left transition-colors",
                        isSelected
                          ? "border-[#416653] bg-[#E9F0EC]/70"
                          : "border-[#DAD9D2] bg-[#F5F4F0] hover:border-[#416653]"
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-1.5">
                        <label className="inline-flex min-w-0 cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() =>
                              toggleStoryFactSelection(story.factId)
                            }
                            aria-label={`Include ${story.label} in cover letter`}
                            className="h-3.5 w-3.5 shrink-0 accent-[#416653]"
                          />
                          <span className="truncate text-[11px] font-semibold text-[#22231F]">
                            {story.label}
                          </span>
                        </label>
                        {coverLetter ? (
                          <button
                            type="button"
                            onClick={() => handleSpotlightStory(story)}
                            className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-[#416653] hover:bg-white"
                            title="Append grounded paragraph"
                          >
                            <Plus className="h-3 w-3" aria-hidden="true" />
                            <span>Append</span>
                          </button>
                        ) : null}
                      </div>
                      <p className="line-clamp-2 text-[11px] text-[#55584F]">
                        {story.summary}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {coverLetter && effectiveContent ? (
          <div className="grid gap-4 min-[1050px]:grid-cols-2 min-[1050px]:items-start">
            {/* Left Pane: Paragraph Editor & Save/Export Controls */}
            <div className="space-y-3">
              <div className="space-y-2.5 rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[#55584F]">
                    Greeting
                  </label>
                  <Input
                    value={effectiveContent.greeting}
                    onChange={(e) =>
                      updateDraftContent((prev) => ({
                        ...prev,
                        greeting: e.target.value,
                      }))
                    }
                    className="h-8 text-[12px]"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#55584F]">
                      Body paragraphs ({effectiveContent.paragraphs.length})
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() =>
                        updateDraftContent((prev) => ({
                          ...prev,
                          paragraphs: [
                            ...prev.paragraphs,
                            {
                              id: `p-${prev.paragraphs.length + 1}-${Date.now().toString(36)}`,
                              text: "",
                              evidenceRefs: [],
                            },
                          ],
                        }))
                      }
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      Add paragraph
                    </Button>
                  </div>

                  {effectiveContent.paragraphs.map((para, pIdx) => (
                    <div
                      key={para.id}
                      className="space-y-1.5 rounded-[5px] border border-[#DAD9D2] bg-[#F5F4F0] p-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] font-semibold uppercase text-[#55584F]">
                            Paragraph {pIdx + 1}
                          </span>
                          {para.evidenceRefs.length > 0 ? (
                            <Badge tone="accent" className="font-mono text-[10px]">
                              {para.evidenceRefs.length} facts
                            </Badge>
                          ) : null}
                        </div>
                        {effectiveContent.paragraphs.length > 1 ? (
                          <button
                            type="button"
                            onClick={() =>
                              updateDraftContent((prev) => ({
                                ...prev,
                                paragraphs: prev.paragraphs.filter(
                                  (item) => item.id !== para.id
                                ),
                              }))
                            }
                            aria-label={`Remove paragraph ${pIdx + 1}`}
                            className="rounded p-1 text-[#55584F] hover:bg-[#ECEBE6] hover:text-[#A33B32]"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>

                      <Textarea
                        value={para.text}
                        onChange={(e) => {
                          const nextText = e.target.value;
                          updateDraftContent((prev) => ({
                            ...prev,
                            paragraphs: prev.paragraphs.map((item) =>
                              item.id === para.id
                                ? { ...item, text: nextText }
                                : item
                            ),
                          }));
                        }}
                        rows={4}
                        aria-label={`Cover letter paragraph ${pIdx + 1}`}
                        className="min-h-[82px] bg-white text-[13px] leading-relaxed"
                      />
                    </div>
                  ))}
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[#55584F]">
                      Closing
                    </label>
                    <Input
                      value={effectiveContent.closing}
                      onChange={(e) =>
                        updateDraftContent((prev) => ({
                          ...prev,
                          closing: e.target.value,
                        }))
                      }
                      className="h-8 text-[12px]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[#55584F]">
                      Signature
                    </label>
                    <Input
                      value={effectiveContent.signature}
                      onChange={(e) =>
                        updateDraftContent((prev) => ({
                          ...prev,
                          signature: e.target.value,
                        }))
                      }
                      className="h-8 text-[12px]"
                    />
                  </div>
                </div>
              </div>

              {pdfMissingMessage ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[6px] border border-[#DFC99B] bg-[#F5EFE2] p-2.5 text-[12px]"
                >
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]"
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    <div className="font-medium text-[var(--text-primary)]">
                      PDF browser runtime missing
                    </div>
                    <div className="text-[var(--text-secondary)]">
                      {pdfMissingMessage} Run{" "}
                      <code className="inline-flex items-center gap-1 rounded bg-[var(--surface-raised)] px-1.5 py-0.5 font-data">
                        <Terminal className="h-3 w-3" aria-hidden="true" />
                        npm run setup:pdf-browser
                      </code>{" "}
                      to export PDFs.
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    loading={savingLetter}
                    disabled={!letterDirty}
                    onClick={() => void handleSaveCoverLetter()}
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    {letterDirty ? "Save cover letter" : "Saved"}
                  </Button>
                  <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                    Updated {formatShortDate(coverLetter.updatedAt)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    loading={exportingLetterFormat === "docx"}
                    disabled={exportingLetterFormat !== null}
                    onClick={() => void handleExportCoverLetter("docx")}
                  >
                    <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                    .docx
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={exportingLetterFormat === "pdf"}
                    disabled={exportingLetterFormat !== null}
                    onClick={() => void handleExportCoverLetter("pdf")}
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    .pdf
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={exportingLetterFormat === "md"}
                    disabled={exportingLetterFormat !== null}
                    onClick={() => void handleExportCoverLetter("md")}
                  >
                    <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                    .md
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    loading={exportingLetterFormat === "txt"}
                    disabled={exportingLetterFormat !== null}
                    onClick={() => void handleExportCoverLetter("txt")}
                  >
                    .txt
                  </Button>
                </div>
              </div>
            </div>

            {/* Right Pane: Fast HTML Preview vs Generated PDF Preview */}
            <div className="space-y-2.5 rounded-[6px] border border-[#DAD9D2] bg-[#F5F4F0] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="Cover letter preview mode"
                  className="inline-flex items-center rounded-[5px] border border-[#DAD9D2] bg-[#FBFAF7] p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewMode === "html"}
                    onClick={() => setPreviewMode("html")}
                    className={cn(
                      "rounded-[3px] px-2.5 py-1 text-[11px] font-medium transition-colors",
                      previewMode === "html"
                        ? "bg-[#416653] text-white"
                        : "text-[#55584F] hover:text-[#22231F]"
                    )}
                  >
                    Fast HTML Preview
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewMode === "pdf"}
                    onClick={() => setPreviewMode("pdf")}
                    className={cn(
                      "rounded-[3px] px-2.5 py-1 text-[11px] font-medium transition-colors",
                      previewMode === "pdf"
                        ? "bg-[#416653] text-white"
                        : "text-[#55584F] hover:text-[#22231F]"
                    )}
                  >
                    Generated PDF Preview
                  </button>
                </div>
              </div>

              {previewMode === "pdf" ? (
                <div className="h-[520px]">
                  <PdfPreviewViewer
                    pdfBytes={pdfPreviewBytes}
                    loading={pdfPreviewLoading}
                    error={pdfPreviewError}
                    pageCount={pdfPreviewMeta.pageCount}
                    charCount={pdfPreviewMeta.charCount}
                    warnings={pdfPreviewMeta.warnings}
                    onRetry={() => setPdfPreviewNonce((n) => n + 1)}
                    onDownloadPdf={() => void handleExportCoverLetter("pdf")}
                    downloading={exportingLetterFormat === "pdf"}
                    title="Cover Letter PDF"
                  />
                </div>
              ) : (
                <div className="overflow-hidden rounded-[4px] border border-[#DAD9D2] bg-white shadow-[0_3px_12px_rgba(34,35,31,0.06)]">
                  <iframe
                    title="Cover letter HTML preview"
                    srcDoc={htmlPreviewSrcDoc}
                    sandbox=""
                    className="h-[520px] w-full border-0 bg-white"
                  />
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="rounded-[6px] border border-dashed border-[var(--border)] bg-[var(--surface-raised)] p-3 text-[12px] text-[var(--text-secondary)]">
            No cover letter draft yet. Generate an editable draft above when
            needed.
          </p>
        )}
      </section>

      {/* Application Answers Section */}
      <section className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Application form answers
            </h4>
            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
              Evidence-backed drafts for common application questions. Work
              authorization, visa, legal, and demographic questions are always
              flagged for manual input and never auto-filled.
            </p>
          </div>
          {answers.length > 0 ? (
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                loading={exportingAnswersFormat === "txt"}
                disabled={exportingAnswersFormat !== null}
                onClick={() => void handleExportAnswers("txt")}
              >
                Export .txt
              </Button>
              <Button
                variant="outline"
                size="sm"
                loading={exportingAnswersFormat === "md"}
                disabled={exportingAnswersFormat !== null}
                onClick={() => void handleExportAnswers("md")}
              >
                Export .md
              </Button>
            </div>
          ) : null}
        </div>

        {/* Prompt Picker + Custom Prompt */}
        <div className="space-y-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-3">
          <div className="flex flex-wrap gap-2">
            {STANDARD_APPLICATION_PROMPTS.map((prompt) => {
              const selected = selectedPromptKeys.includes(prompt.key);
              return (
                <label
                  key={prompt.key}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--text-primary)]"
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => handleTogglePromptKey(prompt.key)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <span>{prompt.label}</span>
                </label>
              );
            })}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder="Add custom employer question (e.g., Describe a technical trade-off you made)..."
              className="h-8 flex-1 text-[12px]"
            />
            <Button
              variant="secondary"
              size="sm"
              loading={generatingAnswers}
              onClick={() => void handleGenerateAnswers()}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Prepare answers
            </Button>
          </div>
        </div>

        {/* Answer Cards */}
        {answers.length === 0 ? (
          <p className="rounded-[6px] border border-dashed border-[var(--border)] bg-[var(--surface-raised)] p-3 text-[12px] text-[var(--text-secondary)]">
            No application answers drafted yet. Select prompts above and click
            Prepare answers.
          </p>
        ) : (
          <div className="space-y-3">
            {answers.map((ans) => {
              const currentText = getAnswerDraftText(ans);
              const isDirty = currentText !== ans.answerText;
              const isSaving = Boolean(savingAnswerIds[ans.id]);
              const isBankSaving = Boolean(savingToBankIds[ans.id]);
              return (
                <div
                  key={ans.id}
                  className="space-y-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      {ans.promptText}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {ans.requiresManualInput ? (
                        <Badge tone="warning">
                          <AlertTriangle
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                          Requires manual input
                        </Badge>
                      ) : (
                        <Badge tone="neutral" className="font-data text-[11px]">
                          {ans.evidenceRefs.length} facts
                        </Badge>
                      )}
                    </div>
                  </div>

                  {ans.requiresManualInput ? (
                    <p className="text-[12px] text-[var(--warning)]">
                      Sensitive compliance/authorization question — left blank
                      by policy so you can enter your exact manual response if
                      needed for reference.
                    </p>
                  ) : null}

                  <Textarea
                    value={currentText}
                    onChange={(e) =>
                      setAnswerEdits((prev) => ({
                        ...prev,
                        [ans.id]: {
                          baseText: ans.answerText,
                          draftText: e.target.value,
                        },
                      }))
                    }
                    placeholder={
                      ans.requiresManualInput
                        ? "Enter your manual response here (never auto-filled)..."
                        : "Edit application answer..."
                    }
                    rows={3}
                    className="min-h-[76px] text-[13px]"
                  />

                  <div className="flex items-center justify-between gap-2">
                    <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                      {ans.userEditedState} · {formatShortDate(ans.updatedAt)}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={isBankSaving}
                        disabled={!currentText.trim()}
                        onClick={() => void handleSaveAnswerToBank(ans)}
                      >
                        <BookOpen className="h-3 w-3" aria-hidden="true" />
                        <span>Save to bank</span>
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={isSaving}
                        disabled={!isDirty}
                        onClick={() => void handleSaveAnswer(ans)}
                      >
                        {isDirty ? "Save answer" : "Saved"}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

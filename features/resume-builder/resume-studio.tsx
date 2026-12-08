"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DragDropProvider } from "@dnd-kit/react";
import { useSortable } from "@dnd-kit/react/sortable";
import { move } from "@dnd-kit/helpers";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Briefcase,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileCode2,
  FileDown,
  FileText,
  GripVertical,
  Highlighter,
  History,
  Link2,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Undo2,
  UserCheck,
} from "lucide-react";
import {
  PdfPreviewViewer,
  type PdfPreviewViewerError,
} from "@/components/documents/pdf-preview-viewer";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useSse } from "@/components/shell/sse-provider";
import { createOrEnsureApplication } from "@/features/applications/api";
import { RESUME_TEMPLATE_CATALOG } from "@/shared/resume-templates";
import { getCareerProfile } from "@/features/career-profile/api";
import type {
  CareerProfilePayload,
  EvidenceTargetType,
  VerificationStatus,
} from "@/features/career-profile/types";
import { formatDateTime } from "@/features/job-discovery/types";
import { AiUpdateForm } from "./ai-update-form";
import {
  applyGroundedAiResumeUpdate,
  createResumeVersion,
  evaluateResumeAts,
  exportResumeDraft,
  fetchResumePdfPreview,
  getPersonaExcludedItemKeys,
  getResumeDraft,
  listBulletVariants,
  listPersonas,
  refineResumeToThreshold,
  ResumeApiError,
  tailorResumeForJob,
  updateResumeClaim,
  updateResumeDraft,
} from "./api";
import { AtsMeterBar } from "./ats-meter-bar";
import { MasterBulletPickerDrawer } from "./master-bullet-picker-drawer";
import {
  canUseKeepalive,
  deriveClaimUserEditedState,
  isReloadPayloadStale,
} from "./save-utils";
import {
  buildClientResumePreviewHtml,
  estimateResumePages,
  reindexStructuredContent,
  type AiUpdateScope,
  type AtsEvaluationRecord,
  type BulletVariantItem,
  type ClaimVerificationStatus,
  type DocumentExportRecord,
  type ExportFormat,
  type MarginPreset,
  type PaperSize,
  type PersonaSummary,
  type ResumeBullet,
  type ResumeDraftDetail,
  type ResumeEvidenceRef,
  type ResumeSection,
  type ResumeTemplateSettings,
  type ResumeVersionRecord,
  type StructuredResumeContent,
  type UserEditedState,
} from "./types";

interface VerifiedFactChoice {
  key: string;
  factType: EvidenceTargetType;
  factId: string;
  label: string;
  excerpt: string;
  evidenceLinkId: string | null;
}

interface ActiveEvidenceTarget {
  claimId: string;
  label: string;
  text: string;
  evidenceRefs: ResumeEvidenceRef[];
  verificationStatus: ClaimVerificationStatus;
  userEditedState: UserEditedState;
}

interface StudioSnapshot {
  structuredContent: StructuredResumeContent;
  templateSettings: ResumeTemplateSettings;
}

const VISIBILITY_TOGGLES: Array<{
  key:
    | "showSummary"
    | "showProjects"
    | "showAchievements"
    | "showCertifications"
    | "showLanguages";
  label: string;
}> = [
  { key: "showSummary", label: "Summary" },
  { key: "showProjects", label: "Projects" },
  { key: "showAchievements", label: "Achievements" },
  { key: "showCertifications", label: "Certifications" },
  { key: "showLanguages", label: "Languages" },
];

function provenanceBadge(
  evidenceRefs: ResumeEvidenceRef[],
  verificationStatus: ClaimVerificationStatus,
  userEditedState: UserEditedState
): { label: string; tone: BadgeTone } {
  if (evidenceRefs.length > 0 && verificationStatus === "verified") {
    return { label: "Verified fact", tone: "accent" };
  }
  if (userEditedState === "user_edited" && evidenceRefs.length === 0) {
    return { label: "User edited · Needs evidence", tone: "warning" };
  }
  if (userEditedState === "user_edited") {
    return { label: "User edited", tone: "neutral" };
  }
  return { label: "Needs evidence link", tone: "warning" };
}

function triggerBrowserDownload(url: string, filename?: string) {
  const link = document.createElement("a");
  link.href = url;
  if (filename) {
    link.download = filename;
  }
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function sanitizeStructuredContentForApi(
  content: StructuredResumeContent
): StructuredResumeContent {
  return reindexStructuredContent({
    ...content,
    sections: content.sections.map((sec) => ({
      ...sec,
      entries: sec.entries.map((ent) => ({
        ...ent,
        bullets: ent.bullets.filter((b) => b.text.trim().length > 0),
      })),
    })),
  });
}

function arraySwapItems<T>(list: T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return list;
  }
  const copy = [...list];
  const [item] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, item);
  return copy;
}

interface SortableBulletRowProps {
  bullet: ResumeBullet;
  entryId: string;
  index: number;
  total: number;
  onChangeText: (text: string) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onOpenEvidence: () => void;
  onDeleteBullet: () => void;
}

function SortableBulletRow({
  bullet,
  entryId,
  index,
  total,
  onChangeText,
  onMoveUp,
  onMoveDown,
  onOpenEvidence,
  onDeleteBullet,
}: SortableBulletRowProps) {
  const { ref, handleRef, isDragging } = useSortable({
    id: bullet.id,
    index,
    type: `bullet:${entryId}`,
    accept: `bullet:${entryId}`,
    group: `bullets:${entryId}`,
  });

  const badge = provenanceBadge(
    bullet.evidenceRefs,
    bullet.verificationStatus,
    bullet.userEditedState
  );

  return (
    <div
      ref={ref}
      className={cn(
        "rounded-[6px] border bg-[var(--surface-raised)] p-2.5 transition-colors",
        isDragging
          ? "border-[var(--accent)] opacity-85 shadow-[0_6px_18px_rgba(34,35,31,0.12)]"
          : "border-[var(--border)]"
      )}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          ref={handleRef}
          aria-label={`Drag bullet ${index + 1}`}
          className="mt-1 inline-flex h-6 w-5 shrink-0 cursor-grab items-center justify-center rounded-[3px] text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="min-w-0 flex-1 space-y-2">
          <Textarea
            value={bullet.text}
            onChange={(e) => onChangeText(e.target.value)}
            rows={2}
            placeholder="Describe your impact and measurable outcome..."
            aria-label={`Bullet ${index + 1}`}
            className="min-h-[60px] text-[13px] leading-5"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={badge.tone}>{badge.label}</Badge>
              <button
                type="button"
                onClick={onOpenEvidence}
                className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              >
                <Link2 className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                <span>Evidence ({bullet.evidenceRefs.length})</span>
              </button>
              {bullet.flaggedIssues && bullet.flaggedIssues.length > 0 ? (
                <Badge tone="warning">
                  {bullet.flaggedIssues.length} flag
                </Badge>
              ) : null}
            </div>

            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                disabled={index === 0}
                onClick={onMoveUp}
                aria-label="Move bullet up"
                title="Move up"
              >
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                disabled={index === total - 1}
                onClick={onMoveDown}
                aria-label="Move bullet down"
                title="Move down"
              >
                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={onDeleteBullet}
                aria-label="Remove bullet"
                title="Remove bullet"
              >
                <Trash2
                  className="h-3.5 w-3.5 text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                  aria-hidden="true"
                />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface SortableSectionCardProps {
  section: ResumeSection;
  index: number;
  total: number;
  matchedKeywords: Set<string>;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onUpdateSection: (
    updater: (sec: ResumeSection) => ResumeSection,
    coalesceKey?: string
  ) => void;
  onOpenEvidence: (target: ActiveEvidenceTarget) => void;
  onOpenMasterBulletPicker: (
    sectionId: string,
    entryId: string,
    entryLabel: string
  ) => void;
}

function createStableClaimId(fallbackIndex: number): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `claim-${crypto.randomUUID()}`;
  }
  return `claim-${fallbackIndex}-${Math.random().toString(36).slice(2, 8)}`;
}

function SortableSectionCard({
  section,
  index,
  total,
  matchedKeywords,
  onMoveUp,
  onMoveDown,
  onUpdateSection,
  onOpenEvidence,
  onOpenMasterBulletPicker,
}: SortableSectionCardProps) {
  const { ref, handleRef, isDragging } = useSortable({
    id: section.id,
    index,
    type: "section",
    accept: "section",
    group: "sections",
  });

  const handleAddBullet = (entryId: string) => {
    onUpdateSection((sec) => ({
      ...sec,
      entries: sec.entries.map((ent) =>
        ent.id === entryId
          ? {
              ...ent,
              bullets: [
                ...ent.bullets,
                {
                  id: createStableClaimId(ent.bullets.length + 1),
                  sectionId: sec.id,
                  stableEntryId: ent.id,
                  text: "",
                  sortOrder: ent.bullets.length,
                  evidenceRefs: [],
                  userEditedState: "user_edited",
                  verificationStatus: "needs_review",
                },
              ],
            }
          : ent
      ),
    }));
  };

  const isSummarySection = section.type === "summary";
  const summaryBadge = isSummarySection
    ? provenanceBadge(
        section.summaryEvidenceRefs,
        section.summaryVerificationStatus ?? "needs_review",
        section.summaryUserEditedState ?? "generated"
      )
    : null;

  return (
    <section
      ref={ref}
      className={cn(
        "rounded-[8px] border bg-[var(--surface)] p-3.5",
        isDragging
          ? "border-[var(--accent)] opacity-85 shadow-[0_6px_20px_rgba(34,35,31,0.12)]"
          : "border-[var(--border)]"
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            ref={handleRef}
            aria-label={`Drag section ${section.title}`}
            className="inline-flex h-7 w-6 shrink-0 cursor-grab items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] active:cursor-grabbing"
          >
            <GripVertical className="h-4 w-4" aria-hidden="true" />
          </button>
          <h3 className="truncate text-[13px] font-semibold tracking-wide text-[var(--text-primary)] uppercase">
            {section.title}
          </h3>
          <Badge tone="neutral" className="font-data text-[11px]">
            {isSummarySection
              ? "summary"
              : section.entries.length > 0
                ? `${section.entries.length} ${section.entries.length === 1 ? "entry" : "entries"}`
                : `${section.skillGroups.length} groups`}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={index === 0}
            onClick={onMoveUp}
            aria-label={`Move ${section.title} section up`}
            title="Move section up"
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={index === total - 1}
            onClick={onMoveDown}
            aria-label={`Move ${section.title} section down`}
            title="Move section down"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="mt-3 space-y-3">
        {isSummarySection ? (
          <div className="space-y-2">
            {summaryBadge ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={summaryBadge.tone}>{summaryBadge.label}</Badge>
                {section.summaryClaimId ? (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenEvidence({
                        claimId: section.summaryClaimId!,
                        label: section.title || "Professional Summary",
                        text: section.summaryText ?? "",
                        evidenceRefs: section.summaryEvidenceRefs,
                        verificationStatus:
                          section.summaryVerificationStatus ?? "needs_review",
                        userEditedState:
                          section.summaryUserEditedState ?? "generated",
                      })
                    }
                    className="inline-flex h-6 items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface-raised)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                  >
                    <Link2
                      className="h-3 w-3 text-[var(--accent)]"
                      aria-hidden="true"
                    />
                    <span>Evidence ({section.summaryEvidenceRefs.length})</span>
                  </button>
                ) : null}
              </div>
            ) : null}
            <Textarea
              value={section.summaryText ?? ""}
              onChange={(e) => {
                const val = e.target.value;
                onUpdateSection((sec) => ({
                  ...sec,
                  summaryText: val,
                  summaryUserEditedState: "user_edited",
                }), "summary");
              }}
              rows={3}
              aria-label="Professional summary"
              className="min-h-[76px] text-[13px]"
            />
          </div>
        ) : null}

        {section.skillGroups.length > 0 ? (
          <div className="space-y-2">
            {section.skillGroups.map((sg) => (
              <div
                key={sg.id}
                className="rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-2.5"
              >
                <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                  {sg.label}
                </div>
                {sg.items.length > 0 && matchedKeywords.size > 0 ? (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {sg.items.map((item) => {
                      const isMatched = matchedKeywords.has(
                        item.name.toLowerCase()
                      );
                      return (
                        <span
                          key={item.factId + item.name}
                          className={cn(
                            "inline-flex items-center rounded-[3px] border px-1.5 py-0.5 text-[11px]",
                            isMatched
                              ? "border-[#416653] bg-[#E9F0EC] font-medium text-[#22231F]"
                              : "border-[#DAD9D2] bg-[#F5F4F0] text-[#55584F]"
                          )}
                        >
                          {item.name}
                          {isMatched ? " ✓" : ""}
                        </span>
                      );
                    })}
                  </div>
                ) : null}
                <Textarea
                  value={sg.items.map((item) => item.name).join(", ")}
                  onChange={(e) => {
                    const names = e.target.value
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean);
                    onUpdateSection((sec) => ({
                      ...sec,
                      skillGroups: sec.skillGroups.map((g) => {
                        if (g.id !== sg.id) return g;
                        const existingByName = new Map(
                          g.items.map((item) => [
                            item.name.toLowerCase(),
                            item,
                          ])
                        );
                        return {
                          ...g,
                          items: names.map((name, nIdx) => {
                            const matched = existingByName.get(
                              name.toLowerCase()
                            );
                            if (matched) return matched;
                            return {
                              factId: `${sg.id}-skill-${nIdx}`,
                              name,
                              proficiency: null,
                              evidenceRefs: [],
                            };
                          }),
                        };
                      }),
                    }), `skills:${sg.id}`);
                  }}
                  rows={2}
                  aria-label={`${sg.label} skills`}
                  className="mt-1.5 min-h-[52px] text-[13px]"
                />
              </div>
            ))}
          </div>
        ) : null}

        {section.entries.map((entry) => (
          <div
            key={entry.id}
            className="space-y-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)]/60 p-2.5"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {entry.heading}
                </div>
                {entry.subheading || entry.location ? (
                  <div className="text-[12px] text-[var(--text-secondary)]">
                    {[entry.subheading, entry.location]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                ) : null}
              </div>
              {entry.dateRange ? (
                <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                  {entry.dateRange}
                </span>
              ) : null}
            </div>

            <div className="grid gap-1.5 sm:grid-cols-2">
              <Input
                value={entry.heading}
                onChange={(e) => {
                  const value = e.target.value;
                  if (!value.trim()) return;
                  onUpdateSection(
                    (sec) => ({
                      ...sec,
                      entries: sec.entries.map((ent) =>
                        ent.id === entry.id ? { ...ent, heading: value } : ent
                      ),
                    }),
                    `entry:${entry.id}:heading`
                  );
                }}
                aria-label={`Heading for ${entry.heading}`}
                placeholder="Role or project title"
                className="h-7 text-[12px]"
              />
              <Input
                value={entry.subheading ?? ""}
                onChange={(e) =>
                  onUpdateSection(
                    (sec) => ({
                      ...sec,
                      entries: sec.entries.map((ent) =>
                        ent.id === entry.id
                          ? { ...ent, subheading: e.target.value || null }
                          : ent
                      ),
                    }),
                    `entry:${entry.id}:subheading`
                  )
                }
                aria-label={`Employer or project link for ${entry.heading}`}
                placeholder="Employer / project link"
                className="h-7 text-[12px]"
              />
              <Input
                value={entry.location ?? ""}
                onChange={(e) =>
                  onUpdateSection(
                    (sec) => ({
                      ...sec,
                      entries: sec.entries.map((ent) =>
                        ent.id === entry.id
                          ? { ...ent, location: e.target.value || null }
                          : ent
                      ),
                    }),
                    `entry:${entry.id}:location`
                  )
                }
                aria-label={`Location for ${entry.heading}`}
                placeholder="Location"
                className="h-7 text-[12px]"
              />
              <Input
                value={entry.dateRange ?? ""}
                onChange={(e) =>
                  onUpdateSection(
                    (sec) => ({
                      ...sec,
                      entries: sec.entries.map((ent) =>
                        ent.id === entry.id
                          ? { ...ent, dateRange: e.target.value || null }
                          : ent
                      ),
                    }),
                    `entry:${entry.id}:dateRange`
                  )
                }
                aria-label={`Date range for ${entry.heading}`}
                placeholder="2021-03 – 2024-08"
                className="h-7 text-[12px]"
              />
            </div>

            {entry.bullets.length > 0 ? (
              <div className="space-y-2">
                {entry.bullets.map((bullet, bIdx) => (
                  <SortableBulletRow
                    key={bullet.id}
                    bullet={bullet}
                    entryId={entry.id}
                    index={bIdx}
                    total={entry.bullets.length}
                    onChangeText={(nextText) => {
                      onUpdateSection((sec) => ({
                        ...sec,
                        entries: sec.entries.map((ent) =>
                          ent.id === entry.id
                            ? {
                                ...ent,
                                bullets: ent.bullets.map((b) =>
                                  b.id === bullet.id
                                    ? {
                                        ...b,
                                        text: nextText,
                                        userEditedState: "user_edited",
                                      }
                                    : b
                                ),
                              }
                            : ent
                        ),
                      }), bullet.id);
                    }}
                    onMoveUp={() => {
                      onUpdateSection((sec) => ({
                        ...sec,
                        entries: sec.entries.map((ent) =>
                          ent.id === entry.id
                            ? {
                                ...ent,
                                bullets: arraySwapItems(
                                  ent.bullets,
                                  bIdx,
                                  bIdx - 1
                                ),
                              }
                            : ent
                        ),
                      }));
                    }}
                    onMoveDown={() => {
                      onUpdateSection((sec) => ({
                        ...sec,
                        entries: sec.entries.map((ent) =>
                          ent.id === entry.id
                            ? {
                                ...ent,
                                bullets: arraySwapItems(
                                  ent.bullets,
                                  bIdx,
                                  bIdx + 1
                                ),
                              }
                            : ent
                        ),
                      }));
                    }}
                    onOpenEvidence={() =>
                      onOpenEvidence({
                        claimId: bullet.id,
                        label: `${section.title} · ${entry.heading}`,
                        text: bullet.text,
                        evidenceRefs: bullet.evidenceRefs,
                        verificationStatus: bullet.verificationStatus,
                        userEditedState: bullet.userEditedState,
                      })
                    }
                    onDeleteBullet={() => {
                      onUpdateSection((sec) => ({
                        ...sec,
                        entries: sec.entries.map((ent) =>
                          ent.id === entry.id
                            ? {
                                ...ent,
                                bullets: ent.bullets.filter(
                                  (b) => b.id !== bullet.id
                                ),
                              }
                            : ent
                        ),
                      }));
                    }}
                  />
                ))}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-[12px]"
                onClick={() => handleAddBullet(entry.id)}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add bullet
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="h-7 px-2.5 text-[11px]"
                onClick={() =>
                  onOpenMasterBulletPicker(
                    section.id,
                    entry.id,
                    `${entry.heading}${entry.subheading ? ` (${entry.subheading})` : ""}`
                  )
                }
              >
                <Sparkles className="h-3 w-3 text-[#416653]" aria-hidden="true" />
                Add bullet from Master Resume
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function ResumeStudio({ draftId }: { draftId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const { subscribe } = useSse();

  const [draft, setDraft] = React.useState<ResumeDraftDetail | null>(null);
  const [structuredContent, setStructuredContent] =
    React.useState<StructuredResumeContent | null>(null);
  const [templateSettings, setTemplateSettings] =
    React.useState<ResumeTemplateSettings | null>(null);
  const [serverPreviewHtml, setServerPreviewHtml] = React.useState<string | null>(
    null
  );
  const [livePreviewHeight, setLivePreviewHeight] = React.useState<
    number | null
  >(null);
  const livePreviewIframeRef = React.useRef<HTMLIFrameElement | null>(null);

  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const [mobilePane, setMobilePane] = React.useState<"edit" | "preview">("edit");
  const [showLayoutControls, setShowLayoutControls] = React.useState(false);
  const [showVersionHistory, setShowVersionHistory] = React.useState(false);

  const [saveStatus, setSaveStatus] = React.useState<
    "saved" | "dirty" | "saving" | "error"
  >("saved");
  const [undoStack, setUndoStack] = React.useState<StudioSnapshot[]>([]);

  const [exportingFormat, setExportingFormat] =
    React.useState<ExportFormat | null>(null);
  const [creatingVersion, setCreatingVersion] = React.useState(false);
  const [openingApplication, setOpeningApplication] = React.useState(false);
  const [pdfMissingNotice, setPdfMissingNotice] = React.useState<string | null>(
    null
  );

  const [evidenceTarget, setEvidenceTarget] =
    React.useState<ActiveEvidenceTarget | null>(null);
  const [verifiedFacts, setVerifiedFacts] = React.useState<VerifiedFactChoice[]>(
    []
  );
  const [loadingFacts, setLoadingFacts] = React.useState(false);
  const [selectedFactKey, setSelectedFactKey] = React.useState<string>("");
  const [savingClaim, setSavingClaim] = React.useState(false);

  // V2 Studio state: Editor tabs, Personas, ATS, Master Bullet Picker, PDF Preview
  const [editorTab, setEditorTab] = React.useState<"manual" | "ai">("manual");
  const [previewMode, setPreviewMode] = React.useState<"live" | "pdf">("live");
  const [highlightKeywordsEnabled, setHighlightKeywordsEnabled] =
    React.useState(false);
  const [showHeaderEditor, setShowHeaderEditor] = React.useState(false);

  const [personas, setPersonas] = React.useState<PersonaSummary[]>([]);
  const [selectedPersonaId, setSelectedPersonaId] = React.useState<string>("");
  const [retailoringPersona, setRetailoringPersona] = React.useState(false);

  const [atsEvaluation, setAtsEvaluation] =
    React.useState<AtsEvaluationRecord | null>(null);
  const [atsHistory, setAtsHistory] = React.useState<AtsEvaluationRecord[]>([]);
  const [evaluatingAts, setEvaluatingAts] = React.useState(false);
  const [refiningAts, setRefiningAts] = React.useState(false);
  const [aiPrefillRequest, setAiPrefillRequest] = React.useState<{
    nonce: number;
    scope: AiUpdateScope;
    keywords: string[];
  } | null>(null);

  const [masterPickerTarget, setMasterPickerTarget] = React.useState<{
    sectionId: string;
    entryId: string;
    entryLabel: string;
  } | null>(null);
  const [careerProfilePayload, setCareerProfilePayload] =
    React.useState<CareerProfilePayload | null>(null);
  const [bulletVariants, setBulletVariants] = React.useState<
    BulletVariantItem[]
  >([]);
  const [masterPickerExcludedKeys, setMasterPickerExcludedKeys] =
    React.useState<string[]>([]);
  const [masterPickerError, setMasterPickerError] = React.useState<
    string | null
  >(null);
  const [loadingMasterBullets, setLoadingMasterBullets] = React.useState(false);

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

  const autosaveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const latestSnapshotRef = React.useRef<StudioSnapshot | null>(null);
  const isDirtyRef = React.useRef(false);
  const undoCoalesceRef = React.useRef<{ key: string; at: number } | null>(
    null
  );
  const saveSequenceRef = React.useRef(0);
  const saveChainRef = React.useRef<Promise<void>>(Promise.resolve());
  // Increments on every local edit. A reload started before an edit must not
  // apply its (older) payload over the user's unsaved content (BUG-084).
  const localEditEpochRef = React.useRef(0);
  const reloadEpochRef = React.useRef(0);
  const persistSnapshotRef = React.useRef<
    (snapshot: StudioSnapshot) => Promise<boolean>
  >(async () => false);

  const applyDraftPayload = React.useCallback((loaded: ResumeDraftDetail) => {
    setDraft(loaded);
    setStructuredContent(loaded.structuredContent);
    setTemplateSettings(loaded.templateSettings);
    setServerPreviewHtml(loaded.renderedPreviewHtml);
    if (loaded.personaId) {
      setSelectedPersonaId(loaded.personaId);
    }
    if (loaded.atsEvaluations.length > 0) {
      setAtsHistory(loaded.atsEvaluations);
    }
    if (loaded.latestEvaluation) {
      setAtsEvaluation(loaded.latestEvaluation);
    }
    latestSnapshotRef.current = {
      structuredContent: loaded.structuredContent,
      templateSettings: loaded.templateSettings,
    };
    isDirtyRef.current = false;
    setSaveStatus("saved");
  }, []);

  const loadDraft = React.useCallback(
    async (options?: { allowWhileDirty?: boolean }) => {
      // Capture request identity before awaiting: an edit or a save that starts
      // while this reload is in flight makes its payload stale (BUG-084).
      const editEpoch = localEditEpochRef.current;
      const sequence = saveSequenceRef.current;
      const reloadEpoch = ++reloadEpochRef.current;
      try {
        const loaded = await getResumeDraft(draftId);
        if (reloadEpoch !== reloadEpochRef.current) return;
        const stale = isReloadPayloadStale({
          startedEditEpoch: editEpoch,
          currentEditEpoch: localEditEpochRef.current,
          startedSaveSequence: sequence,
          currentSaveSequence: saveSequenceRef.current,
          isDirty: isDirtyRef.current,
          allowWhileDirty: options?.allowWhileDirty === true,
        });
        if (stale) {
          // Keep the user's unsaved buffer; only refresh server-derived preview
          // data that cannot clobber local content.
          setServerPreviewHtml(loaded.renderedPreviewHtml);
          setDraft((prev) =>
            prev ? { ...prev, renderedPreviewHtml: loaded.renderedPreviewHtml } : prev
          );
          return;
        }
        setLoadError(null);
        applyDraftPayload(loaded);
      } catch (err) {
        if (reloadEpoch !== reloadEpochRef.current) return;
        setLoadError(
          err instanceof Error ? err.message : "Could not load resume draft."
        );
      } finally {
        setLoading(false);
      }
    },
    [applyDraftPayload, draftId]
  );

  React.useEffect(() => {
    let active = true;
    void getResumeDraft(draftId)
      .then((loaded) => {
        if (!active) return;
        setLoadError(null);
        applyDraftPayload(loaded);
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(
          err instanceof Error ? err.message : "Could not load resume draft."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyDraftPayload, draftId]);

  React.useEffect(() => {
    return subscribe((msg) => {
      if (msg.kind === "event" && msg.event.resourceId === draftId) {
        if (!isDirtyRef.current) {
          void loadDraft();
        }
      }
    });
  }, [draftId, loadDraft, subscribe]);

  React.useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const snap = latestSnapshotRef.current;
      if (!isDirtyRef.current || !snap) return;
      const body = JSON.stringify({
        structuredContent: sanitizeStructuredContentForApi(
          snap.structuredContent
        ),
        templateSettings: snap.templateSettings,
      });
      // Keepalive keeps the request alive across unload, but browsers cap the
      // body at 64 KiB. A larger resume must not be sent with keepalive because
      // the request would fail silently; the beforeunload prompt above warns
      // the user, and SPA navigation can still finish a normal save.
      const keepalive = canUseKeepalive(body);
      void fetch(`/api/resumes/${encodeURIComponent(draftId)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body,
        keepalive,
      })
        .then((response) => {
          if (!response.ok) {
            throw new Error(
              `Unload save failed with HTTP ${response.status}.`
            );
          }
          if (latestSnapshotRef.current === snap) {
            isDirtyRef.current = false;
          }
        })
        .catch((err: unknown) => {
          // Keep the dirty flag set: the beforeunload prompt already warned the
          // user, and a successful navigation may still trigger a normal save.
          console.warn(
            "Resume save on unload failed; unsaved edits may be lost.",
            err
          );
        });
    };
  }, [draftId]);

  const persistSnapshot = React.useCallback(
    (snapshot: StudioSnapshot): Promise<boolean> => {
      const sequence = saveSequenceRef.current + 1;
      saveSequenceRef.current = sequence;
      const run = async (): Promise<boolean> => {
        setSaveStatus("saving");
        try {
          const updated = await updateResumeDraft(draftId, {
            structuredContent: sanitizeStructuredContentForApi(
              snapshot.structuredContent
            ),
            templateSettings: snapshot.templateSettings,
          });
          // A newer save was queued while this one ran; its content is newer,
          // so ignore this response instead of applying stale state.
          if (sequence !== saveSequenceRef.current) return true;
          if (latestSnapshotRef.current !== snapshot) return true;
          setDraft(updated);
          setServerPreviewHtml(updated.renderedPreviewHtml);
          isDirtyRef.current = false;
          setSaveStatus("saved");
          return true;
        } catch (err) {
          if (sequence !== saveSequenceRef.current) return false;
          isDirtyRef.current = true;
          setSaveStatus("error");
          toast({
            title: "Autosave failed",
            description:
              err instanceof Error ? err.message : "Could not save changes.",
            tone: "danger",
          });
          if (!autosaveTimerRef.current) {
            autosaveTimerRef.current = setTimeout(() => {
              autosaveTimerRef.current = null;
              const latest = latestSnapshotRef.current;
              if (latest && isDirtyRef.current) {
                void persistSnapshotRef.current(latest);
              }
            }, 3000);
          }
          return false;
        }
      };
      // Serialize writes so an older request can never land after a newer one.
      const queued = saveChainRef.current.then(run, run);
      saveChainRef.current = queued.then(
        () => undefined,
        () => undefined
      );
      return queued;
    },
    [draftId, toast]
  );

  React.useEffect(() => {
    persistSnapshotRef.current = persistSnapshot;
  }, [persistSnapshot]);

  const scheduleAutosave = React.useCallback(
    (
      nextSnapshot: StudioSnapshot,
      recordUndo = true,
      coalesceKey?: string
    ) => {
      if (recordUndo && latestSnapshotRef.current) {
        const now = Date.now();
        const previous = undoCoalesceRef.current;
        const shouldCoalesce =
          Boolean(coalesceKey) &&
          previous !== null &&
          previous.key === coalesceKey &&
          now - previous.at < 700;
        if (!shouldCoalesce) {
          const prevSnap = latestSnapshotRef.current;
          setUndoStack((stack) => [...stack.slice(-24), prevSnap]);
        }
        undoCoalesceRef.current = coalesceKey
          ? { key: coalesceKey, at: now }
          : null;
      } else if (!recordUndo) {
        undoCoalesceRef.current = null;
      }
      latestSnapshotRef.current = nextSnapshot;
      isDirtyRef.current = true;
      // Mark local state as newer than any reload already in flight.
      localEditEpochRef.current += 1;
      setSaveStatus("dirty");

      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      // Empty bullets are stripped by sanitizeStructuredContentForApi before
      // the request, so a bullet being retyped must not block autosave.
      autosaveTimerRef.current = setTimeout(() => {
        autosaveTimerRef.current = null;
        const latest = latestSnapshotRef.current;
        if (latest) void persistSnapshot(latest);
      }, 500);
    },
    [persistSnapshot]
  );

  const updateContent = React.useCallback(
    (
      updater: (prev: StructuredResumeContent) => StructuredResumeContent,
      recordUndo = true,
      coalesceKey?: string
    ) => {
      const currentSnapshot = latestSnapshotRef.current;
      if (!currentSnapshot) return;
      const nextContent = reindexStructuredContent(
        updater(currentSnapshot.structuredContent)
      );
      const nextSnapshot: StudioSnapshot = {
        structuredContent: nextContent,
        templateSettings: currentSnapshot.templateSettings,
      };
      setStructuredContent(nextContent);
      scheduleAutosave(nextSnapshot, recordUndo, coalesceKey);
    },
    [scheduleAutosave]
  );

  const updateSettings = React.useCallback(
    (
      updater: (prev: ResumeTemplateSettings) => ResumeTemplateSettings,
      recordUndo = true,
      coalesceKey?: string
    ) => {
      const currentSnapshot = latestSnapshotRef.current;
      if (!currentSnapshot) return;
      const nextSettings = updater(currentSnapshot.templateSettings);
      const nextSnapshot: StudioSnapshot = {
        structuredContent: currentSnapshot.structuredContent,
        templateSettings: nextSettings,
      };
      setTemplateSettings(nextSettings);
      scheduleAutosave(nextSnapshot, recordUndo, coalesceKey);
    },
    [scheduleAutosave]
  );

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    undoCoalesceRef.current = null;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((stack) => stack.slice(0, -1));
    setStructuredContent(previous.structuredContent);
    setTemplateSettings(previous.templateSettings);
    scheduleAutosave(previous, false);
  };

  const ensureVerifiedFactsLoaded = React.useCallback(async () => {
    if (verifiedFacts.length > 0 || loadingFacts) return;
    setLoadingFacts(true);
    try {
      const profile = await getCareerProfile();
      const linkByTarget = new Map<string, string>();
      for (const link of profile.evidenceLinks) {
        if (link.verificationStatus !== "rejected") {
          const k = `${link.targetType}:${link.targetId}`;
          if (!linkByTarget.has(k)) linkByTarget.set(k, link.id);
        }
      }
      const choices: VerifiedFactChoice[] = [];
      for (const exp of profile.experiences) {
        if (exp.verificationStatus === "verified") {
          const key = `experience:${exp.id}`;
          choices.push({
            key,
            factType: "experience",
            factId: exp.id,
            label: `Experience · ${exp.title} at ${exp.employer}`,
            excerpt:
              exp.description?.slice(0, 140) || `${exp.title} at ${exp.employer}`,
            evidenceLinkId: linkByTarget.get(key) ?? null,
          });
        }
      }
      for (const proj of profile.projects) {
        if (proj.verificationStatus === "verified") {
          const key = `project:${proj.id}`;
          choices.push({
            key,
            factType: "project",
            factId: proj.id,
            label: `Project · ${proj.name}`,
            excerpt: proj.outcomes || proj.description || proj.name,
            evidenceLinkId: linkByTarget.get(key) ?? null,
          });
        }
      }
      for (const ach of profile.achievements) {
        if (ach.verificationStatus === "verified") {
          const key = `achievement:${ach.id}`;
          choices.push({
            key,
            factType: "achievement",
            factId: ach.id,
            label: `Achievement · ${ach.text.slice(0, 80)}`,
            excerpt: ach.text,
            evidenceLinkId: linkByTarget.get(key) ?? null,
          });
        }
      }
      for (const sk of profile.skills) {
        if (sk.verificationStatus === "verified") {
          const key = `skill:${sk.id}`;
          choices.push({
            key,
            factType: "skill",
            factId: sk.id,
            label: `Skill · ${sk.canonicalName}`,
            excerpt: sk.canonicalName,
            evidenceLinkId: linkByTarget.get(key) ?? null,
          });
        }
      }
      for (const cert of profile.certifications) {
        if (cert.verificationStatus === "verified") {
          const key = `certification:${cert.id}`;
          choices.push({
            key,
            factType: "certification",
            factId: cert.id,
            label: `Certification · ${cert.name}`,
            excerpt: `${cert.name}${cert.issuer ? ` (${cert.issuer})` : ""}`,
            evidenceLinkId: linkByTarget.get(key) ?? null,
          });
        }
      }
      for (const edu of profile.education) {
        if (edu.verificationStatus === "verified") {
          const key = `education:${edu.id}`;
          choices.push({
            key,
            factType: "education",
            factId: edu.id,
            label: `Education · ${edu.qualification} (${edu.institution})`,
            excerpt: `${edu.qualification} — ${edu.institution}`,
            evidenceLinkId: linkByTarget.get(key) ?? null,
          });
        }
      }
      setVerifiedFacts(choices);
      if (choices.length > 0 && !selectedFactKey) {
        setSelectedFactKey(choices[0].key);
      }
    } catch (err) {
      toast({
        title: "Could not load verified career facts",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setLoadingFacts(false);
    }
  }, [loadingFacts, selectedFactKey, toast, verifiedFacts.length]);

  const handleOpenEvidence = (target: ActiveEvidenceTarget) => {
    setEvidenceTarget(target);
    void ensureVerifiedFactsLoaded();
  };

  const syncClaimEvidence = async (
    nextRefs: ResumeEvidenceRef[],
    nextVerificationStatus: ClaimVerificationStatus,
    nextEditedState: UserEditedState
  ) => {
    if (!evidenceTarget || !structuredContent || !templateSettings) return;
    setSavingClaim(true);
    try {
      if (autosaveTimerRef.current || isDirtyRef.current) {
        await flushPendingSave();
      }

      const effectiveEditedState = deriveClaimUserEditedState(
        nextVerificationStatus,
        nextEditedState
      );

      const updated = await updateResumeClaim(draftId, evidenceTarget.claimId, {
        text: evidenceTarget.text,
        verificationStatus: nextVerificationStatus as VerificationStatus,
        userEditedState: effectiveEditedState,
        evidenceRefs: nextRefs.map((ref) => ({
          factType: ref.factType,
          factId: ref.factId,
          excerpt: ref.excerpt ?? null,
          evidenceLinkId: ref.evidenceLinkId ?? null,
        })),
      });

      applyDraftPayload(updated);
      setEvidenceTarget((prev) =>
        prev
          ? {
              ...prev,
              evidenceRefs: nextRefs,
              verificationStatus: nextVerificationStatus,
              userEditedState: effectiveEditedState,
            }
          : null
      );
      toast({
        title: "Claim evidence updated",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not update claim evidence",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setSavingClaim(false);
    }
  };

  const handleAttachSelectedFact = () => {
    if (!evidenceTarget) return;
    const chosen = verifiedFacts.find((f) => f.key === selectedFactKey);
    if (!chosen) return;
    const alreadyExists = evidenceTarget.evidenceRefs.some(
      (r) => r.factType === chosen.factType && r.factId === chosen.factId
    );
    if (alreadyExists) {
      toast({
        title: "Fact already linked to this claim",
        tone: "neutral",
      });
      return;
    }
    const nextRefs: ResumeEvidenceRef[] = [
      ...evidenceTarget.evidenceRefs,
      {
        factType: chosen.factType,
        factId: chosen.factId,
        excerpt: chosen.excerpt,
        label: chosen.label,
        evidenceLinkId: chosen.evidenceLinkId,
      },
    ];
    void syncClaimEvidence(nextRefs, "verified", evidenceTarget.userEditedState);
  };

  const handleDetachEvidence = (factType: string, factId: string) => {
    if (!evidenceTarget) return;
    const nextRefs = evidenceTarget.evidenceRefs.filter(
      (r) => !(r.factType === factType && r.factId === factId)
    );
    const nextVer: ClaimVerificationStatus =
      nextRefs.length > 0 ? evidenceTarget.verificationStatus : "needs_review";
    void syncClaimEvidence(nextRefs, nextVer, evidenceTarget.userEditedState);
  };

  const handleVerifyManualEdit = () => {
    if (!evidenceTarget) return;
    void syncClaimEvidence(
      evidenceTarget.evidenceRefs,
      "verified",
      "user_verified"
    );
  };

  const handleCreateVersion = async () => {
    if (!structuredContent || !templateSettings) return;
    setCreatingVersion(true);
    try {
      await flushPendingSave();
      const res = await createResumeVersion(draftId);
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              versions:
                res.versions.length > 0 ? res.versions : prev.versions,
              versionCount:
                res.versions.length > 0
                  ? res.versions.length
                  : prev.versionCount,
            }
          : prev
      );
      toast({
        title: res.version
          ? `Saved immutable snapshot v${res.version.versionNumber}`
          : "Saved immutable resume version",
        tone: "accent",
      });
      void loadDraft();
    } catch (err) {
      toast({
        title: "Could not snapshot resume version",
        description: err instanceof Error ? err.message : "Snapshot failed.",
        tone: "danger",
      });
    } finally {
      setCreatingVersion(false);
    }
  };

  const handleOpenApplicationWorkspace = async () => {
    if (!draft) return;
    setOpeningApplication(true);
    try {
      await flushPendingSave();
      const app = await createOrEnsureApplication({
        jobId: draft.jobId,
        searchProfileId: draft.searchProfileId ?? undefined,
      });
      toast({
        title: "Application & cover letter ready",
        description: `${draft.jobTitle} at ${draft.companyName}`,
        tone: "accent",
      });
      router.push(
        `/applications?applicationId=${encodeURIComponent(app.id)}#cover-letter`
      );
    } catch (err) {
      toast({
        title: "Could not open application workspace",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setOpeningApplication(false);
    }
  };

  const handleExport = async (format: ExportFormat) => {
    if (!structuredContent || !templateSettings) return;
    setExportingFormat(format);
    setPdfMissingNotice(null);
    try {
      await flushPendingSave();

      const res = await exportResumeDraft(draftId, format);
      if (res.downloadUrl) {
        triggerBrowserDownload(res.downloadUrl);
      }
      toast({
        title: `Exported ${format.toUpperCase()}`,
        description: res.version
          ? `Immutable snapshot v${res.version.versionNumber} saved.`
          : "Download started.",
        tone: "accent",
      });
      void loadDraft();
    } catch (err) {
      if (
        err instanceof ResumeApiError &&
        err.code === "PDF_BROWSER_MISSING"
      ) {
        setPdfMissingNotice(err.message);
        toast({
          title: "PDF browser runtime missing",
          description:
            "Install the local Chromium runtime using `npm run setup:pdf-browser` to export PDFs.",
          tone: "warning",
        });
      } else {
        toast({
          title: `Could not export ${format.toUpperCase()}`,
          description: err instanceof Error ? err.message : "Export failed.",
          tone: "danger",
        });
      }
    } finally {
      setExportingFormat(null);
    }
  };

  // Load Role Personas on mount
  React.useEffect(() => {
    let active = true;
    void listPersonas()
      .then((items) => {
        if (!active) return;
        const enabled = items.filter((p) => p.enabled);
        setPersonas(enabled);
        setSelectedPersonaId((prev) => {
          if (prev && enabled.some((p) => p.id === prev)) return prev;
          const def = enabled.find((p) => p.isDefault) ?? enabled[0];
          return def?.id ?? "";
        });
      })
      .catch((err) => {
        if (!active) return;
        const message =
          err instanceof Error ? err.message : "Could not load personas.";
        // Persona exclusions cannot be trusted without the persona list, so
        // surface the failure instead of silently offering excluded bullets.
        toast({
          title: "Could not load role personas",
          description: message,
          tone: "danger",
        });
      });
    return () => {
      active = false;
    };
  }, [toast]);

  // Debounced Generated PDF Preview fetch whenever in PDF mode
  React.useEffect(() => {
    if (previewMode !== "pdf" || !structuredContent || !templateSettings) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      setPdfPreviewLoading(true);
      setPdfPreviewError(null);
      void fetchResumePdfPreview(
        draftId,
        {
          structuredContent: sanitizeStructuredContentForApi(structuredContent),
          templateSettings,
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
                : "Failed to render PDF preview.",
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
  }, [
    draftId,
    pdfPreviewNonce,
    previewMode,
    structuredContent,
    templateSettings,
  ]);

  const flushPendingSave = React.useCallback(async () => {
    const snapshot = latestSnapshotRef.current;
    if (!snapshot) return;
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    // Queue behind any in-flight autosave and surface failures so callers do
    // not proceed (export, version, ATS) with unsaved local content.
    const saved = await persistSnapshot(snapshot);
    if (!saved) {
      throw new Error("Could not save the latest changes. Try again.");
    }
  }, [persistSnapshot]);

  const handleEvaluateAts = async () => {
    setEvaluatingAts(true);
    try {
      await flushPendingSave();
      const res = await evaluateResumeAts(draftId, { includePdfCheck: true });
      setAtsEvaluation(res.evaluation);
      setAtsHistory((prev) => {
        const filtered = prev.filter((item) => item.id !== res.evaluation.id);
        return [...filtered, res.evaluation].sort(
          (a, b) => a.passNumber - b.passNumber
        );
      });
      if (res.draft) {
        setDraft(res.draft);
      }
      toast({
        title: `ATS score: ${Math.round(res.evaluation.compositeScore)} / ${Math.round(res.evaluation.thresholdTarget)}`,
        description:
          res.evaluation.status === "threshold_met"
            ? "Threshold met for this role."
            : "Review mismatch diagnostics or run Refine to Threshold.",
        tone: res.evaluation.status === "threshold_met" ? "accent" : "warning",
      });
    } catch (err) {
      toast({
        title: "ATS evaluation failed",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setEvaluatingAts(false);
    }
  };

  const handleRefineToThreshold = async () => {
    if (!structuredContent || !templateSettings) return;
    setRefiningAts(true);
    try {
      await flushPendingSave();
      setUndoStack((stack) => [
        ...stack.slice(-24),
        { structuredContent, templateSettings },
      ]);
      const res = await refineResumeToThreshold(draftId, {});
      applyDraftPayload(res.draft);
      if (res.evaluations.length > 0) {
        setAtsHistory(res.evaluations);
      }
      if (res.latestEvaluation) {
        setAtsEvaluation(res.latestEvaluation);
      }
      toast({
        title:
          res.latestEvaluation?.status === "threshold_met"
            ? `Refined to ${Math.round(res.latestEvaluation.compositeScore)} (Threshold Met)`
            : `Refinement ran ${res.passesRun} ${res.passesRun === 1 ? "pass" : "passes"}`,
        description: res.improved
          ? "Grounded resume improvements applied."
          : "No further grounded ATS gains found with current verified facts.",
        tone: res.improved ? "accent" : "neutral",
      });
    } catch (err) {
      toast({
        title: "Refinement failed",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setRefiningAts(false);
    }
  };

  const handleApplyProposedContent = async (
    nextContent: StructuredResumeContent
  ) => {
    const currentSnapshot = latestSnapshotRef.current;
    if (!currentSnapshot) {
      throw new Error("Resume draft is still loading. Try again.");
    }
    await flushPendingSave();
    const normalized = reindexStructuredContent(nextContent);
    const updated = await applyGroundedAiResumeUpdate(
      draftId,
      sanitizeStructuredContentForApi(normalized),
      currentSnapshot.templateSettings
    );
    setUndoStack((stack) => [...stack.slice(-24), currentSnapshot]);
    applyDraftPayload(updated);
  };

  const handleOpenMasterBulletPicker = async (
    sectionId: string,
    entryId: string,
    entryLabel: string
  ) => {
    setMasterPickerTarget({ sectionId, entryId, entryLabel });
    setMasterPickerError(null);
    setLoadingMasterBullets(true);
    try {
      let personaId = selectedPersonaId || draft?.personaId || "";
      if (!personaId) {
        // The mount-time persona load may have failed silently; resolve the
        // default here so persona exclusions are never skipped.
        const personaList = await listPersonas();
        const enabled = personaList.filter((p) => p.enabled);
        personaId = (enabled.find((p) => p.isDefault) ?? enabled[0])?.id ?? "";
      }
      const [profileRes, variantsRes, excludedKeys] = await Promise.all([
        careerProfilePayload
          ? Promise.resolve(careerProfilePayload)
          : getCareerProfile(),
        bulletVariants.length > 0
          ? Promise.resolve(bulletVariants)
          : listBulletVariants(),
        getPersonaExcludedItemKeys(personaId),
      ]);
      setCareerProfilePayload(profileRes);
      setBulletVariants(variantsRes);
      setMasterPickerExcludedKeys(excludedKeys);
    } catch (err) {
      // Fail closed: without the exclusion list we cannot tell which items are
      // hidden for this persona, so do not offer any bullets.
      const message =
        err instanceof Error ? err.message : "Request failed.";
      setMasterPickerError(message);
      setBulletVariants([]);
      setCareerProfilePayload(null);
      setMasterPickerExcludedKeys([]);
      toast({
        title: "Could not load Master Resume bullets",
        description: message,
        tone: "danger",
      });
    } finally {
      setLoadingMasterBullets(false);
    }
  };

  const handleInsertMasterBullet = (
    text: string,
    evidenceRefs: ResumeEvidenceRef[]
  ) => {
    if (!masterPickerTarget) return;
    const { sectionId, entryId } = masterPickerTarget;
    updateContent((prev) => ({
      ...prev,
      sections: prev.sections.map((sec) =>
        sec.id === sectionId
          ? {
              ...sec,
              entries: sec.entries.map((ent) =>
                ent.id === entryId
                  ? {
                      ...ent,
                      bullets: [
                        ...ent.bullets,
                        {
                          id: createStableClaimId(ent.bullets.length + 1),
                          sectionId: sec.id,
                          stableEntryId: ent.id,
                          text,
                          sortOrder: ent.bullets.length,
                          evidenceRefs,
                          userEditedState: "user_verified",
                          verificationStatus:
                            evidenceRefs.length > 0
                              ? "verified"
                              : "needs_review",
                        },
                      ],
                    }
                  : ent
              ),
            }
          : sec
      ),
    }));
    toast({
      title: "Inserted verified Master Resume bullet",
      tone: "accent",
    });
  };

  const handleApplyPersonaToHeaderAndSummary = (persona: PersonaSummary) => {
    updateContent((prev) => {
      const hasSummary = prev.sections.some((s) => s.type === "summary");
      return {
        ...prev,
        header: {
          ...prev.header,
          headline: persona.customHeadline ?? prev.header.headline,
        },
        sections: hasSummary
          ? prev.sections.map((sec) =>
              sec.type === "summary" && persona.customSummary
                ? {
                    ...sec,
                    summaryText: persona.customSummary,
                    summaryUserEditedState: "user_edited",
                  }
                : sec
            )
          : prev.sections,
      };
    });
    toast({
      title: `Applied "${persona.name}" headline & summary`,
      tone: "accent",
    });
  };

  const handleRetailorWithPersona = async () => {
    if (!draft?.jobId || !selectedPersonaId) return;
    setRetailoringPersona(true);
    try {
      await flushPendingSave();
      const updated = await tailorResumeForJob(draft.jobId, {
        searchProfileId: draft.searchProfileId,
        personaId: selectedPersonaId,
        regenerate: true,
      });
      applyDraftPayload(updated);
      toast({
        title: "Re-tailored resume with selected persona",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not re-tailor with persona",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setRetailoringPersona(false);
    }
  };

  const matchedKeywordSet = React.useMemo(() => {
    return new Set(
      (atsEvaluation?.matchedKeywords ?? []).map((kw) => kw.toLowerCase())
    );
  }, [atsEvaluation]);

  const previewGapKeywords = React.useMemo(() => {
    return Array.from(
      new Set([
        ...(atsEvaluation?.missingRequired ?? []),
        ...(atsEvaluation?.missingPreferred ?? []),
      ])
    );
  }, [atsEvaluation]);

  const factLabelByKey = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const fact of verifiedFacts) {
      map.set(`${fact.factType}:${fact.factId}`, fact.label);
    }
    for (const variant of bulletVariants) {
      map.set(`variant:${variant.id}`, variant.variantLabel);
    }
    return map;
  }, [verifiedFacts, bulletVariants]);

  const formatEvidenceKey = React.useCallback(
    (key: string): string => {
      const direct = factLabelByKey.get(key);
      if (direct) return direct;
      if (key.startsWith("exp-line:")) {
        const id = key.split(":")[1] ?? "";
        return (
          factLabelByKey.get(`experience:${id}`) ??
          `Experience ${id.slice(0, 8)}`
        );
      }
      if (key.startsWith("proj-line:")) {
        const id = key.split(":")[1] ?? "";
        return factLabelByKey.get(`project:${id}`) ?? `Project ${id.slice(0, 8)}`;
      }
      if (key.startsWith("skill:")) {
        const id = key.slice("skill:".length);
        return factLabelByKey.get(key) ?? `Skill ${id.slice(0, 8)}`;
      }
      if (key.startsWith("variant:")) {
        const id = key.slice("variant:".length);
        return `Bullet variant ${id.slice(0, 8)}`;
      }
      if (key.startsWith("ach:")) {
        const id = key.slice("ach:".length);
        return (
          factLabelByKey.get(`achievement:${id}`) ??
          `Achievement ${id.slice(0, 8)}`
        );
      }
      if (key.startsWith("edu:")) {
        const id = key.slice("edu:".length);
        return factLabelByKey.get(`education:${id}`) ?? `Education ${id.slice(0, 8)}`;
      }
      if (key.startsWith("claim-")) {
        return `Claim ${key.slice(0, 18)}`;
      }
      return key;
    },
    [factLabelByKey]
  );

  const previewHtml = React.useMemo(() => {
    if (!structuredContent || !templateSettings) return "";
    if (
      !highlightKeywordsEnabled &&
      serverPreviewHtml &&
      saveStatus === "saved"
    ) {
      return serverPreviewHtml;
    }
    return buildClientResumePreviewHtml(structuredContent, templateSettings, {
      highlightKeywords: highlightKeywordsEnabled
        ? atsEvaluation?.matchedKeywords ?? []
        : undefined,
    });
  }, [
    atsEvaluation?.matchedKeywords,
    highlightKeywordsEnabled,
    saveStatus,
    serverPreviewHtml,
    structuredContent,
    templateSettings,
  ]);

  const measureLivePreviewHeight = React.useCallback(
    (iframe: HTMLIFrameElement | null) => {
      if (!iframe) return;
      try {
        const doc = iframe.contentDocument;
        if (!doc) return;
        const height = Math.max(
          doc.documentElement?.scrollHeight ?? 0,
          doc.body?.scrollHeight ?? 0
        );
        if (height > 0) {
          setLivePreviewHeight(Math.ceil(height) + 2);
        }
      } catch {
        // Cross-origin preview documents keep the estimated fallback height.
      }
    },
    []
  );

  React.useEffect(() => {
    const onResize = () => measureLivePreviewHeight(livePreviewIframeRef.current);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [measureLivePreviewHeight]);

  const draftEstimatedPages = draft?.estimatedPages ?? null;
  const estimatedPages = React.useMemo(() => {
    if (!structuredContent || !templateSettings) return 1;
    if (draftEstimatedPages && saveStatus === "saved") {
      return draftEstimatedPages;
    }
    return estimateResumePages(structuredContent, templateSettings);
  }, [draftEstimatedPages, saveStatus, structuredContent, templateSettings]);

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-full rounded-[8px]" />
        <div className="grid gap-4 min-[1100px]:grid-cols-[44%_56%]">
          <Skeleton className="h-[640px] w-full rounded-[8px]" />
          <Skeleton className="h-[640px] w-full rounded-[8px]" />
        </div>
      </div>
    );
  }

  if (loadError || !draft || !structuredContent || !templateSettings) {
    return (
      <div className="rounded-[8px] border border-[#E4B8B4] bg-[#F8EAE8] p-6 text-[14px] text-[var(--danger)]">
        <p className="font-semibold">Could not open resume studio</p>
        <p className="mt-1 text-[13px]">
          {loadError ?? "Resume draft was not found."}
        </p>
        <div className="mt-4 flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadDraft({ allowWhileDirty: true })}
          >
            Retry
          </Button>
          <Link
            href="/resumes"
            className="inline-flex h-8 items-center rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-3 text-[13px] font-medium text-[var(--text-primary)]"
          >
            Back to Resumes
          </Link>
        </div>
      </div>
    );
  }

  const allVersions: ResumeVersionRecord[] = draft.versions;
  const allExports: DocumentExportRecord[] = [
    ...draft.exports,
    ...allVersions.flatMap((v) => v.exports),
  ].filter(
    (exp, idx, arr) => arr.findIndex((other) => other.id === exp.id) === idx
  );

  return (
    <div className="space-y-4 pb-8">
      {/* Studio Top Bar */}
      <div className="flex flex-col gap-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <Link
                href="/resumes"
                className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Resumes
              </Link>
              <span aria-hidden="true">/</span>
              {draft.jobId ? (
                <Link
                  href={`/jobs/${encodeURIComponent(draft.jobId)}`}
                  className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline"
                >
                  <span>{draft.companyName}</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </Link>
              ) : (
                <span>{draft.companyName}</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="truncate text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
                {draft.jobTitle}
              </h2>
              <Badge
                tone={
                  saveStatus === "error"
                    ? "danger"
                    : saveStatus === "saving" || saveStatus === "dirty"
                      ? "warning"
                      : "accent"
                }
              >
                {saveStatus === "saving"
                  ? "Saving..."
                  : saveStatus === "dirty"
                    ? "Unsaved edits"
                    : saveStatus === "error"
                      ? "Save failed"
                      : "Saved"}
              </Badge>
              {draft.searchProfileName ? (
                <Badge tone="neutral">{draft.searchProfileName}</Badge>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              Undo ({undoStack.length})
            </Button>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowLayoutControls((v) => !v)}
              aria-expanded={showLayoutControls}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Layout &amp; Paper
            </Button>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowVersionHistory((v) => !v)}
              aria-expanded={showVersionHistory}
            >
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              Versions ({allVersions.length})
            </Button>

            <Button
              variant="secondary"
              size="sm"
              loading={creatingVersion}
              onClick={() => void handleCreateVersion()}
            >
              Snapshot version
            </Button>
          </div>
        </div>

        {/* ATS Score Gate Meter & Mismatch Banner */}
        <AtsMeterBar
          evaluation={atsEvaluation}
          latestScore={draft.latestAtsScore}
          atsStatus={draft.atsStatus}
          evaluating={evaluatingAts}
          refining={refiningAts}
          onEvaluateAts={() => void handleEvaluateAts()}
          onRefineToThreshold={() => void handleRefineToThreshold()}
          onAddressGapsWithAi={(keywords) => {
            setEditorTab("ai");
            setMobilePane("edit");
            setAiPrefillRequest((prev) => ({
              nonce: (prev?.nonce ?? 0) + 1,
              scope: "address_gaps",
              keywords,
            }));
          }}
        />

        {/* Export & Format Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
            <span className="font-data">
              Template:{" "}
              {RESUME_TEMPLATE_CATALOG.find(
                (template) => template.id === templateSettings.template
              )?.name ?? "ATS Modern"}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-data">
              Paper: {templateSettings.paperSize}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-data">
              Margins: {templateSettings.marginPreset}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-data">
              Est. {estimatedPages} {estimatedPages === 1 ? "page" : "pages"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={exportingFormat === "docx"}
              disabled={exportingFormat !== null}
              onClick={() => void handleExport("docx")}
            >
              <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
              Export DOCX
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={exportingFormat === "pdf"}
              disabled={exportingFormat !== null}
              onClick={() => void handleExport("pdf")}
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              Export PDF
            </Button>
            <Button
              variant="outline"
              size="sm"
              loading={exportingFormat === "md"}
              disabled={exportingFormat !== null}
              onClick={() => void handleExport("md")}
            >
              <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
              Export Markdown
            </Button>
            <Button
              variant="outline"
              size="sm"
              loading={exportingFormat === "txt"}
              disabled={exportingFormat !== null}
              onClick={() => void handleExport("txt")}
            >
              Export TXT
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={openingApplication}
              disabled={openingApplication}
              onClick={() => void handleOpenApplicationWorkspace()}
            >
              <Briefcase className="h-3.5 w-3.5" aria-hidden="true" />
              Application &amp; cover letter
            </Button>
          </div>
        </div>

        {/* PDF Browser Missing Notice */}
        {pdfMissingNotice ? (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-[6px] border border-[#DFC99B] bg-[#F5EFE2] p-3 text-[13px] text-[var(--text-primary)]"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="font-semibold">
                  Local Playwright PDF browser runtime is not installed
                </p>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  {pdfMissingNotice} Run the setup script once in your workspace
                  directory to install the pinned Chromium runtime under{" "}
                  <code className="font-data">APP_DATA_DIR</code>, then retry
                  PDF export (DOCX, Markdown, and TXT remain available):
                </p>
                <div className="mt-1 inline-flex items-center gap-2 rounded-[4px] border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1 font-data text-[12px]">
                  <Terminal
                    className="h-3.5 w-3.5 text-[var(--accent)]"
                    aria-hidden="true"
                  />
                  <span>npm run setup:pdf-browser</span>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Layout & Paper Controls Panel */}
        {showLayoutControls ? (
          <div className="grid gap-4 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-3.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-2 sm:col-span-2 lg:col-span-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                  ATS-friendly template
                </label>
                <span className="inline-flex items-center gap-1 rounded-[4px] border border-[#C9D8C4] bg-[#EEF5EB] px-2 py-0.5 text-[10px] font-medium text-[#2F5A31]">
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  Single column · selectable text · no tables
                </span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {RESUME_TEMPLATE_CATALOG.map((template) => {
                  const active = templateSettings.template === template.id;
                  return (
                    <button
                      key={template.id}
                      type="button"
                      onClick={() =>
                        updateSettings((prev) => ({
                          ...prev,
                          template: template.id,
                        }))
                      }
                      aria-pressed={active}
                      className={cn(
                        "rounded-[6px] border p-2.5 text-left transition-colors",
                        active
                          ? "border-[var(--accent)] bg-[var(--surface)]"
                          : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--text-tertiary)]"
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                          {template.name}
                        </span>
                        {active ? (
                          <Check
                            className="h-3.5 w-3.5 text-[var(--accent)]"
                            aria-hidden="true"
                          />
                        ) : template.id === "ats-modern" ? (
                          <span className="rounded-[3px] bg-[#EEF5EB] px-1.5 py-0.5 text-[9px] font-medium text-[#2F5A31]">
                            Recommended
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-[var(--text-secondary)]">
                        {template.tagline}
                      </p>
                      <p className="mt-1 text-[10px] leading-snug text-[var(--text-tertiary)]">
                        {template.bestFor}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                Paper size
              </label>
              <div className="grid grid-cols-2 gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-1">
                {(["A4", "Letter"] as PaperSize[]).map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() =>
                      updateSettings((prev) => ({ ...prev, paperSize: size }))
                    }
                    className={cn(
                      "h-7 rounded-[4px] text-[12px] font-medium transition-colors",
                      templateSettings.paperSize === size
                        ? "bg-[var(--accent)] text-[var(--on-accent)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    )}
                  >
                    {size === "Letter" ? "US Letter" : "A4"}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                Margin preset
              </label>
              <Select
                value={templateSettings.marginPreset}
                onValueChange={(val) =>
                  updateSettings((prev) => ({
                    ...prev,
                    marginPreset: val as MarginPreset,
                  }))
                }
              >
                <SelectTrigger className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="compact">Compact</SelectItem>
                  <SelectItem value="standard">Standard</SelectItem>
                  <SelectItem value="relaxed">Relaxed</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                Font scale
              </label>
              <Select
                value={String(templateSettings.fontSizeScale)}
                onValueChange={(val) =>
                  updateSettings((prev) => ({
                    ...prev,
                    fontSizeScale: Number(val),
                  }))
                }
              >
                <SelectTrigger className="h-8 font-data text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0.9">90% (Compact)</SelectItem>
                  <SelectItem value="0.95">95%</SelectItem>
                  <SelectItem value="1">100% (Standard)</SelectItem>
                  <SelectItem value="1.05">105%</SelectItem>
                  <SelectItem value="1.1">110% (Large)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                Line height scale
              </label>
              <Select
                value={String(templateSettings.lineHeightScale)}
                onValueChange={(val) =>
                  updateSettings((prev) => ({
                    ...prev,
                    lineHeightScale: Number(val),
                  }))
                }
              >
                <SelectTrigger className="h-8 font-data text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0.9">0.90x (Tight)</SelectItem>
                  <SelectItem value="1">1.00x (Standard)</SelectItem>
                  <SelectItem value="1.1">1.10x</SelectItem>
                  <SelectItem value="1.2">1.20x (Relaxed)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="border-t border-[var(--border)] pt-3 sm:col-span-2 lg:col-span-4">
              <div className="mb-2 text-[12px] font-medium text-[var(--text-secondary)]">
                Optional section visibility
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {VISIBILITY_TOGGLES.map((item) => {
                  const checked = templateSettings[item.key];
                  return (
                    <label
                      key={item.key}
                      className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-primary)]"
                    >
                      <Switch
                        checked={checked}
                        onCheckedChange={(nextChecked) =>
                          updateSettings((prev) => ({
                            ...prev,
                            [item.key]: nextChecked,
                          }))
                        }
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}

        {/* Immutable Version History Panel */}
        {showVersionHistory ? (
          <div className="space-y-4 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-3.5">
            {/* ATS Score Trajectory */}
            {atsHistory.length > 0 ? (
              <div className="space-y-2 border-b border-[var(--border)] pb-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[12px] font-semibold tracking-wide text-[var(--text-tertiary)] uppercase">
                    ATS Score Trajectory
                  </h3>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                    {atsHistory.length} {atsHistory.length === 1 ? "pass" : "passes"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {atsHistory.map((item, idx) => {
                    const prev = idx > 0 ? atsHistory[idx - 1] : null;
                    const delta = prev
                      ? Math.round(item.compositeScore) -
                        Math.round(prev.compositeScore)
                      : null;
                    return (
                      <div
                        key={item.id}
                        className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#DAD9D2] bg-[#F5F4F0] px-2.5 py-1 font-mono text-[11px] tabular-nums"
                      >
                        <span className="text-[#55584F]">
                          Pass {item.passNumber}:
                        </span>
                        <span className="font-semibold text-[#22231F]">
                          {Math.round(item.compositeScore)}
                        </span>
                        {delta !== null ? (
                          <span
                            className={
                              delta > 0
                                ? "text-[#416653]"
                                : delta < 0
                                  ? "text-[#A33B32]"
                                  : "text-[#55584F]"
                            }
                          >
                            ({delta >= 0 ? `+${delta}` : delta})
                          </span>
                        ) : null}
                        <Badge
                          tone={
                            item.status === "threshold_met"
                              ? "accent"
                              : item.status === "mismatch"
                                ? "danger"
                                : "warning"
                          }
                          className="text-[10px]"
                        >
                          {item.status === "threshold_met"
                            ? "Met"
                            : item.status === "mismatch"
                              ? "Mismatch"
                              : "Below"}
                        </Badge>
                      </div>
                    );
                  })}
                </div>
                {atsHistory.some((item) => item.evidenceUsed.length > 0) ? (
                  <div className="space-y-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface-muted)] p-2 text-[11px] text-[#55584F]">
                    {atsHistory.map((item, idx) => {
                      const prev = idx > 0 ? atsHistory[idx - 1] : null;
                      const resolved = prev
                        ? Array.from(
                            new Set([
                              ...prev.missingRequired,
                              ...prev.missingPreferred,
                            ])
                          ).filter(
                            (kw) =>
                              ![...item.missingRequired, ...item.missingPreferred].includes(
                                kw
                              )
                          )
                        : [];
                      if (item.evidenceUsed.length === 0 && resolved.length === 0) {
                        return null;
                      }
                      return (
                        <div
                          key={`${item.id}-evidence`}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          <span className="font-mono tabular-nums text-[#22231F]">
                            Pass {item.passNumber}:
                          </span>
                          {resolved.length > 0 ? (
                            <span className="text-[#416653]">
                              resolved {resolved.slice(0, 4).join(", ")}
                            </span>
                          ) : null}
                          {item.evidenceUsed.length > 0 ? (
                            <span className="text-[#55584F]">
                              Master facts used:{" "}
                              <span className="font-mono text-[10px]">
                                {item.evidenceUsed.slice(0, 6).map((key, idx) => {
                                  const mapped =
                                    item.resolvedKeywordsByFact?.[key] ?? [];
                                  return (
                                    <React.Fragment key={key}>
                                      {idx > 0 ? ", " : ""}
                                      <span title={key}>
                                        {formatEvidenceKey(key)}
                                      </span>
                                      {mapped.length > 0 ? (
                                        <span className="text-[#416653]">
                                          {" "}
                                          → {mapped.join(", ")}
                                        </span>
                                      ) : null}
                                    </React.Fragment>
                                  );
                                })}
                              </span>
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-semibold tracking-wide text-[var(--text-tertiary)] uppercase">
                Immutable version history
              </h3>
              <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                Profile hash:{" "}
                {draft.careerProfileHash
                  ? draft.careerProfileHash.slice(0, 8)
                  : "—"}
              </span>
            </div>

            {allVersions.length === 0 && allExports.length === 0 ? (
              <p className="mt-2 text-[12px] text-[var(--text-secondary)]">
                No immutable versions yet. Exporting DOCX, PDF, Markdown, or TXT
                automatically creates an immutable version snapshot.
              </p>
            ) : (
              <div className="mt-2.5 divide-y divide-[var(--border)] border-t border-[var(--border)]">
                {allVersions.map((ver) => (
                  <div
                    key={ver.id}
                    className="flex flex-col justify-between gap-2 py-2.5 sm:flex-row sm:items-center"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-[12px]">
                      <Badge tone="accent" className="font-data">
                        v{ver.versionNumber}
                      </Badge>
                      <span className="font-data text-[11px] text-[var(--text-secondary)]">
                        sha256:{ver.contentHash.slice(0, 10)}
                      </span>
                      <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                        {formatDateTime(ver.createdAt)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {ver.exports.map((exp) =>
                        exp.downloadUrl ? (
                          <a
                            key={exp.id}
                            href={exp.downloadUrl}
                            download
                            className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface)] px-2 font-data text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                          >
                            <Download className="h-3 w-3" aria-hidden="true" />
                            <span>{exp.format.toUpperCase()}</span>
                          </a>
                        ) : null
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* Mobile (<1100px) Segmented Edit | Preview Switcher */}
      <div className="flex items-center justify-between gap-2 min-[1100px]:hidden">
        <div
          role="tablist"
          aria-label="Resume studio view"
          className="inline-grid w-full max-w-[260px] grid-cols-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === "edit"}
            onClick={() => setMobilePane("edit")}
            className={cn(
              "h-8 rounded-[4px] text-[13px] font-medium transition-colors",
              mobilePane === "edit"
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            )}
          >
            Edit
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === "preview"}
            onClick={() => setMobilePane("preview")}
            className={cn(
              "h-8 rounded-[4px] text-[13px] font-medium transition-colors",
              mobilePane === "preview"
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            )}
          >
            Preview
          </button>
        </div>
        <span className="font-data text-[12px] text-[var(--text-secondary)]">
          {estimatedPages}p · {templateSettings.paperSize}
        </span>
      </div>

      {/* Split-Pane Studio: >=1100px 44% Editor Rail / 56% Live Paper Preview */}
      <div className="grid gap-5 min-[1100px]:grid-cols-[44%_56%] min-[1100px]:items-start">
        {/* Left Editor Rail */}
        <div
          className={cn(
            "space-y-3",
            mobilePane === "preview" ? "hidden min-[1100px]:block" : "block"
          )}
        >
          {/* Manual Editor | AI Update Form Segmented Toggle */}
          <div
            role="tablist"
            aria-label="Resume editor mode"
            className="grid grid-cols-2 rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={editorTab === "manual"}
              onClick={() => setEditorTab("manual")}
              className={cn(
                "h-8 rounded-[4px] text-[12px] font-medium transition-colors",
                editorTab === "manual"
                  ? "bg-[#416653] text-white"
                  : "text-[#55584F] hover:text-[#22231F]"
              )}
            >
              Manual Editor
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={editorTab === "ai"}
              onClick={() => setEditorTab("ai")}
              className={cn(
                "inline-flex h-8 items-center justify-center gap-1.5 rounded-[4px] text-[12px] font-medium transition-colors",
                editorTab === "ai"
                  ? "bg-[#416653] text-white"
                  : "text-[#55584F] hover:text-[#22231F]"
              )}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>AI Update Form</span>
            </button>
          </div>

          {editorTab === "ai" ? (
            <AiUpdateForm
              key={aiPrefillRequest?.nonce ?? 0}
              draftId={draftId}
              structuredContent={structuredContent}
              latestEvaluation={atsEvaluation}
              prefillRequest={aiPrefillRequest}
              onBeforePreview={flushPendingSave}
              onApplyProposedContent={handleApplyProposedContent}
            />
          ) : (
            <>
              {/* Role Persona Switcher */}
              {personas.length > 0 ? (
                <div className="space-y-2 rounded-[8px] border border-[#DAD9D2] bg-[#FBFAF7] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#22231F]">
                      <Briefcase
                        className="h-3.5 w-3.5 text-[#416653]"
                        aria-hidden="true"
                      />
                      <span>Role Persona</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        disabled={!selectedPersonaId}
                        onClick={() => {
                          const found = personas.find(
                            (p) => p.id === selectedPersonaId
                          );
                          if (found) handleApplyPersonaToHeaderAndSummary(found);
                        }}
                      >
                        <UserCheck className="h-3 w-3" aria-hidden="true" />
                        <span>Apply Headline &amp; Summary</span>
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        loading={retailoringPersona}
                        disabled={!selectedPersonaId}
                        onClick={() => void handleRetailorWithPersona()}
                      >
                        <span>Re-tailor</span>
                      </Button>
                    </div>
                  </div>
                  <Select
                    value={selectedPersonaId}
                    onValueChange={setSelectedPersonaId}
                  >
                    <SelectTrigger className="h-8 text-[12px]">
                      <SelectValue placeholder="Choose a career persona..." />
                    </SelectTrigger>
                    <SelectContent>
                      {personas.map((persona) => (
                        <SelectItem key={persona.id} value={persona.id}>
                          {persona.name}
                          {persona.targetRoleFocus
                            ? ` · ${persona.targetRoleFocus}`
                            : ""}
                          {persona.isDefault ? " (Default)" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              {/* Collapsible Header Fields Editor */}
              <div className="rounded-[8px] border border-[#DAD9D2] bg-[#FBFAF7] p-3">
                <button
                  type="button"
                  onClick={() => setShowHeaderEditor((v) => !v)}
                  aria-expanded={showHeaderEditor}
                  className="flex w-full items-center justify-between text-left"
                >
                  <div>
                    <div className="text-[12px] font-semibold uppercase tracking-wide text-[#22231F]">
                      Header &amp; Contact
                    </div>
                    <div className="text-[11px] text-[#55584F]">
                      {structuredContent.header.fullName}
                      {structuredContent.header.headline
                        ? ` · ${structuredContent.header.headline}`
                        : ""}
                    </div>
                  </div>
                  {showHeaderEditor ? (
                    <ChevronUp className="h-4 w-4 text-[#55584F]" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-[#55584F]" aria-hidden="true" />
                  )}
                </button>

                {showHeaderEditor ? (
                  <div className="mt-3 grid gap-2.5 border-t border-[#DAD9D2] pt-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[#55584F]">
                        Full name
                      </label>
                      <Input
                        value={structuredContent.header.fullName}
                        onChange={(e) =>
                          updateContent((prev) => ({
                            ...prev,
                            header: { ...prev.header, fullName: e.target.value },
                          }), true, "header:fullName")
                        }
                        className="h-8 text-[12px]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[#55584F]">
                        Headline
                      </label>
                      <Input
                        value={structuredContent.header.headline ?? ""}
                        onChange={(e) =>
                          updateContent((prev) => ({
                            ...prev,
                            header: {
                              ...prev.header,
                              headline: e.target.value || null,
                            },
                          }), true, "header:headline")
                        }
                        className="h-8 text-[12px]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[#55584F]">
                        Email
                      </label>
                      <Input
                        value={structuredContent.header.email ?? ""}
                        onChange={(e) =>
                          updateContent((prev) => ({
                            ...prev,
                            header: {
                              ...prev.header,
                              email: e.target.value || null,
                            },
                          }), true, "header:email")
                        }
                        className="h-8 text-[12px]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-[#55584F]">
                        Phone
                      </label>
                      <Input
                        value={structuredContent.header.phone ?? ""}
                        onChange={(e) =>
                          updateContent((prev) => ({
                            ...prev,
                            header: {
                              ...prev.header,
                              phone: e.target.value || null,
                            },
                          }), true, "header:phone")
                        }
                        className="h-8 text-[12px]"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-[11px] font-medium text-[#55584F]">
                        Location
                      </label>
                      <Input
                        value={structuredContent.header.location ?? ""}
                        onChange={(e) =>
                          updateContent((prev) => ({
                            ...prev,
                            header: {
                              ...prev.header,
                              location: e.target.value || null,
                            },
                          }), true, "header:location")
                        }
                        className="h-8 text-[12px]"
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              {structuredContent.gapAnalysis &&
              structuredContent.gapAnalysis.length > 0 ? (
                <div className="rounded-[8px] border border-[#DFC99B] bg-[#F5EFE2] p-3 text-[12px]">
                  <div className="font-semibold text-[var(--warning)]">
                    Unverified JD gaps ({structuredContent.gapAnalysis.length})
                  </div>
                  <p className="mt-0.5 text-[var(--text-secondary)]">
                    These job requirements had no supporting verified profile facts
                    and were intentionally omitted from resume claims:
                  </p>
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[var(--text-primary)]">
                    {structuredContent.gapAnalysis.slice(0, 4).map((gap, idx) => (
                      <li key={gap.requirementId ?? idx}>{gap.text}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* Sortable Sections & Bullets via @dnd-kit/react */}
              <DragDropProvider
                onDragEnd={(event) => {
                  if (event.canceled) return;
                  const sourceType = event.operation.source?.type;
                  if (sourceType === "section") {
                    updateContent((prev) => ({
                      ...prev,
                      sections: move(prev.sections, event),
                    }));
                    return;
                  }
                  if (
                    typeof sourceType === "string" &&
                    sourceType.startsWith("bullet:")
                  ) {
                    const entryId = sourceType.slice("bullet:".length);
                    updateContent((prev) => ({
                      ...prev,
                      sections: prev.sections.map((sec) => ({
                        ...sec,
                        entries: sec.entries.map((ent) =>
                          ent.id === entryId
                            ? { ...ent, bullets: move(ent.bullets, event) }
                            : ent
                        ),
                      })),
                    }));
                  }
                }}
              >
                <div className="space-y-3">
                  {structuredContent.sections.map((section, sIdx) => (
                    <SortableSectionCard
                      key={section.id}
                      section={section}
                      index={sIdx}
                      total={structuredContent.sections.length}
                      matchedKeywords={matchedKeywordSet}
                      onMoveUp={() =>
                        updateContent((prev) => ({
                          ...prev,
                          sections: arraySwapItems(prev.sections, sIdx, sIdx - 1),
                        }))
                      }
                      onMoveDown={() =>
                        updateContent((prev) => ({
                          ...prev,
                          sections: arraySwapItems(prev.sections, sIdx, sIdx + 1),
                        }))
                      }
                      onUpdateSection={(updater, coalesceKey) =>
                        updateContent(
                          (prev) => ({
                            ...prev,
                            sections: prev.sections.map((s) =>
                              s.id === section.id ? updater(s) : s
                            ),
                          }),
                          true,
                          coalesceKey
                        )
                      }
                      onOpenEvidence={handleOpenEvidence}
                      onOpenMasterBulletPicker={(secId, entId, entLabel) =>
                        void handleOpenMasterBulletPicker(secId, entId, entLabel)
                      }
                    />
                  ))}
                </div>
              </DragDropProvider>
            </>
          )}
        </div>

        {/* Right Preview Pane: Fast Live Draft vs Generated PDF Preview */}
        <div
          className={cn(
            "min-w-0",
            mobilePane === "edit" ? "hidden min-[1100px]:block" : "block"
          )}
        >
          <div className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface-muted)] p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Resume preview mode"
                className="inline-flex items-center rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewMode === "live"}
                  onClick={() => setPreviewMode("live")}
                  className={cn(
                    "rounded-[4px] px-2.5 py-1 text-[12px] font-medium transition-colors",
                    previewMode === "live"
                      ? "bg-[#416653] text-white"
                      : "text-[#55584F] hover:text-[#22231F]"
                  )}
                >
                  Fast Live Draft
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewMode === "pdf"}
                  onClick={() => setPreviewMode("pdf")}
                  className={cn(
                    "rounded-[4px] px-2.5 py-1 text-[12px] font-medium transition-colors",
                    previewMode === "pdf"
                      ? "bg-[#416653] text-white"
                      : "text-[#55584F] hover:text-[#22231F]"
                  )}
                >
                  Generated PDF Preview
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                {previewMode === "live" ? (
                  <button
                    type="button"
                    aria-pressed={highlightKeywordsEnabled}
                    onClick={() => setHighlightKeywordsEnabled((v) => !v)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors",
                      highlightKeywordsEnabled
                        ? "border-[#416653] bg-[#E9F0EC] text-[#22231F]"
                        : "border-[#DAD9D2] bg-[#FBFAF7] text-[#55584F] hover:text-[#22231F]"
                    )}
                  >
                    <Highlighter className="h-3 w-3 text-[#416653]" aria-hidden="true" />
                    <span>ATS Keyword Highlight</span>
                  </button>
                ) : null}
                <span className="font-data">
                  {templateSettings.paperSize === "Letter"
                    ? "8.5 × 11 in"
                    : "210 × 297 mm"}{" "}
                  · Est. {estimatedPages} {estimatedPages === 1 ? "page" : "pages"}
                </span>
              </div>
            </div>

            {previewMode === "pdf" ? (
              <div className="h-[780px]">
                <PdfPreviewViewer
                  pdfBytes={pdfPreviewBytes}
                  loading={pdfPreviewLoading}
                  error={pdfPreviewError}
                  pageCount={pdfPreviewMeta.pageCount}
                  charCount={pdfPreviewMeta.charCount}
                  warnings={pdfPreviewMeta.warnings}
                  onRetry={() => setPdfPreviewNonce((n) => n + 1)}
                  onDownloadPdf={() => void handleExport("pdf")}
                  downloading={exportingFormat === "pdf"}
                  title="Generated PDF Preview"
                />
              </div>
            ) : (
              <div
                className={cn(
                  "flex flex-col gap-3",
                  highlightKeywordsEnabled && previewGapKeywords.length > 0
                    ? "min-[1280px]:flex-row min-[1280px]:items-start"
                    : ""
                )}
              >
                <div className="relative mx-auto w-full max-w-[760px] overflow-hidden rounded-[4px] border border-[var(--border-strong)] bg-white shadow-[0_8px_28px_rgba(34,35,31,0.10)]">
                  <iframe
                    ref={livePreviewIframeRef}
                    title="Live resume preview"
                    srcDoc={previewHtml}
                    sandbox="allow-same-origin"
                    onLoad={(event) =>
                      measureLivePreviewHeight(event.currentTarget)
                    }
                    className="block w-full border-0 bg-white"
                    style={{
                      height: `${
                        livePreviewHeight ??
                        Math.max(1, estimatedPages) * 780
                      }px`,
                    }}
                  />
                  {estimatedPages > 1 ? (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute right-0 left-0 border-t border-dashed border-[var(--warning)]/60"
                      style={{ top: `${Math.round(100 / estimatedPages)}%` }}
                    >
                      <span className="ml-2 inline-block -translate-y-1/2 rounded-[3px] bg-[#F5EFE2] px-1.5 py-0.5 font-data text-[10px] text-[var(--warning)]">
                        Page break guide
                      </span>
                    </div>
                  ) : null}
                </div>
                {highlightKeywordsEnabled && previewGapKeywords.length > 0 ? (
                  <aside className="w-full shrink-0 rounded-[6px] border border-[#DFC99B] bg-[#F5EFE2] p-2.5 text-[11px] text-[#55584F] min-[1280px]:w-[190px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--warning)]">
                        Unaddressed JD gaps
                      </span>
                      <span className="font-data tabular-nums text-[10px] text-[#855F1B]">
                        {previewGapKeywords.length}
                      </span>
                    </div>
                    <p className="mt-1 text-[10px] leading-snug text-[#6B5A35]">
                      Matched JD terms are highlighted in sage. These terms have no
                      verified Master evidence in this draft.
                    </p>
                    <ul className="mt-2 space-y-1">
                      {previewGapKeywords.slice(0, 12).map((kw) => (
                        <li
                          key={kw}
                          className="rounded-[3px] border border-[#DFC99B] bg-[#FBFAF7] px-1.5 py-0.5 font-mono text-[10px] text-[#22231F]"
                        >
                          {kw}
                        </li>
                      ))}
                    </ul>
                  </aside>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Add Bullet from Master Resume Picker Drawer */}
      <MasterBulletPickerDrawer
        open={Boolean(masterPickerTarget)}
        onOpenChange={(open) => {
          if (!open) setMasterPickerTarget(null);
        }}
        targetEntryLabel={masterPickerTarget?.entryLabel ?? null}
        targetEntryId={masterPickerTarget?.entryId ?? null}
        excludedItemKeys={masterPickerExcludedKeys}
        profile={careerProfilePayload}
        bulletVariants={bulletVariants}
        loading={loadingMasterBullets}
        error={masterPickerError}
        onInsertBullet={handleInsertMasterBullet}
      />

      {/* Claim Evidence Inspector Drawer */}
      <Drawer
        open={Boolean(evidenceTarget)}
        onOpenChange={(open) => {
          if (!open) setEvidenceTarget(null);
        }}
      >
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>Claim provenance &amp; evidence</DrawerTitle>
            <DrawerDescription>
              {evidenceTarget?.label ?? "Selected resume claim"}
            </DrawerDescription>
          </DrawerHeader>

          <DrawerBody className="space-y-5">
            {evidenceTarget ? (
              <>
                <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold tracking-wide text-[var(--text-tertiary)] uppercase">
                      Claim text
                    </span>
                    {(() => {
                      const b = provenanceBadge(
                        evidenceTarget.evidenceRefs,
                        evidenceTarget.verificationStatus,
                        evidenceTarget.userEditedState
                      );
                      return <Badge tone={b.tone}>{b.label}</Badge>;
                    })()}
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--text-primary)]">
                    {evidenceTarget.text || "(Empty claim)"}
                  </p>
                </div>

                {/* Linked Evidence Facts */}
                <div className="space-y-2">
                  <h4 className="text-[12px] font-semibold tracking-wide text-[var(--text-tertiary)] uppercase">
                    Linked career evidence ({evidenceTarget.evidenceRefs.length})
                  </h4>

                  {evidenceTarget.evidenceRefs.length === 0 ? (
                    <p className="rounded-[6px] border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-3 text-[12px] text-[var(--text-secondary)]">
                      No verified career profile fact is linked to this claim yet.
                      Attach a verified fact below or verify your manual edit.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {evidenceTarget.evidenceRefs.map((ref) => (
                        <div
                          key={`${ref.factType}:${ref.factId}`}
                          className="flex items-start justify-between gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-2.5 text-[12px]"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <Badge tone="accent" className="text-[11px]">
                                {ref.factType}
                              </Badge>
                              <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                                {ref.factId}
                              </span>
                            </div>
                            {ref.excerpt || ref.label ? (
                              <p className="text-[var(--text-primary)]">
                                {ref.excerpt ?? ref.label}
                              </p>
                            ) : null}
                          </div>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={savingClaim}
                            onClick={() =>
                              handleDetachEvidence(ref.factType, ref.factId)
                            }
                            aria-label="Detach evidence link"
                          >
                            Detach
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Attach Verified Fact */}
                <div className="space-y-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-3">
                  <h4 className="text-[12px] font-semibold text-[var(--text-primary)]">
                    Attach verified career profile fact
                  </h4>
                  {loadingFacts ? (
                    <Skeleton className="h-9 w-full rounded-[6px]" />
                  ) : verifiedFacts.length === 0 ? (
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      No verified facts found in your Career Profile.{" "}
                      <Link
                        href="/profile"
                        className="font-medium text-[var(--accent)] underline"
                      >
                        Verify facts in Profile
                      </Link>
                      .
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <Select
                        value={selectedFactKey}
                        onValueChange={setSelectedFactKey}
                      >
                        <SelectTrigger className="h-9 text-[12px]">
                          <SelectValue placeholder="Choose a verified fact..." />
                        </SelectTrigger>
                        <SelectContent>
                          {verifiedFacts.map((fact) => (
                            <SelectItem key={fact.key} value={fact.key}>
                              {fact.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={savingClaim}
                        onClick={handleAttachSelectedFact}
                      >
                        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Attach fact
                      </Button>
                    </div>
                  )}
                </div>

                {/* Explicit Manual Verification */}
                <div className="space-y-2 border-t border-[var(--border)] pt-4">
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    Confirm that you reviewed this claim and its wording is
                    accurate and truthful to your career history.
                  </p>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={savingClaim}
                    disabled={
                      evidenceTarget.verificationStatus === "verified" &&
                      evidenceTarget.userEditedState === "user_verified"
                    }
                    onClick={handleVerifyManualEdit}
                  >
                    {evidenceTarget.verificationStatus === "verified" &&
                    evidenceTarget.userEditedState === "user_verified" ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Manual edit verified
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        Verify manual edit
                      </>
                    )}
                  </Button>
                </div>
              </>
            ) : null}
          </DrawerBody>
        </DrawerContent>
      </Drawer>
    </div>
  );
}

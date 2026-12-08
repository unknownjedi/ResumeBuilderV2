"use client";

import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Search,
  Upload,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/components/ui/cn";
import { useToast } from "@/components/ui/toast";
import {
  getCareerProfile,
  getPersonaDetail,
  listBulletVariants,
  listPersonas,
  putPersonaItems,
} from "./api";
import {
  AchievementsSection,
  ContactSectionEditor,
  CredentialsSection,
  DocumentsSection,
  ExperiencesSection,
  ProjectsSection,
  SkillsSection,
  type PersonaCurationContext,
} from "./entity-editors";
import { ImportReviewPanel } from "./import-review-panel";
import {
  BulletStrengthBanner,
  BulletVariantModal,
  RolePersonaBar,
  type VariantDraftTarget,
} from "./persona-variants-panel";
import {
  createEmptyProfileHeader,
  matchesVerificationFilter,
  type BulletAuditFinding,
  type BulletStrengthAuditResult,
  type BulletVariantRecord,
  type CareerPersonaRecord,
  type CareerProfilePayload,
  type EvidenceLinkRecord,
  type PersonaDetailRecord,
  type PersonaItemType,
  type ProfileTabKey,
  type SourceDocumentRecord,
  type VerificationFilter,
} from "./types";

const FILTER_OPTIONS: Array<{ value: VerificationFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "needs_review", label: "Needs review" },
  { value: "verified", label: "Verified" },
  { value: "archived_rejected", label: "Archived/Rejected" },
];

const EMPTY_PAYLOAD: CareerProfilePayload = {
  profile: createEmptyProfileHeader(),
  experiences: [],
  projects: [],
  achievements: [],
  skills: [],
  education: [],
  certifications: [],
  languages: [],
  sourceDocuments: [],
  evidenceLinks: [],
  needsReviewCount: 0,
};

/**
 * Quiet-workbench Career Profile page combining structured fact authoring,
 * verification filtering, and side-by-side resume import review.
 */
export function CareerProfileWorkbench() {
  const { toast } = useToast();
  const [data, setData] = React.useState<CareerProfilePayload>(EMPTY_PAYLOAD);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const [personas, setPersonas] = React.useState<CareerPersonaRecord[]>([]);
  const [activePersonaId, setActivePersonaId] = React.useState<string>("");
  const [activePersonaDetail, setActivePersonaDetail] =
    React.useState<PersonaDetailRecord | null>(null);
  const [variants, setVariants] = React.useState<BulletVariantRecord[]>([]);
  const [bulletAudit, setBulletAudit] =
    React.useState<BulletStrengthAuditResult | null>(null);
  const [variantModalTarget, setVariantModalTarget] =
    React.useState<VariantDraftTarget | null>(null);

  const [activeTab, setActiveTab] = React.useState<ProfileTabKey>("contact");
  const [filter, setFilter] = React.useState<VerificationFilter>("all");
  const [searchQuery, setSearchQuery] = React.useState("");

  const personaDetailRef = React.useRef<PersonaDetailRecord | null>(null);
  const personaDetailRequestRef = React.useRef(0);
  const activePersonaIdRef = React.useRef(activePersonaId);
  const personaWriteQueueRef = React.useRef<
    Map<string, Promise<void>>
  >(new Map());
  const personaWriteSeqRef = React.useRef<Map<string, number>>(new Map());
  const personaDesiredItemsRef = React.useRef<
    Map<string, Array<Parameters<typeof putPersonaItems>[1][number]>>
  >(new Map());

  React.useEffect(() => {
    activePersonaIdRef.current = activePersonaId;
  }, [activePersonaId]);

  const applyPersonaDetail = React.useCallback(
    (detail: PersonaDetailRecord | null) => {
      personaDetailRef.current = detail;
      setActivePersonaDetail(detail);
      if (detail) {
        personaDesiredItemsRef.current.delete(detail.id);
      }
    },
    []
  );

  const [importOpen, setImportOpen] = React.useState(false);
  const [inspectDocId, setInspectDocId] = React.useState<string>("");
  const [inspectExcerpt, setInspectExcerpt] = React.useState<string>("");
  const importSectionRef = React.useRef<HTMLDivElement | null>(null);

  const refreshVariantsAndAudit = React.useCallback(async () => {
    try {
      const res = await listBulletVariants();
      setVariants(res.items);
      setBulletAudit(res.audit);
    } catch {
      // Non-blocking if bullet variants endpoint is temporarily unavailable.
    }
  }, []);

  const refreshPersonas = React.useCallback(
    async (preferId?: string) => {
      try {
        const list = await listPersonas();
        setPersonas(list);
        const currentActiveId = activePersonaIdRef.current;
        const targetId =
          (preferId && list.some((p) => p.id === preferId) ? preferId : null) ??
          (currentActiveId && list.some((p) => p.id === currentActiveId)
            ? currentActiveId
            : null) ??
          list.find((p) => p.isDefault)?.id ??
          list[0]?.id ??
          "";
        const requestId = personaDetailRequestRef.current + 1;
        personaDetailRequestRef.current = requestId;
        activePersonaIdRef.current = targetId;
        setActivePersonaId(targetId);
        if (targetId) {
          const detail = await getPersonaDetail(targetId);
          if (personaDetailRequestRef.current !== requestId) return;
          if (activePersonaIdRef.current !== targetId) return;
          applyPersonaDetail(detail);
        } else {
          applyPersonaDetail(null);
        }
      } catch {
        // Non-blocking if personas endpoint is temporarily unavailable.
      }
    },
    [applyPersonaDetail]
  );

  const refreshProfile = React.useCallback(async () => {
    try {
      const next = await getCareerProfile();
      setData(next);
      setLoadError(null);
      await Promise.all([refreshVariantsAndAudit(), refreshPersonas()]);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Career profile API is not reachable yet."
      );
    } finally {
      setLoading(false);
    }
  }, [refreshPersonas, refreshVariantsAndAudit]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.all([getCareerProfile(), listPersonas(), listBulletVariants()])
      .then(async ([nextProfile, personaList, variantRes]) => {
        if (cancelled) return;
        setData(nextProfile);
        setLoadError(null);
        setPersonas(personaList);
        setVariants(variantRes.items);
        setBulletAudit(variantRes.audit);
        const initialId =
          personaList.find((p) => p.isDefault)?.id ?? personaList[0]?.id ?? "";
        const requestId = personaDetailRequestRef.current + 1;
        personaDetailRequestRef.current = requestId;
        activePersonaIdRef.current = initialId;
        setActivePersonaId(initialId);
        if (initialId) {
          const detail = await getPersonaDetail(initialId);
          if (!cancelled && personaDetailRequestRef.current === requestId) {
            applyPersonaDetail(detail);
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : "Career profile API is not reachable yet."
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [applyPersonaDetail]);

  const handleSelectPersona = React.useCallback(
    async (personaId: string) => {
      const requestId = personaDetailRequestRef.current + 1;
      personaDetailRequestRef.current = requestId;
      activePersonaIdRef.current = personaId;
      setActivePersonaId(personaId);
      // Do not keep showing the previous persona's items while the new
      // detail request is in flight.
      applyPersonaDetail(null);
      try {
        const detail = await getPersonaDetail(personaId);
        if (personaDetailRequestRef.current !== requestId) return;
        if (activePersonaIdRef.current !== personaId) return;
        applyPersonaDetail(detail);
      } catch (err) {
        if (personaDetailRequestRef.current !== requestId) return;
        toast({
          title: "Failed to load persona details",
          description: err instanceof Error ? err.message : "Unknown error.",
          tone: "danger",
        });
      }
    },
    [applyPersonaDetail, toast]
  );

  const handleUpdatePersonaItem = React.useCallback(
    async (
      itemType: PersonaItemType,
      itemId: string,
      patch: { included?: boolean; preferredVariantId?: string | null }
    ) => {
      const personaId = activePersonaId;
      const detail = personaDetailRef.current;
      if (!personaId || !detail) return;

      const currentItems =
        personaDesiredItemsRef.current.get(personaId) ??
        detail.items.map((item) => ({
          itemType: item.itemType,
          itemId: item.itemId,
          included: item.included,
          preferredVariantId: item.preferredVariantId,
          sortOrder: item.sortOrder,
          priorityBoost: item.priorityBoost,
        }));

      const nextItems = currentItems.map((item) => ({ ...item }));
      const idx = nextItems.findIndex(
        (i) => i.itemType === itemType && i.itemId === itemId
      );
      if (idx >= 0) {
        nextItems[idx] = {
          ...nextItems[idx],
          ...(patch.included !== undefined ? { included: patch.included } : {}),
          ...(patch.preferredVariantId !== undefined
            ? { preferredVariantId: patch.preferredVariantId }
            : {}),
        };
      } else {
        nextItems.push({
          itemType,
          itemId,
          included: patch.included ?? true,
          preferredVariantId: patch.preferredVariantId ?? null,
          sortOrder: nextItems.length,
          priorityBoost: 0,
        });
      }

      personaDesiredItemsRef.current.set(personaId, nextItems);

      // Reflect the toggle immediately so rapid toggles build on each other.
      let matchedResolved = false;
      const nextResolved = detail.resolvedItems.map((item) => {
        if (item.itemType !== itemType || item.itemId !== itemId) return item;
        matchedResolved = true;
        return {
          ...item,
          included: patch.included ?? item.included,
          preferredVariantId:
            patch.preferredVariantId !== undefined
              ? patch.preferredVariantId
              : item.preferredVariantId,
          preferredVariantText:
            patch.preferredVariantId !== undefined
              ? null
              : item.preferredVariantText,
          inherited: false,
        };
      });
      if (!matchedResolved) {
        nextResolved.push({
          itemType,
          itemId,
          included: patch.included ?? true,
          preferredVariantId: patch.preferredVariantId ?? null,
          preferredVariantText: null,
          sortOrder: nextItems.length,
          priorityBoost: 0,
          inherited: false,
        });
      }
      const nextDetail: PersonaDetailRecord = {
        ...detail,
        resolvedItems: nextResolved,
      };
      personaDetailRef.current = nextDetail;
      setActivePersonaDetail(nextDetail);

      const sequence = (personaWriteSeqRef.current.get(personaId) ?? 0) + 1;
      personaWriteSeqRef.current.set(personaId, sequence);
      const previous =
        personaWriteQueueRef.current.get(personaId) ?? Promise.resolve();
      const run = async () => {
        const desired = personaDesiredItemsRef.current.get(personaId);
        if (!desired) return;
        try {
          const updated = await putPersonaItems(personaId, desired);
          if (personaWriteSeqRef.current.get(personaId) !== sequence) return;
          if (activePersonaIdRef.current !== personaId) return;
          applyPersonaDetail(updated);
        } catch (err) {
          if (personaWriteSeqRef.current.get(personaId) !== sequence) return;
          toast({
            title: "Failed to update persona curation",
            description: err instanceof Error ? err.message : "Unknown error.",
            tone: "danger",
          });
          // Discard the optimistic state in favour of the server's view.
          try {
            const fresh = await getPersonaDetail(personaId);
            if (
              personaWriteSeqRef.current.get(personaId) === sequence &&
              activePersonaIdRef.current === personaId
            ) {
              applyPersonaDetail(fresh);
            }
          } catch {
            // Keep the optimistic state if the resync also fails.
          }
        }
      };
      const queued = previous.then(run, run);
      personaWriteQueueRef.current.set(
        personaId,
        queued.then(
          () => undefined,
          () => undefined
        )
      );
    },
    [activePersonaId, applyPersonaDetail, toast]
  );

  const variantsByParent = React.useMemo(() => {
    const map = new Map<string, BulletVariantRecord[]>();
    for (const v of variants) {
      const key = `${v.parentType}:${v.parentId}`;
      const list = map.get(key) ?? [];
      list.push(v);
      map.set(key, list);
    }
    return map;
  }, [variants]);

  const activePersona = React.useMemo(
    () => personas.find((p) => p.id === activePersonaId) ?? null,
    [activePersonaId, personas]
  );

  const personaContext = React.useMemo<PersonaCurationContext>(
    () => ({
      activePersona,
      activePersonaDetail,
      variantsByParent,
      onUpdatePersonaItem: handleUpdatePersonaItem,
      onVariantsChanged: async () => {
        await refreshVariantsAndAudit();
        if (activePersonaId) {
          const requestId = personaDetailRequestRef.current + 1;
          personaDetailRequestRef.current = requestId;
          const detail = await getPersonaDetail(activePersonaId);
          if (
            personaDetailRequestRef.current === requestId &&
            activePersonaIdRef.current === activePersonaId
          ) {
            applyPersonaDetail(detail);
          }
        }
      },
    }),
    [
      activePersona,
      activePersonaDetail,
      activePersonaId,
      applyPersonaDetail,
      handleUpdatePersonaItem,
      refreshVariantsAndAudit,
      variantsByParent,
    ]
  );

  const handleQuickAddVariantFromAudit = React.useCallback(
    (finding: BulletAuditFinding) => {
      const labelPrefix = activePersona?.name ?? finding.suggestedFocus;
      setVariantModalTarget({
        parentType: finding.parentType,
        parentId: finding.parentId,
        parentLabel: finding.parentLabel,
        initialText: finding.bulletText,
        suggestedLabel: `${labelPrefix} — ${finding.suggestedFocus}`.slice(0, 120),
        focusTags: activePersona?.targetRoleFocus
          ? activePersona.targetRoleFocus
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 3)
          : [],
      });
    },
    [activePersona]
  );

  const documentsById = React.useMemo(
    () => new Map<string, SourceDocumentRecord>(data.sourceDocuments.map((d) => [d.id, d])),
    [data.sourceDocuments]
  );

  const evidenceByTarget = React.useMemo(() => {
    const map = new Map<string, EvidenceLinkRecord[]>();
    for (const link of data.evidenceLinks) {
      const key = `${link.targetType}:${link.targetId}`;
      const existing = map.get(key);
      if (existing) existing.push(link);
      else map.set(key, [link]);
    }
    return map;
  }, [data.evidenceLinks]);

  const verificationSummary = React.useMemo(() => {
    const allFacts = [
      ...data.experiences,
      ...data.projects,
      ...data.achievements,
      ...data.skills,
      ...data.education,
      ...data.certifications,
      ...data.languages,
    ];
    let verifiedCount = allFacts.filter(
      (item) => item.verificationStatus === "verified"
    ).length;
    let needsReviewCount = allFacts.filter(
      (item) => item.verificationStatus === "needs_review"
    ).length;

    if (
      data.profile.fullName ||
      data.profile.headline ||
      data.profile.email ||
      data.profile.summary
    ) {
      if (data.profile.verificationStatus === "verified") verifiedCount += 1;
      if (data.profile.verificationStatus === "needs_review")
        needsReviewCount += 1;
    }

    return {
      verifiedCount,
      needsReviewCount: Math.max(needsReviewCount, data.needsReviewCount),
    };
  }, [data]);

  const tabCounts = React.useMemo(() => {
    const countMatching = (items: Array<{ verificationStatus: "needs_review" | "verified" | "rejected" | "archived" }>) =>
      items.filter((i) => matchesVerificationFilter(i.verificationStatus, filter))
        .length;

    const countPending = (items: Array<{ verificationStatus: "needs_review" | "verified" | "rejected" | "archived" }>) =>
      items.filter((i) => i.verificationStatus === "needs_review").length;

    return {
      experiences: {
        visible: countMatching(data.experiences),
        pending: countPending(data.experiences),
      },
      projects: {
        visible: countMatching(data.projects),
        pending: countPending(data.projects),
      },
      achievements: {
        visible: countMatching(data.achievements),
        pending: countPending(data.achievements),
      },
      skills: {
        visible: countMatching(data.skills),
        pending: countPending(data.skills),
      },
      credentials: {
        visible:
          countMatching(data.education) +
          countMatching(data.certifications) +
          countMatching(data.languages),
        pending:
          countPending(data.education) +
          countPending(data.certifications) +
          countPending(data.languages),
      },
      documents: {
        visible: data.sourceDocuments.length,
        pending: 0,
      },
    };
  }, [data, filter]);

  const handleOpenImport = React.useCallback(() => {
    setImportOpen(true);
    setTimeout(() => {
      importSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 40);
  }, []);

  const handleInspectInSource = React.useCallback(
    (sourceDocumentId: string, excerpt?: string | null) => {
      setInspectDocId(sourceDocumentId);
      setInspectExcerpt(excerpt ?? "");
      setImportOpen(true);
      setTimeout(() => {
        importSectionRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      }, 40);
    },
    []
  );

  return (
    <div className="space-y-6">
      {/* Top editorial header */}
      <div className="flex flex-col justify-between gap-4 border-b border-[var(--border)] pb-4 lg:flex-row lg:items-end">
        <div>
          <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
            Career profile
          </h2>
          <p className="mt-1 max-w-2xl text-[14px] text-[var(--text-secondary)]">
            Single source of candidate facts. Every imported or extracted item begins as{" "}
            <span className="font-medium text-[var(--text-primary)]">Needs review</span>{" "}
            until you explicitly mark it{" "}
            <span className="font-medium text-[var(--text-primary)]">Verified</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setFilter((prev) => (prev === "verified" ? "all" : "verified"))
            }
            className="inline-flex items-center rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            title="Filter to Verified facts"
          >
            <Badge
              tone="accent"
              className={cn(
                "cursor-pointer px-2.5 py-1 transition-opacity",
                filter === "verified" && "ring-1 ring-[var(--accent)]"
              )}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="font-data">{verificationSummary.verifiedCount}</span>
              <span>verified</span>
            </Badge>
          </button>

          <button
            type="button"
            onClick={() =>
              setFilter((prev) =>
                prev === "needs_review" ? "all" : "needs_review"
              )
            }
            className="inline-flex items-center rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            title="Filter to Needs review facts"
          >
            <Badge
              tone="warning"
              className={cn(
                "cursor-pointer px-2.5 py-1 transition-opacity",
                filter === "needs_review" && "ring-1 ring-[var(--warning)]"
              )}
            >
              <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="font-data">
                {verificationSummary.needsReviewCount}
              </span>
              <span>needs review</span>
            </Badge>
          </button>

          <Button
            variant={importOpen ? "secondary" : "primary"}
            size="md"
            onClick={() => {
              if (importOpen) {
                setImportOpen(false);
              } else {
                handleOpenImport();
              }
            }}
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>{importOpen ? "Hide import review" : "Import resume"}</span>
          </Button>
        </div>
      </div>

      {/* API unavailable / error notice */}
      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-[#E4B8B4] bg-[#F8EAE8] px-4 py-3 text-[13px] text-[var(--danger)]"
        >
          <span>{loadError}</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setLoading(true);
              void refreshProfile();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retry</span>
          </Button>
        </div>
      ) : null}

      {/* Side-by-side Import & Verification workspace */}
      {importOpen ? (
        <div ref={importSectionRef}>
          <ImportReviewPanel
            data={data}
            selectedDocId={inspectDocId}
            onSelectDocId={setInspectDocId}
            excerptHighlight={inspectExcerpt}
            onChangeExcerptHighlight={setInspectExcerpt}
            onRefresh={refreshProfile}
            onClose={() => setImportOpen(false)}
          />
        </div>
      ) : null}

      {/* Role Persona selector/creator & Bullet Strength suggestions */}
      {!loading ? (
        <div className="space-y-3">
          <RolePersonaBar
            personas={personas}
            activePersonaId={activePersonaId}
            activePersonaDetail={activePersonaDetail}
            profileData={data}
            variantsByParent={variantsByParent}
            onSelectPersona={(id) => void handleSelectPersona(id)}
            onRefreshPersonas={refreshPersonas}
            onUpdatePersonaItem={handleUpdatePersonaItem}
          />
          <BulletStrengthBanner
            audit={bulletAudit}
            activePersonaName={activePersona?.name ?? "Default Profile"}
            onQuickAddVariant={handleQuickAddVariantFromAudit}
          />
        </div>
      ) : null}

      <BulletVariantModal
        target={variantModalTarget}
        onClose={() => setVariantModalTarget(null)}
        onCreated={personaContext.onVariantsChanged}
      />

      {/* Filter & search bar */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div
          role="group"
          aria-label="Filter facts by verification state"
          className="inline-flex flex-wrap items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(opt.value)}
                className={cn(
                  "rounded-[4px] px-2.5 py-1 text-[12px] font-medium transition-colors",
                  active
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-[var(--text-tertiary)]"
            aria-hidden="true"
          />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter profile facts..."
            aria-label="Filter profile facts"
            className="pl-8 pr-8"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear filter"
              className="absolute top-2 right-2 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Loading skeleton vs tabbed sections */}
      {loading ? (
        <div className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-5">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <Tabs
          value={activeTab}
          onValueChange={(val) => setActiveTab(val as ProfileTabKey)}
          indicatorId="career-profile-tabs"
        >
          <TabsList className="w-full justify-start overflow-x-auto">
            <TabsTrigger value="contact">Contact &amp; Summary</TabsTrigger>
            <TabsTrigger value="experiences" className="gap-1.5">
              <span>Work Experience</span>
              <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                {tabCounts.experiences.visible}
              </span>
              {tabCounts.experiences.pending > 0 ? (
                <span
                  aria-label={`${tabCounts.experiences.pending} needs review`}
                  className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]"
                />
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="projects" className="gap-1.5">
              <span>Projects</span>
              <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                {tabCounts.projects.visible}
              </span>
              {tabCounts.projects.pending > 0 ? (
                <span
                  aria-label={`${tabCounts.projects.pending} needs review`}
                  className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]"
                />
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="achievements" className="gap-1.5">
              <span>Achievements</span>
              <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                {tabCounts.achievements.visible}
              </span>
              {tabCounts.achievements.pending > 0 ? (
                <span
                  aria-label={`${tabCounts.achievements.pending} needs review`}
                  className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]"
                />
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="skills" className="gap-1.5">
              <span>Skills</span>
              <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                {tabCounts.skills.visible}
              </span>
              {tabCounts.skills.pending > 0 ? (
                <span
                  aria-label={`${tabCounts.skills.pending} needs review`}
                  className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]"
                />
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="credentials" className="gap-1.5">
              <span>Education &amp; Credentials</span>
              <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                {tabCounts.credentials.visible}
              </span>
              {tabCounts.credentials.pending > 0 ? (
                <span
                  aria-label={`${tabCounts.credentials.pending} needs review`}
                  className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]"
                />
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="documents" className="gap-1.5">
              <span>Documents &amp; Evidence</span>
              <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                {tabCounts.documents.visible}
              </span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="contact">
            <ContactSectionEditor
              key={data.profile.updatedAt}
              data={data}
              documentsById={documentsById}
              evidenceByTarget={evidenceByTarget}
              onRefresh={refreshProfile}
              onInspectInSource={handleInspectInSource}
            />
          </TabsContent>

          <TabsContent value="experiences">
            <ExperiencesSection
              data={data}
              filter={filter}
              searchQuery={searchQuery}
              documentsById={documentsById}
              evidenceByTarget={evidenceByTarget}
              onRefresh={refreshProfile}
              onInspectInSource={handleInspectInSource}
              personaContext={personaContext}
            />
          </TabsContent>

          <TabsContent value="projects">
            <ProjectsSection
              data={data}
              filter={filter}
              searchQuery={searchQuery}
              documentsById={documentsById}
              evidenceByTarget={evidenceByTarget}
              onRefresh={refreshProfile}
              onInspectInSource={handleInspectInSource}
              personaContext={personaContext}
            />
          </TabsContent>

          <TabsContent value="achievements">
            <AchievementsSection
              data={data}
              filter={filter}
              searchQuery={searchQuery}
              documentsById={documentsById}
              evidenceByTarget={evidenceByTarget}
              onRefresh={refreshProfile}
              onInspectInSource={handleInspectInSource}
              personaContext={personaContext}
            />
          </TabsContent>

          <TabsContent value="skills">
            <SkillsSection
              data={data}
              filter={filter}
              searchQuery={searchQuery}
              documentsById={documentsById}
              evidenceByTarget={evidenceByTarget}
              onRefresh={refreshProfile}
              onInspectInSource={handleInspectInSource}
            />
          </TabsContent>

          <TabsContent value="credentials">
            <CredentialsSection
              data={data}
              filter={filter}
              searchQuery={searchQuery}
              documentsById={documentsById}
              evidenceByTarget={evidenceByTarget}
              onRefresh={refreshProfile}
              onInspectInSource={handleInspectInSource}
            />
          </TabsContent>

          <TabsContent value="documents">
            <DocumentsSection
              data={data}
              documentsById={documentsById}
              onRefresh={refreshProfile}
              onInspectInSource={handleInspectInSource}
              onOpenImport={handleOpenImport}
            />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

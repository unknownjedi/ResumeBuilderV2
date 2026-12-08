"use client";

import * as React from "react";
import Link from "next/link";
import { Plus, Search, ShieldCheck, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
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
import { Skeleton } from "@/components/ui/skeleton";
import type { CareerProfilePayload, EvidenceTargetType } from "@/features/career-profile/types";
import type { BulletVariantItem, ResumeEvidenceRef } from "./types";

export interface MasterBulletChoice {
  id: string;
  kind: "variant" | "achievement" | "experience" | "project";
  title: string;
  subtitle: string | null;
  text: string;
  focusTags: string[];
  evidenceRef: ResumeEvidenceRef;
}

export interface MasterBulletPickerDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetEntryLabel: string | null;
  targetEntryId: string | null;
  excludedItemKeys?: string[];
  profile: CareerProfilePayload | null;
  bulletVariants: BulletVariantItem[];
  loading: boolean;
  error?: string | null;
  onInsertBullet: (text: string, evidenceRefs: ResumeEvidenceRef[]) => void;
}

interface PickerTarget {
  itemType: "experience" | "project" | "achievement";
  itemId: string;
}

function resolvePickerTarget(entryId: string | null | undefined): PickerTarget | null {
  if (!entryId) return null;
  if (entryId.startsWith("entry-exp-")) {
    return { itemType: "experience", itemId: entryId.slice("entry-exp-".length) };
  }
  if (entryId.startsWith("entry-proj-")) {
    return { itemType: "project", itemId: entryId.slice("entry-proj-".length) };
  }
  if (entryId === "entry-achievements-1") {
    return { itemType: "achievement", itemId: "" };
  }
  return null;
}

function isExcluded(
  excludedItemKeys: readonly string[],
  itemType: string,
  itemId: string
): boolean {
  return excludedItemKeys.includes(`${itemType}:${itemId}`);
}

function buildMasterChoices(
  profile: CareerProfilePayload | null,
  bulletVariants: BulletVariantItem[],
  target: PickerTarget | null,
  excludedItemKeys: readonly string[]
): MasterBulletChoice[] {
  if (!profile) return [];

  const linkByTarget = new Map<string, string>();
  for (const link of profile.evidenceLinks) {
    if (link.verificationStatus !== "rejected") {
      const k = `${link.targetType}:${link.targetId}`;
      if (!linkByTarget.has(k)) linkByTarget.set(k, link.id);
    }
  }

  const verifiedExpById = new Map(
    profile.experiences
      .filter((e) => e.verificationStatus === "verified")
      .map((e) => [e.id, e])
  );
  const verifiedProjById = new Map(
    profile.projects
      .filter((p) => p.verificationStatus === "verified")
      .map((p) => [p.id, p])
  );
  const verifiedAchById = new Map(
    profile.achievements
      .filter((a) => a.verificationStatus === "verified")
      .map((a) => [a.id, a])
  );
  const skillNameById = new Map(
    profile.skills.map((s) => [s.id, s.canonicalName])
  );
  const resolveSkillNames = (skillIds: string[]): string[] =>
    skillIds
      .slice(0, 4)
      .map((id) => skillNameById.get(id))
      .filter((name): name is string => Boolean(name));

  const choices: MasterBulletChoice[] = [];

  for (const variant of bulletVariants) {
    if (variant.verificationStatus !== "verified") continue;
    if (
      target &&
      (variant.parentType !== target.itemType ||
        (target.itemId !== "" && variant.parentId !== target.itemId))
    ) {
      continue;
    }
    if (isExcluded(excludedItemKeys, variant.parentType, variant.parentId)) {
      continue;
    }
    let parentLabel = variant.variantLabel;
    if (variant.parentType === "experience") {
      const exp = verifiedExpById.get(variant.parentId);
      if (!exp) continue;
      parentLabel = `${exp.title} · ${exp.employer}`;
    } else if (variant.parentType === "project") {
      const proj = verifiedProjById.get(variant.parentId);
      if (!proj) continue;
      parentLabel = proj.name;
    } else if (variant.parentType === "achievement") {
      const ach = verifiedAchById.get(variant.parentId);
      if (!ach) continue;
      parentLabel = "Achievement";
    }

    const factType: EvidenceTargetType = variant.parentType;
    choices.push({
      id: `variant:${variant.id}`,
      kind: "variant",
      title: `${variant.variantLabel} (${parentLabel})`,
      subtitle: "Verified bullet variant",
      text: variant.text,
      focusTags: variant.focusTags,
      evidenceRef: {
        factType,
        factId: variant.parentId,
        excerpt: variant.text.slice(0, 180),
        label: parentLabel,
        evidenceLinkId: linkByTarget.get(`${factType}:${variant.parentId}`) ?? null,
      },
    });
  }

  for (const ach of verifiedAchById.values()) {
    if (isExcluded(excludedItemKeys, "achievement", ach.id)) continue;
    if (target) {
      if (target.itemType === "experience") {
        if (ach.experienceId !== target.itemId) continue;
      } else if (target.itemType === "project") {
        if (ach.projectId !== target.itemId) continue;
      } else if (target.itemType === "achievement") {
        if (ach.experienceId || ach.projectId) continue;
      }
    }
    const parentExp = ach.experienceId ? verifiedExpById.get(ach.experienceId) : null;
    const parentProj = ach.projectId ? verifiedProjById.get(ach.projectId) : null;
    const subtitle = parentExp
      ? `${parentExp.title} · ${parentExp.employer}`
      : parentProj
        ? `Project · ${parentProj.name}`
        : "Master achievement";

    choices.push({
      id: `achievement:${ach.id}`,
      kind: "achievement",
      title: "Verified Achievement",
      subtitle,
      text: ach.text,
      focusTags: ach.metricContext ? [ach.metricContext] : [],
      evidenceRef: {
        factType: "achievement",
        factId: ach.id,
        excerpt: ach.text.slice(0, 180),
        label: subtitle,
        evidenceLinkId: linkByTarget.get(`achievement:${ach.id}`) ?? null,
      },
    });
  }

  for (const exp of verifiedExpById.values()) {
    if (target && (target.itemType !== "experience" || target.itemId !== exp.id)) {
      continue;
    }
    if (isExcluded(excludedItemKeys, "experience", exp.id)) continue;
    if (!exp.description?.trim()) continue;
    choices.push({
      id: `experience:${exp.id}`,
      kind: "experience",
      title: `${exp.title} · ${exp.employer}`,
      subtitle: "Experience description",
      text: exp.description.trim(),
      focusTags: resolveSkillNames(exp.skillIds),
      evidenceRef: {
        factType: "experience",
        factId: exp.id,
        excerpt: exp.description.trim().slice(0, 180),
        label: `${exp.title} at ${exp.employer}`,
        evidenceLinkId: linkByTarget.get(`experience:${exp.id}`) ?? null,
      },
    });
  }

  for (const proj of verifiedProjById.values()) {
    if (target && (target.itemType !== "project" || target.itemId !== proj.id)) {
      continue;
    }
    if (isExcluded(excludedItemKeys, "project", proj.id)) continue;
    const text = (proj.outcomes || proj.description || proj.roleContribution || "").trim();
    if (!text) continue;
    choices.push({
      id: `project:${proj.id}`,
      kind: "project",
      title: `Project · ${proj.name}`,
      subtitle: proj.outcomes ? "Project outcomes" : "Project summary",
      text,
      focusTags: resolveSkillNames(proj.skillIds),
      evidenceRef: {
        factType: "project",
        factId: proj.id,
        excerpt: text.slice(0, 180),
        label: proj.name,
        evidenceLinkId: linkByTarget.get(`project:${proj.id}`) ?? null,
      },
    });
  }

  return choices;
}

export function MasterBulletPickerDrawer({
  open,
  onOpenChange,
  targetEntryLabel,
  targetEntryId,
  excludedItemKeys = [],
  profile,
  bulletVariants,
  loading,
  error,
  onInsertBullet,
}: MasterBulletPickerDrawerProps) {
  const [query, setQuery] = React.useState("");
  const [kindFilter, setKindFilter] = React.useState<
    "all" | "variant" | "achievement" | "experience" | "project"
  >("all");

  const target = React.useMemo(
    () => resolvePickerTarget(targetEntryId),
    [targetEntryId]
  );

  const allChoices = React.useMemo(
    () => buildMasterChoices(profile, bulletVariants, target, excludedItemKeys),
    [profile, bulletVariants, target, excludedItemKeys]
  );

  const filteredChoices = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return allChoices.filter((choice) => {
      if (kindFilter !== "all" && choice.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        choice.text.toLowerCase().includes(q) ||
        choice.title.toLowerCase().includes(q) ||
        (choice.subtitle?.toLowerCase().includes(q) ?? false) ||
        choice.focusTags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [allChoices, kindFilter, query]);

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>Add bullet from Master Resume</DrawerTitle>
          <DrawerDescription>
            {targetEntryLabel
              ? `Insert a verified career fact or bullet variant into ${targetEntryLabel}.`
              : "Choose a verified Master Resume bullet or variant to insert."}
          </DrawerDescription>
        </DrawerHeader>

        <DrawerBody className="space-y-4">
          <div className="space-y-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[#55584F]"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search verified bullets, metrics, or focus tags..."
                className="h-8 pl-8 text-[12px]"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["all", "All"],
                  ["variant", "Bullet Variants"],
                  ["achievement", "Achievements"],
                  ["experience", "Experiences"],
                  ["project", "Projects"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setKindFilter(value)}
                  className={cn(
                    "rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors",
                    kindFilter === value
                      ? "border-[#416653] bg-[#416653] text-white"
                      : "border-[#DAD9D2] bg-[#FBFAF7] text-[#55584F] hover:text-[#22231F]"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="space-y-2.5">
              <Skeleton className="h-24 w-full rounded-[6px]" />
              <Skeleton className="h-24 w-full rounded-[6px]" />
              <Skeleton className="h-24 w-full rounded-[6px]" />
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] p-5 text-center text-[12px] text-[#8A2E2A]"
            >
              <p className="font-medium">Could not load Master Resume bullets</p>
              <p className="mt-1 break-words">{error}</p>
              <p className="mt-1">
                Bullets are hidden until the verification and persona exclusion
                data loads successfully.
              </p>
            </div>
          ) : filteredChoices.length === 0 ? (
            <div className="rounded-[6px] border border-dashed border-[#DAD9D2] bg-[#FBFAF7] p-5 text-center text-[12px] text-[#55584F]">
              <p className="font-medium text-[#22231F]">
                No matching verified bullets found
              </p>
              <p className="mt-1">
                Verify experiences, projects, achievements, or bullet variants in{" "}
                <Link href="/profile" className="font-medium text-[#416653] underline">
                  Master Career Profile
                </Link>{" "}
                to insert them here.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredChoices.map((choice) => (
                <div
                  key={choice.id}
                  className="space-y-2 rounded-[6px] border border-[#DAD9D2] bg-[#FBFAF7] p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="accent" className="text-[10px]">
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                          Verified
                        </Badge>
                        {choice.kind === "variant" ? (
                          <Badge tone="neutral" className="text-[10px]">
                            <Sparkles className="h-3 w-3" aria-hidden="true" />
                            Variant
                          </Badge>
                        ) : null}
                        <span className="truncate text-[12px] font-semibold text-[#22231F]">
                          {choice.title}
                        </span>
                      </div>
                      {choice.subtitle ? (
                        <div className="mt-0.5 text-[11px] text-[#55584F]">
                          {choice.subtitle}
                        </div>
                      ) : null}
                    </div>

                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2.5 text-[11px]"
                      onClick={() => {
                        onInsertBullet(choice.text, [choice.evidenceRef]);
                        onOpenChange(false);
                      }}
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>Insert bullet</span>
                    </Button>
                  </div>

                  <p className="text-[12px] leading-relaxed text-[#22231F]">
                    {choice.text}
                  </p>

                  {choice.focusTags.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {choice.focusTags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-[3px] border border-[#DAD9D2] bg-[#F5F4F0] px-1.5 py-0.5 font-mono text-[10px] text-[#55584F]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

"use client";

import * as React from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Layers,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import {
  createBulletVariant,
  createPersona,
  deleteBulletVariant,
  deletePersona,
  updateBulletVariant,
  updatePersona,
} from "./api";
import type {
  BulletAuditFinding,
  BulletStrengthAuditResult,
  BulletVariantParentType,
  BulletVariantRecord,
  CareerPersonaRecord,
  CareerProfilePayload,
  PersonaDetailRecord,
  PersonaItemType,
} from "./types";

const PRESET_PERSONAS: Array<{
  name: string;
  targetRoleFocus: string;
}> = [
  { name: "AI Engineer", targetRoleFocus: "LLM Systems, RAG, Applied ML" },
  { name: "Full-Stack", targetRoleFocus: "TypeScript, Next.js, Distributed APIs" },
  { name: "Frontend", targetRoleFocus: "React, Design Systems, Web Performance" },
];

export interface VariantDraftTarget {
  parentType: BulletVariantParentType;
  parentId: string;
  parentLabel: string;
  initialText: string;
  suggestedLabel: string;
  focusTags: string[];
}

interface RolePersonaBarProps {
  personas: CareerPersonaRecord[];
  activePersonaId: string;
  activePersonaDetail: PersonaDetailRecord | null;
  profileData: CareerProfilePayload;
  variantsByParent: Map<string, BulletVariantRecord[]>;
  onSelectPersona: (personaId: string) => void;
  onRefreshPersonas: (selectId?: string) => Promise<void>;
  onUpdatePersonaItem: (
    itemType: PersonaItemType,
    itemId: string,
    patch: { included?: boolean; preferredVariantId?: string | null }
  ) => Promise<void>;
}

/**
 * Role Persona switcher/creator tabs, custom headline/summary override editor,
 * and collapsible per-item persona curation drawer.
 */
export function RolePersonaBar({
  personas,
  activePersonaId,
  activePersonaDetail,
  profileData,
  variantsByParent,
  onSelectPersona,
  onRefreshPersonas,
  onUpdatePersonaItem,
}: RolePersonaBarProps) {
  const { toast } = useToast();
  const [creatingPreset, setCreatingPreset] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [newRoleFocus, setNewRoleFocus] = React.useState("");
  const [newHeadline, setNewHeadline] = React.useState("");
  const [newSummary, setNewSummary] = React.useState("");
  const [savingCreate, setSavingCreate] = React.useState(false);

  const [editingMeta, setEditingMeta] = React.useState(false);
  const [editName, setEditName] = React.useState("");
  const [editRoleFocus, setEditRoleFocus] = React.useState("");
  const [editHeadline, setEditHeadline] = React.useState("");
  const [editSummary, setEditSummary] = React.useState("");
  const [savingMeta, setSavingMeta] = React.useState(false);
  const [deletingPersona, setDeletingPersona] = React.useState(false);

  const [curationOpen, setCurationOpen] = React.useState(false);

  const existingNamesLower = React.useMemo(
    () => new Set(personas.map((p) => p.name.trim().toLowerCase())),
    [personas]
  );

  const missingPresets = PRESET_PERSONAS.filter(
    (preset) => !existingNamesLower.has(preset.name.toLowerCase())
  );

  const activePersona =
    personas.find((p) => p.id === activePersonaId) ?? personas[0] ?? null;

  const canDeleteActive = React.useMemo(() => {
    if (!activePersona || personas.length <= 1) return false;
    if (!activePersona.isDefault) return true;
    return personas.some((p) => p.id !== activePersona.id && p.isDefault);
  }, [activePersona, personas]);

  const openEditMeta = () => {
    if (!activePersona) return;
    if (editingMeta) {
      setEditingMeta(false);
      return;
    }
    setEditName(activePersona.name);
    setEditRoleFocus(activePersona.targetRoleFocus ?? "");
    setEditHeadline(activePersona.customHeadline ?? "");
    setEditSummary(activePersona.customSummary ?? "");
    setEditingMeta(true);
  };

  const handleQuickCreatePreset = async (preset: {
    name: string;
    targetRoleFocus: string;
  }) => {
    setCreatingPreset(preset.name);
    try {
      const created = await createPersona({
        name: preset.name,
        targetRoleFocus: preset.targetRoleFocus,
      });
      await onRefreshPersonas(created.id);
      toast({
        title: `Created "${created.name}" persona`,
        description: "Inherits Master Profile facts until customized.",
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Failed to create persona",
        description: err instanceof Error ? err.message : "Unknown error.",
        tone: "danger",
      });
    } finally {
      setCreatingPreset(null);
    }
  };

  const handleCreateCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setSavingCreate(true);
    try {
      const created = await createPersona({
        name: newName.trim(),
        targetRoleFocus: newRoleFocus.trim() || null,
        customHeadline: newHeadline.trim() || null,
        customSummary: newSummary.trim() || null,
      });
      setCreateOpen(false);
      setNewName("");
      setNewRoleFocus("");
      setNewHeadline("");
      setNewSummary("");
      await onRefreshPersonas(created.id);
      toast({ title: `Created "${created.name}" persona`, tone: "accent" });
    } catch (err) {
      toast({
        title: "Failed to create persona",
        description: err instanceof Error ? err.message : "Unknown error.",
        tone: "danger",
      });
    } finally {
      setSavingCreate(false);
    }
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePersona || !editName.trim()) return;
    setSavingMeta(true);
    try {
      await updatePersona(activePersona.id, {
        name: editName.trim(),
        targetRoleFocus: editRoleFocus.trim() || null,
        customHeadline: editHeadline.trim() || null,
        customSummary: editSummary.trim() || null,
      });
      setEditingMeta(false);
      await onRefreshPersonas(activePersona.id);
      toast({ title: "Persona updated", tone: "accent" });
    } catch (err) {
      toast({
        title: "Update failed",
        description: err instanceof Error ? err.message : "Unknown error.",
        tone: "danger",
      });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleSetDefault = async () => {
    if (!activePersona || activePersona.isDefault) return;
    setSavingMeta(true);
    try {
      await updatePersona(activePersona.id, { isDefault: true });
      await onRefreshPersonas(activePersona.id);
      toast({
        title: `"${activePersona.name}" set as default persona`,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Failed to set default",
        description: err instanceof Error ? err.message : "Unknown error.",
        tone: "danger",
      });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeletePersona = async () => {
    if (!activePersona) return;
    setDeletingPersona(true);
    try {
      await deletePersona(activePersona.id);
      await onRefreshPersonas();
      toast({ title: `Deleted "${activePersona.name}"`, tone: "neutral" });
    } catch (err) {
      toast({
        title: "Delete blocked",
        description: err instanceof Error ? err.message : "Unknown error.",
        tone: "danger",
      });
    } finally {
      setDeletingPersona(false);
    }
  };

  const resolvedMap = React.useMemo(() => {
    const map = new Map<
      string,
      { included: boolean; preferredVariantId: string | null; inherited: boolean }
    >();
    if (!activePersonaDetail) return map;
    for (const item of activePersonaDetail.resolvedItems) {
      map.set(`${item.itemType}:${item.itemId}`, {
        included: item.included,
        preferredVariantId: item.preferredVariantId,
        inherited: item.inherited,
      });
    }
    return map;
  }, [activePersonaDetail]);

  const includedCounts = React.useMemo(() => {
    if (!activePersonaDetail) return { total: 0, included: 0 };
    const total = activePersonaDetail.resolvedItems.length;
    const included = activePersonaDetail.resolvedItems.filter(
      (i) => i.included
    ).length;
    return { total, included };
  }, [activePersonaDetail]);

  return (
    <section
      aria-label="Role Personas"
      className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold tracking-wide text-[var(--text-tertiary)] uppercase">
            <Layers className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            Role Personas
          </span>

          <div role="tablist" aria-label="Role persona tabs" className="flex flex-wrap items-center gap-1.5">
            {personas.map((persona) => {
              const isSelected = activePersona?.id === persona.id;
              return (
                <button
                  key={persona.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => {
                    setEditingMeta(false);
                    onSelectPersona(persona.id);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-[5px] border px-2.5 py-1 text-[13px] font-medium transition-colors",
                    isSelected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <span>{persona.name}</span>
                  {persona.isDefault ? (
                    <span className="rounded bg-[var(--surface)] px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                      Default
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {missingPresets.map((preset) => (
            <Button
              key={preset.name}
              variant="ghost"
              size="sm"
              loading={creatingPreset === preset.name}
              onClick={() => void handleQuickCreatePreset(preset)}
              className="h-7 border border-dashed border-[var(--border)] px-2 text-[12px]"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              {preset.name}
            </Button>
          ))}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setCreateOpen(true)}
            className="h-7 px-2.5 text-[12px]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New Persona
          </Button>
        </div>
      </div>

      {activePersona ? (
        <div className="rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-2.5">
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {activePersona.name}
                </span>
                {activePersona.targetRoleFocus ? (
                  <Badge tone="neutral">{activePersona.targetRoleFocus}</Badge>
                ) : null}
                {activePersonaDetail ? (
                  <span className="font-data text-[12px] text-[var(--text-tertiary)]">
                    {includedCounts.included}/{includedCounts.total} items curated
                  </span>
                ) : null}
              </div>
              <p className="truncate text-[12px] text-[var(--text-secondary)]">
                Headline:{" "}
                <span className="text-[var(--text-primary)]">
                  {activePersona.customHeadline ??
                    (profileData.profile.headline
                      ? `${profileData.profile.headline} (inherited)`
                      : "Inherits Master Profile")}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setCurationOpen((prev) => !prev)}
                className="h-7 px-2.5 text-[12px]"
              >
                {curationOpen ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Curate Items
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={openEditMeta}
                className="h-7 px-2 text-[12px]"
              >
                <Pencil className="h-3 w-3" aria-hidden="true" />
                Edit Persona
              </Button>
              {!activePersona.isDefault ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={savingMeta}
                  onClick={() => void handleSetDefault()}
                  className="h-7 px-2 text-[12px]"
                >
                  Set Default
                </Button>
              ) : null}
              {canDeleteActive ? (
                <Button
                  variant="ghost"
                  size="sm"
                  loading={deletingPersona}
                  onClick={() => void handleDeletePersona()}
                  className="h-7 px-2 text-[12px] text-[var(--danger)] hover:bg-[#F8EAE8]"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  Delete
                </Button>
              ) : null}
            </div>
          </div>

          {editingMeta ? (
            <form
              onSubmit={(e) => void handleSaveMeta(e)}
              className="mt-3 space-y-3 border-t border-[var(--border)] pt-3"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                    Persona name
                  </label>
                  <Input
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="e.g. AI Engineer"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                    Target role focus
                  </label>
                  <Input
                    value={editRoleFocus}
                    onChange={(e) => setEditRoleFocus(e.target.value)}
                    placeholder="e.g. LLM Systems & Distributed Backends"
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                    Custom headline (leave blank to inherit Master Profile)
                  </label>
                  <Input
                    value={editHeadline}
                    onChange={(e) => setEditHeadline(e.target.value)}
                    placeholder={
                      profileData.profile.headline ??
                      "Inherits Master Profile headline"
                    }
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <label className="block text-[12px] font-medium text-[var(--text-secondary)]">
                    Custom summary (leave blank to inherit Master Profile)
                  </label>
                  <Textarea
                    rows={2}
                    value={editSummary}
                    onChange={(e) => setEditSummary(e.target.value)}
                    placeholder="Optional tailored summary for this persona"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditingMeta(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={savingMeta}
                  disabled={!editName.trim()}
                >
                  Save Persona
                </Button>
              </div>
            </form>
          ) : null}

          {curationOpen && activePersonaDetail ? (
            <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-3">
              <p className="text-[12px] text-[var(--text-secondary)]">
                Every verified Master Profile item is inherited by default. Toggle inclusion or pick a preferred bullet variant for{" "}
                <strong className="text-[var(--text-primary)]">
                  {activePersona.name}
                </strong>
                .
              </p>
              <div className="grid gap-3 md:grid-cols-2">
                {(
                  [
                    {
                      title: "Experiences",
                      itemType: "experience" as const,
                      rows: profileData.experiences.map((e) => ({
                        id: e.id,
                        label: `${e.title} @ ${e.employer}`,
                      })),
                      supportsVariant: true,
                    },
                    {
                      title: "Projects",
                      itemType: "project" as const,
                      rows: profileData.projects.map((p) => ({
                        id: p.id,
                        label: p.name,
                      })),
                      supportsVariant: true,
                    },
                    {
                      title: "Achievements",
                      itemType: "achievement" as const,
                      rows: profileData.achievements.map((a) => ({
                        id: a.id,
                        label: a.text.slice(0, 72),
                      })),
                      supportsVariant: true,
                    },
                    {
                      title: "Skills & Credentials",
                      itemType: null,
                      rows: [
                        ...profileData.skills.map((s) => ({
                          id: s.id,
                          label: s.canonicalName,
                          itemType: "skill" as PersonaItemType,
                        })),
                        ...profileData.education.map((ed) => ({
                          id: ed.id,
                          label: `${ed.qualification} — ${ed.institution}`,
                          itemType: "education" as PersonaItemType,
                        })),
                        ...profileData.certifications.map((c) => ({
                          id: c.id,
                          label: c.name,
                          itemType: "certification" as PersonaItemType,
                        })),
                      ],
                      supportsVariant: false,
                    },
                  ]
                ).map((group) => (
                  <div
                    key={group.title}
                    className="space-y-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-2.5"
                  >
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">
                      {group.title} ({group.rows.length})
                    </div>
                    {group.rows.length === 0 ? (
                      <p className="text-[12px] text-[var(--text-tertiary)]">
                        None in Master Profile.
                      </p>
                    ) : (
                      <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                        {group.rows.map((row) => {
                          const itemType: PersonaItemType =
                            "itemType" in row && row.itemType
                              ? row.itemType
                              : (group.itemType as PersonaItemType);
                          const state = resolvedMap.get(`${itemType}:${row.id}`) ?? {
                            included: true,
                            preferredVariantId: null,
                            inherited: true,
                          };
                          const variants = group.supportsVariant
                            ? variantsByParent.get(`${itemType}:${row.id}`) ?? []
                            : [];
                          return (
                            <div
                              key={`${itemType}:${row.id}`}
                              className="flex items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[12px]"
                            >
                              <label className="flex min-w-0 flex-1 items-center gap-2">
                                <Switch
                                  checked={state.included}
                                  onCheckedChange={(checked) =>
                                    void onUpdatePersonaItem(itemType, row.id, {
                                      included: checked,
                                    })
                                  }
                                  aria-label={`Include ${row.label} in ${activePersona.name}`}
                                />
                                <span
                                  className={cn(
                                    "truncate",
                                    state.included
                                      ? "text-[var(--text-primary)]"
                                      : "text-[var(--text-tertiary)] line-through"
                                  )}
                                >
                                  {row.label}
                                </span>
                              </label>

                              {group.supportsVariant && variants.length > 0 ? (
                                <Select
                                  value={state.preferredVariantId ?? "__master__"}
                                  onValueChange={(val) =>
                                    void onUpdatePersonaItem(itemType, row.id, {
                                      preferredVariantId:
                                        val === "__master__" ? null : val,
                                    })
                                  }
                                >
                                  <SelectTrigger className="h-7 w-36 text-[11px]">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="__master__">
                                      Master wording
                                    </SelectItem>
                                    {variants.map((v) => (
                                      <SelectItem key={v.id} value={v.id}>
                                        {v.variantLabel}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Role Persona</DialogTitle>
            <DialogDescription>
              Create a role-focused lens over your Master Profile. New personas inherit all verified facts by default.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreateCustom(e)} className="space-y-3">
            <div className="space-y-1">
              <label className="block text-[13px] font-medium text-[var(--text-primary)]">
                Persona name
              </label>
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. AI Engineer, Backend Systems"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[13px] font-medium text-[var(--text-primary)]">
                Target role focus
              </label>
              <Input
                value={newRoleFocus}
                onChange={(e) => setNewRoleFocus(e.target.value)}
                placeholder="e.g. Production LLM pipelines, Distributed Go"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[13px] font-medium text-[var(--text-primary)]">
                Custom headline (optional)
              </label>
              <Input
                value={newHeadline}
                onChange={(e) => setNewHeadline(e.target.value)}
                placeholder="Leave blank to inherit Master Profile headline"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[13px] font-medium text-[var(--text-primary)]">
                Custom summary (optional)
              </label>
              <Textarea
                rows={3}
                value={newSummary}
                onChange={(e) => setNewSummary(e.target.value)}
                placeholder="Leave blank to inherit Master Profile summary"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={savingCreate}
                disabled={!newName.trim()}
              >
                Create Persona
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

interface BulletStrengthBannerProps {
  audit: BulletStrengthAuditResult | null;
  activePersonaName: string;
  onQuickAddVariant: (finding: BulletAuditFinding) => void;
}

/**
 * Displays weak-verb, missing-quantification, and near-duplicate bullet suggestions
 * with a 1-click "Add Persona Variant" action.
 */
export function BulletStrengthBanner({
  audit,
  activePersonaName,
  onQuickAddVariant,
}: BulletStrengthBannerProps) {
  const [expanded, setExpanded] = React.useState(false);

  if (!audit || audit.findings.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Bullet strength and duplicate audit"
      className="rounded-[8px] border border-[#DFC99B] bg-[#F5EFE2] px-4 py-3 text-[13px] text-[var(--text-primary)]"
    >
      <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
          <span className="font-semibold">
            Bullet strength &amp; duplicate suggestions ({audit.findings.length})
          </span>
          <span className="font-data text-[12px] text-[var(--text-secondary)]">
            {audit.summary.genericVerbCount} generic verbs ·{" "}
            {audit.summary.missingQuantificationCount} missing scope/metrics ·{" "}
            {audit.summary.nearDuplicateCount} near-duplicates
          </span>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          className="h-7 shrink-0 px-2.5 text-[12px]"
        >
          {expanded ? "Hide suggestions" : "Review suggestions"}
        </Button>
      </div>

      {expanded ? (
        <div className="mt-3 space-y-2 border-t border-[#DFC99B] pt-3">
          {audit.findings.slice(0, 8).map((finding) => (
            <div
              key={finding.id}
              className="flex flex-col justify-between gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                    {finding.parentLabel}
                  </span>
                  {finding.issueKinds.map((kind) => (
                    <Badge
                      key={kind}
                      tone={kind === "near_duplicate" ? "warning" : "neutral"}
                    >
                      {kind === "generic_verb"
                        ? "Generic verb"
                        : kind === "missing_quantification"
                          ? "Missing scope/metrics"
                          : "Near-duplicate"}
                    </Badge>
                  ))}
                </div>
                <p className="text-[12px] text-[var(--text-primary)]">
                  “{finding.bulletText}”
                </p>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  {finding.message}
                </p>
              </div>

              <Button
                variant="secondary"
                size="sm"
                onClick={() => onQuickAddVariant(finding)}
                className="h-7 shrink-0 px-2.5 text-[12px]"
                title={`Create a tailored bullet variant for ${activePersonaName}`}
              >
                <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                Add Persona Variant
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

interface ItemPersonaVariantControlsProps {
  parentType: BulletVariantParentType;
  parentId: string;
  parentLabel: string;
  defaultSourceText: string;
  activePersona: CareerPersonaRecord | null;
  includedInPersona: boolean;
  preferredVariantId: string | null;
  variants: BulletVariantRecord[];
  onToggleIncluded: (included: boolean) => Promise<void>;
  onSelectPreferredVariant: (variantId: string | null) => Promise<void>;
  onVariantsChanged: () => Promise<void>;
}

/**
 * Inline per-item persona inclusion toggle, preferred variant picker,
 * and Bullet Variants CRUD manager for experiences, projects, and achievements.
 */
export function ItemPersonaVariantControls({
  parentType,
  parentId,
  parentLabel,
  defaultSourceText,
  activePersona,
  includedInPersona,
  preferredVariantId,
  variants,
  onToggleIncluded,
  onSelectPreferredVariant,
  onVariantsChanged,
}: ItemPersonaVariantControlsProps) {
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const [label, setLabel] = React.useState(
    activePersona ? `${activePersona.name} Focus` : "Role Focus"
  );
  const [text, setText] = React.useState(defaultSourceText);
  const [tagsRaw, setTagsRaw] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);

  const handleOpenAdd = () => {
    setEditingId(null);
    setLabel(activePersona ? `${activePersona.name} Focus` : "Role Focus");
    setText(defaultSourceText);
    setTagsRaw("");
    setErrorMsg(null);
    setAdding(true);
    setOpen(true);
  };

  const handleStartEdit = (variant: BulletVariantRecord) => {
    setEditingId(variant.id);
    setLabel(variant.variantLabel);
    setText(variant.text);
    setTagsRaw(variant.focusTags.join(", "));
    setErrorMsg(null);
    setAdding(true);
    setOpen(true);
  };

  const handleSaveVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || !text.trim()) return;
    setSaving(true);
    setErrorMsg(null);
    const focusTags = tagsRaw
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    try {
      if (editingId) {
        await updateBulletVariant(editingId, {
          variantLabel: label.trim(),
          text: text.trim(),
          focusTags,
        });
        toast({ title: "Bullet variant updated", tone: "accent" });
      } else {
        await createBulletVariant({
          parentType,
          parentId,
          variantLabel: label.trim(),
          text: text.trim(),
          focusTags,
        });
        toast({ title: "Bullet variant added", tone: "accent" });
      }
      setAdding(false);
      setEditingId(null);
      await onVariantsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save variant.");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteVariant = async (id: string) => {
    try {
      await deleteBulletVariant(id);
      await onVariantsChanged();
      toast({ title: "Bullet variant deleted", tone: "neutral" });
    } catch (err) {
      toast({
        title: "Failed to delete variant",
        description: err instanceof Error ? err.message : "Unknown error.",
        tone: "danger",
      });
    }
  };

  return (
    <div className="mt-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {activePersona ? (
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
              <Switch
                checked={includedInPersona}
                onCheckedChange={(checked) => void onToggleIncluded(checked)}
                aria-label={`Include ${parentLabel} in ${activePersona.name}`}
              />
              <span>In {activePersona.name}</span>
            </label>
          ) : null}

          {activePersona && variants.length > 0 ? (
            <Select
              value={preferredVariantId ?? "__master__"}
              onValueChange={(val) =>
                void onSelectPreferredVariant(val === "__master__" ? null : val)
              }
            >
              <SelectTrigger
                aria-label={`Preferred variant for ${parentLabel}`}
                className="h-7 w-44 text-[12px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__master__">Master wording</SelectItem>
                {variants.map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    {v.variantLabel}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
          >
            <span>Variants ({variants.length})</span>
            {open ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleOpenAdd}
            className="h-7 px-2 text-[12px] text-[var(--accent)]"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            Add variant
          </Button>
        </div>
      </div>

      {open ? (
        <div className="mt-2.5 space-y-2 border-t border-[var(--border)] pt-2.5">
          {variants.length === 0 && !adding ? (
            <p className="text-[12px] text-[var(--text-tertiary)]">
              No tailored bullet variants yet. Variants must preserve only verified metrics from this {parentType} or its evidence links.
            </p>
          ) : null}

          {variants.map((variant) => (
            <div
              key={variant.id}
              className="flex flex-col justify-between gap-2 rounded-[5px] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 sm:flex-row sm:items-start"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone="accent">{variant.variantLabel}</Badge>
                  {variant.focusTags.map((tag) => (
                    <Badge key={tag} tone="neutral">
                      {tag}
                    </Badge>
                  ))}
                </div>
                <p className="text-[12px] leading-relaxed text-[var(--text-primary)]">
                  {variant.text}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => handleStartEdit(variant)}
                  className="h-7 px-2 text-[12px]"
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleDeleteVariant(variant.id)}
                  className="h-7 px-2 text-[12px] text-[var(--danger)]"
                >
                  Delete
                </Button>
              </div>
            </div>
          ))}

          {adding ? (
            <form
              onSubmit={(e) => void handleSaveVariant(e)}
              className="space-y-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-2.5"
            >
              {errorMsg ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded border border-[#E4B8B4] bg-[#F8EAE8] px-2.5 py-2 text-[12px] text-[var(--danger)]"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{errorMsg}</span>
                </div>
              ) : null}
              <div className="grid gap-2 sm:grid-cols-2">
                <Input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Variant label (e.g. AI Systems)"
                />
                <Input
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                  placeholder="Focus tags (comma-separated, e.g. llm, latency)"
                />
              </div>
              <Textarea
                rows={3}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Tailored bullet wording using only verified parent metrics and facts..."
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setAdding(false);
                    setEditingId(null);
                    setErrorMsg(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={saving}
                  disabled={!label.trim() || !text.trim()}
                >
                  {editingId ? "Update variant" : "Save variant"}
                </Button>
              </div>
            </form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface BulletVariantModalProps {
  target: VariantDraftTarget | null;
  onClose: () => void;
  onCreated: () => Promise<void>;
}

/**
 * Modal triggered by 1-click "Add Persona Variant" from bullet strength suggestions.
 */
export function BulletVariantModal({
  target,
  onClose,
  onCreated,
}: BulletVariantModalProps) {
  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {target ? (
          <BulletVariantModalForm
            key={`${target.parentType}:${target.parentId}:${target.suggestedLabel}`}
            target={target}
            onClose={onClose}
            onCreated={onCreated}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function BulletVariantModalForm({
  target,
  onClose,
  onCreated,
}: {
  target: VariantDraftTarget;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [variantLabel, setVariantLabel] = React.useState(target.suggestedLabel);
  const [text, setText] = React.useState(target.initialText);
  const [tagsRaw, setTagsRaw] = React.useState(target.focusTags.join(", "));
  const [saving, setSaving] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!variantLabel.trim() || !text.trim()) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      await createBulletVariant({
        parentType: target.parentType,
        parentId: target.parentId,
        variantLabel: variantLabel.trim(),
        text: text.trim(),
        focusTags: tagsRaw
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      });
      toast({ title: "Persona variant created", tone: "accent" });
      onClose();
      await onCreated();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to create persona variant."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add Persona Variant</DialogTitle>
        <DialogDescription>
          Tailor wording for &quot;{target.parentLabel}&quot;. Any numeric or scale metrics must match verified parent facts or evidence.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
        {errorMsg ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--danger)]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        ) : null}
        <div className="space-y-1">
          <label className="block text-[13px] font-medium text-[var(--text-primary)]">
            Variant label
          </label>
          <Input
            value={variantLabel}
            onChange={(e) => setVariantLabel(e.target.value)}
            placeholder="e.g. AI Engineer Focus"
          />
        </div>
        <div className="space-y-1">
          <label className="block text-[13px] font-medium text-[var(--text-primary)]">
            Focus tags (comma-separated)
          </label>
          <Input
            value={tagsRaw}
            onChange={(e) => setTagsRaw(e.target.value)}
            placeholder="e.g. architecture, latency"
          />
        </div>
        <div className="space-y-1">
          <label className="block text-[13px] font-medium text-[var(--text-primary)]">
            Variant bullet wording
          </label>
          <Textarea
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={saving}
            disabled={!variantLabel.trim() || !text.trim()}
          >
            Save Variant
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

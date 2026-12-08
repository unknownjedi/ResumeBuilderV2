"use client";

import * as React from "react";
import { Ban, Info, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { useToast } from "@/components/ui/toast";
import {
  createExclusion,
  deleteExclusion,
  listExclusions,
  updateExclusion,
} from "./api";
import {
  EXCLUSION_KINDS,
  EXCLUSION_KIND_LABELS,
  type ExclusionKind,
  type SearchProfileExclusion,
} from "./types";

const QUICK_RULES: Array<{ label: string; kind: ExclusionKind; value: string }> = [
  { label: "Sales Engineer", kind: "title", value: "Sales Engineer" },
  { label: "Support", kind: "title", value: "Support" },
  { label: "Java", kind: "keyword", value: "Java" },
  { label: "German", kind: "language", value: "de" },
  { label: "Internship", kind: "title", value: "Internship" },
];

const LANGUAGE_PRESETS: Array<{ code: string; label: string }> = [
  { code: "de", label: "German" },
  { code: "fr", label: "French" },
  { code: "es", label: "Spanish" },
  { code: "pt", label: "Portuguese" },
  { code: "nl", label: "Dutch" },
  { code: "it", label: "Italian" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "zh", label: "Chinese" },
  { code: "hi", label: "Hindi" },
];

function languageLabel(code: string): string {
  return LANGUAGE_PRESETS.find((entry) => entry.code === code)?.label ?? code;
}

function ruleValueLabel(rule: SearchProfileExclusion): string {
  if (rule.kind === "language") {
    return `${languageLabel(rule.value)} (${rule.value})`;
  }
  return rule.value;
}

export interface ExclusionsPanelProps {
  profileId: string;
}

/**
 * "Never Show" rules for a search profile. Rules are applied during discovery
 * scans, in the discovery job list, and when quick-capturing a job. Jobs the
 * user explicitly saved are never hidden.
 */
export function ExclusionsPanel({ profileId }: ExclusionsPanelProps) {
  const { toast } = useToast();
  const [rules, setRules] = React.useState<SearchProfileExclusion[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [kind, setKind] = React.useState<ExclusionKind>("title");
  const [value, setValue] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [busyRuleIds, setBusyRuleIds] = React.useState<Record<string, boolean>>({});

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRules(await listExclusions(profileId));
    } catch (err) {
      setRules([]);
      setError(
        err instanceof Error ? err.message : "Could not load exclusion rules."
      );
    } finally {
      setLoading(false);
    }
  }, [profileId]);

  React.useEffect(() => {
    let active = true;
    listExclusions(profileId)
      .then((items) => {
        if (active) setRules(items);
      })
      .catch((err) => {
        if (active) {
          setRules([]);
          setError(
            err instanceof Error ? err.message : "Could not load exclusion rules."
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [profileId]);

  const addRule = async (nextKind: ExclusionKind, rawValue: string) => {
    const clean = rawValue.trim();
    if (!clean) return;
    setBusy(true);
    try {
      const created = await createExclusion(profileId, {
        kind: nextKind,
        value: clean,
      });
      setRules((prev) => {
        const exists = prev.some((rule) => rule.id === created.id);
        return exists
          ? prev.map((rule) => (rule.id === created.id ? created : rule))
          : [...prev, created];
      });
      toast({
        title: "Never Show rule saved",
        description: `${EXCLUSION_KIND_LABELS[created.kind]}: ${ruleValueLabel(created)}`,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not save rule",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    await addRule(kind, value);
    setValue("");
  };

  const handleToggle = async (rule: SearchProfileExclusion, enabled: boolean) => {
    setBusyRuleIds((prev) => ({ ...prev, [rule.id]: true }));
    setRules((prev) =>
      prev.map((item) => (item.id === rule.id ? { ...item, enabled } : item))
    );
    try {
      const updated = await updateExclusion(profileId, rule.id, { enabled });
      setRules((prev) =>
        prev.map((item) => (item.id === rule.id ? updated : item))
      );
    } catch (err) {
      // Restore only this rule so other successful toggles are preserved.
      setRules((prev) =>
        prev.map((item) =>
          item.id === rule.id ? { ...item, enabled: rule.enabled } : item
        )
      );
      toast({
        title: "Could not update rule",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setBusyRuleIds((prev) => {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
    }
  };

  const handleDelete = async (rule: SearchProfileExclusion) => {
    setBusyRuleIds((prev) => ({ ...prev, [rule.id]: true }));
    setRules((prev) => prev.filter((item) => item.id !== rule.id));
    try {
      await deleteExclusion(profileId, rule.id);
    } catch (err) {
      // Reinsert only the failed rule instead of restoring a stale list.
      setRules((prev) => {
        if (prev.some((item) => item.id === rule.id)) return prev;
        return [...prev, rule];
      });
      toast({
        title: "Could not remove rule",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setBusyRuleIds((prev) => {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
    }
  };

  return (
    <section className="space-y-4 border-b border-[var(--border)] pb-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
            <Ban className="h-4 w-4 text-[var(--danger)]" aria-hidden="true" />
            Never Show rules
          </h4>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
            Drop noisy roles, companies, locations, sources, keywords, or
            non-English postings before they reach your discovery list. Rules
            apply to discovery scans, the job list, and quick capture. Jobs you
            explicitly saved stay visible.
          </p>
        </div>
        <Badge tone="neutral">{rules.filter((r) => r.enabled).length} active</Badge>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12px] font-medium text-[var(--text-tertiary)]">
          Quick add:
        </span>
        {QUICK_RULES.map((preset) => {
          const already = rules.some(
            (rule) =>
              rule.kind === preset.kind &&
              rule.value.toLowerCase() === preset.value.toLowerCase()
          );
          return (
            <button
              key={`${preset.kind}:${preset.value}`}
              type="button"
              disabled={busy || already}
              onClick={() => void addRule(preset.kind, preset.value)}
              className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--surface-raised)] px-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-50"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              {preset.label}
            </button>
          );
        })}
      </div>

      <form
        onSubmit={handleSubmit}
        className="grid gap-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] p-3 sm:grid-cols-[150px_minmax(0,1fr)_auto] sm:items-end"
      >
        <div className="space-y-1">
          <label
            htmlFor="exclusion-kind"
            className="block text-[12px] font-medium text-[var(--text-secondary)]"
          >
            Rule type
          </label>
          <Select value={kind} onValueChange={(val) => setKind(val as ExclusionKind)}>
            <SelectTrigger id="exclusion-kind" className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EXCLUSION_KINDS.map((option) => (
                <SelectItem key={option} value={option}>
                  {EXCLUSION_KIND_LABELS[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <label
            htmlFor="exclusion-value"
            className="block text-[12px] font-medium text-[var(--text-secondary)]"
          >
            Value
          </label>
          <Input
            id="exclusion-value"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={
              kind === "language"
                ? "Language code (e.g. de)"
                : kind === "company"
                  ? "e.g. Acme Staffing"
                  : kind === "keyword"
                    ? "e.g. clearance"
                    : "e.g. Sales Engineer"
            }
          />
        </div>
        <Button
          type="submit"
          variant="secondary"
          size="md"
          loading={busy}
          disabled={!value.trim()}
        >
          Add rule
        </Button>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] font-medium text-[var(--text-secondary)]">
          Exclude language:
        </span>
        <Select
          value=""
          onValueChange={(code) => void addRule("language", code)}
        >
          <SelectTrigger className="h-8 w-[200px] text-[12px]">
            <SelectValue placeholder="Choose a language" />
          </SelectTrigger>
          <SelectContent>
            {LANGUAGE_PRESETS.map((language) => (
              <SelectItem key={language.code} value={language.code}>
                {language.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="flex items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
          <Info className="h-3 w-3" aria-hidden="true" />
          English postings are never excluded by language.
        </span>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--danger)]"
        >
          {error}
          <Button
            variant="secondary"
            size="sm"
            className="ml-2"
            onClick={() => void load()}
          >
            Retry
          </Button>
        </div>
      ) : null}

      {loading ? (
        <Skeleton className="h-24 w-full" />
      ) : rules.length === 0 ? (
        <p className="rounded-[6px] border border-dashed border-[var(--border)] px-3 py-4 text-[12px] text-[var(--text-tertiary)]">
          No rules yet. Add a quick rule above to cut common noise.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border)] overflow-hidden rounded-[6px] border border-[var(--border)]">
          {rules.map((rule) => {
            const isBusy = Boolean(busyRuleIds[rule.id]);
            return (
              <li
                key={rule.id}
                className="flex items-center justify-between gap-3 bg-[var(--surface)] px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Switch
                    checked={rule.enabled}
                    disabled={isBusy}
                    onCheckedChange={(checked) => void handleToggle(rule, checked)}
                    aria-label={`Enable ${EXCLUSION_KIND_LABELS[rule.kind]} rule`}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={rule.enabled ? "neutral" : "warning"}>
                        {EXCLUSION_KIND_LABELS[rule.kind]}
                      </Badge>
                      <span
                        className={
                          rule.enabled
                            ? "truncate text-[13px] font-medium text-[var(--text-primary)]"
                            : "truncate text-[13px] text-[var(--text-tertiary)] line-through"
                        }
                      >
                        {ruleValueLabel(rule)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                      {rule.enabled
                        ? "Hidden from discovery and quick capture"
                        : "Paused — currently has no effect"}
                    </p>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={isBusy}
                  aria-label={`Delete ${rule.value} rule`}
                  title="Delete rule"
                  onClick={() => void handleDelete(rule)}
                  className="text-[var(--danger)] hover:bg-[#F8EAE8] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

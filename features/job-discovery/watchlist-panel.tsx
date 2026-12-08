"use client";

import * as React from "react";
import Link from "next/link";
import { Building2, ExternalLink, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import {
  createWatchlistCompany,
  deleteWatchlistCompany,
  listWatchlist,
  resolveWatchlistCompany,
  updateWatchlistCompany,
} from "./api";
import type { WatchlistItem, WatchlistStatus } from "./types";

function statusTone(status: WatchlistStatus): BadgeTone {
  switch (status) {
    case "resolved":
      return "accent";
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

function statusLabel(status: WatchlistStatus): string {
  switch (status) {
    case "resolved":
      return "Board resolved";
    case "failed":
      return "Not resolved";
    default:
      return "Pending";
  }
}

function healthTone(health: string, enabled: boolean): BadgeTone {
  if (!enabled || health === "paused") return "neutral";
  if (health === "healthy") return "accent";
  if (health === "degraded") return "warning";
  if (health === "failing") return "danger";
  return "neutral";
}

export interface WatchlistPanelProps {
  onSourceAttached?: () => void;
}

/**
 * Target-company watchlist in Discover. Resolving a company attaches its
 * original public ATS/careers board as a daily-refreshing job source.
 */
export function WatchlistPanel({ onSourceAttached }: WatchlistPanelProps) {
  const { toast } = useToast();
  const [items, setItems] = React.useState<WatchlistItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [companyName, setCompanyName] = React.useState("");
  const [website, setWebsite] = React.useState("");
  const [adding, setAdding] = React.useState(false);
  const [busyIds, setBusyIds] = React.useState<Record<string, boolean>>({});

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await listWatchlist());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load target companies."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    listWatchlist()
      .then((next) => {
        if (active) setItems(next);
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Could not load target companies."
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const setBusy = (id: string, busy: boolean) => {
    setBusyIds((prev) => {
      const next = { ...prev };
      if (busy) next[id] = true;
      else delete next[id];
      return next;
    });
  };

  const handleAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = companyName.trim();
    if (!name) return;
    setAdding(true);
    try {
      const created = await createWatchlistCompany({
        companyName: name,
        website: website.trim() || null,
      });
      setItems((prev) => {
        const exists = prev.some((item) => item.id === created.id);
        return exists
          ? prev.map((item) => (item.id === created.id ? created : item))
          : [...prev, created];
      });
      setCompanyName("");
      setWebsite("");
      toast({
        title: "Target company added",
        description: `Resolving ${created.companyName}'s career board...`,
        tone: "neutral",
      });
      setBusy(created.id, true);
      try {
        const result = await resolveWatchlistCompany(created.id);
        if (result.entry) {
          setItems((prev) =>
            prev.map((item) => (item.id === result.entry!.id ? result.entry! : item))
          );
        }
        toast({
          title: result.resolved ? "Career board attached" : "Could not resolve board",
          description: result.message,
          tone: result.resolved ? "accent" : "warning",
        });
        if (result.resolved) onSourceAttached?.();
      } catch (err) {
        toast({
          title: "Could not resolve career board",
          description: err instanceof Error ? err.message : "Request failed.",
          tone: "danger",
        });
      } finally {
        setBusy(created.id, false);
      }
    } catch (err) {
      toast({
        title: "Could not add target company",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setAdding(false);
    }
  };

  const handleResolve = async (item: WatchlistItem) => {
    setBusy(item.id, true);
    try {
      const result = await resolveWatchlistCompany(item.id);
      if (result.entry) {
        setItems((prev) =>
          prev.map((entry) => (entry.id === item.id ? result.entry! : entry))
        );
      }
      toast({
        title: result.resolved ? "Career board attached" : "Could not resolve board",
        description: result.message,
        tone: result.resolved ? "accent" : "warning",
      });
      if (result.resolved) onSourceAttached?.();
    } catch (err) {
      toast({
        title: "Could not resolve career board",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setBusy(item.id, false);
    }
  };

  const handleToggleAutoScan = async (item: WatchlistItem, autoScan: boolean) => {
    if (busyIds[item.id]) return;
    setBusy(item.id, true);
    setItems((prev) =>
      prev.map((entry) => (entry.id === item.id ? { ...entry, autoScan } : entry))
    );
    try {
      const updated = await updateWatchlistCompany(item.id, { autoScan });
      setItems((prev) =>
        prev.map((entry) => (entry.id === item.id ? updated : entry))
      );
    } catch (err) {
      // Restore only this company's previous flag.
      setItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id
            ? { ...entry, autoScan: item.autoScan }
            : entry
        )
      );
      toast({
        title: "Could not update watchlist",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setBusy(item.id, false);
    }
  };

  const handleDelete = async (item: WatchlistItem) => {
    if (busyIds[item.id]) return;
    setBusy(item.id, true);
    const previousIndex = items.findIndex((entry) => entry.id === item.id);
    setItems((prev) => prev.filter((entry) => entry.id !== item.id));
    try {
      await deleteWatchlistCompany(item.id);
      toast({
        title: "Removed from watchlist",
        description: item.companyName,
        tone: "neutral",
      });
    } catch (err) {
      // Re-insert only the row that failed to delete.
      setItems((prev) => {
        if (prev.some((entry) => entry.id === item.id)) return prev;
        const insertAt =
          previousIndex >= 0
            ? Math.min(previousIndex, prev.length)
            : prev.length;
        const next = [...prev];
        next.splice(insertAt, 0, item);
        return next;
      });
      toast({
        title: "Could not remove company",
        description: err instanceof Error ? err.message : "Request failed.",
        tone: "danger",
      });
    } finally {
      setBusy(item.id, false);
    }
  };

  return (
    <section className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
            <Building2 className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            Target companies
          </h3>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            Add companies you want to work for. We resolve their public ATS or
            careers board and refresh it daily.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void load()} loading={loading}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </Button>
      </div>

      <form
        onSubmit={handleAdd}
        className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
      >
        <Input
          value={companyName}
          onChange={(event) => setCompanyName(event.target.value)}
          placeholder="Company name, e.g. Acme Corp"
          aria-label="Target company name"
        />
        <Input
          value={website}
          onChange={(event) => setWebsite(event.target.value)}
          placeholder="Optional website or careers URL"
          aria-label="Target company website"
          className="font-data"
        />
        <Button type="submit" variant="secondary" loading={adding} disabled={!companyName.trim()}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Watch company
        </Button>
      </form>

      {error ? (
        <div
          role="alert"
          className="rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--danger)]"
        >
          {error}
        </div>
      ) : null}

      {loading && items.length === 0 ? (
        <Skeleton className="h-20 w-full" />
      ) : items.length === 0 ? (
        <p className="rounded-[6px] border border-dashed border-[var(--border)] px-3 py-3 text-[12px] text-[var(--text-tertiary)]">
          No target companies yet. Add one above to start watching its job board.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border)] overflow-hidden rounded-[6px] border border-[var(--border)]">
          {items.map((item) => {
            const busy = Boolean(busyIds[item.id]);
            const source = item.source;
            return (
              <li
                key={item.id}
                className="flex flex-col gap-2 bg-[var(--surface)] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {item.companyName}
                    </span>
                    <Badge tone={statusTone(item.status)}>
                      {statusLabel(item.status)}
                    </Badge>
                    {source ? (
                      <Badge tone={healthTone(source.healthState, source.enabled)}>
                        {source.enabled ? source.healthState : "paused"}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[var(--text-tertiary)]">
                    {source
                      ? `${source.displayName} · daily refresh`
                      : item.website || "No board attached yet"}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                    <Switch
                      checked={item.autoScan}
                      onCheckedChange={(checked) =>
                        void handleToggleAutoScan(item, checked)
                      }
                      aria-label={`Auto-scan ${item.companyName}`}
                    />
                    Auto-scan
                  </label>
                  {source ? (
                    <Link
                      href="/settings"
                      className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[var(--control-border)] bg-[var(--surface-raised)] px-2 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-muted)]"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      Open source
                    </Link>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busy}
                    onClick={() => void handleResolve(item)}
                  >
                    <Play className="h-3 w-3" aria-hidden="true" />
                    {item.status === "failed" ? "Retry" : "Run now"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${item.companyName} from watchlist`}
                    title="Remove from watchlist (keeps job source)"
                    onClick={() => void handleDelete(item)}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

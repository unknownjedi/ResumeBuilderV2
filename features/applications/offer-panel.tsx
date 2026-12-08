"use client";

import * as React from "react";
import {
  BadgeCheck,
  Banknote,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { formatShortDate } from "@/features/job-discovery/types";
import { createOffer, deleteOffer, listOffers, updateOffer } from "./api";
import {
  OFFER_SALARY_PERIODS,
  OFFER_SALARY_PERIOD_LABELS,
  OFFER_STATUSES,
  OFFER_STATUS_LABELS,
  OFFER_WORKPLACE_LABELS,
  OFFER_WORKPLACE_TYPES,
  type ApplicationOfferRecord,
  type ApplicationRecord,
  type OfferComparisonGroup,
  type OfferSalaryPeriod,
  type OfferStatus,
  type OfferWorkplaceType,
} from "./types";

export interface OfferPanelProps {
  applicationId: string;
  onApplicationChanged?: (application: ApplicationRecord | null) => void;
}

interface OfferFormState {
  status: OfferStatus;
  baseAmount: string;
  bonusAmount: string;
  equityAmount: string;
  equityVesting: string;
  currency: string;
  period: OfferSalaryPeriod | "";
  workplaceType: OfferWorkplaceType | "";
  location: string;
  startDate: string;
  decisionDeadline: string;
  notes: string;
}

function emptyForm(): OfferFormState {
  return {
    status: "received",
    baseAmount: "",
    bonusAmount: "",
    equityAmount: "",
    equityVesting: "4 years",
    currency: "",
    period: "year",
    workplaceType: "unspecified",
    location: "",
    startDate: "",
    decisionDeadline: "",
    notes: "",
  };
}

function formFromOffer(offer: ApplicationOfferRecord): OfferFormState {
  return {
    status: offer.status,
    baseAmount: offer.baseAmount === null ? "" : String(offer.baseAmount),
    bonusAmount: offer.bonusAmount === null ? "" : String(offer.bonusAmount),
    equityAmount: offer.equityAmount === null ? "" : String(offer.equityAmount),
    equityVesting: offer.equityVesting ?? "",
    currency: offer.currency ?? "",
    period: offer.period ?? "",
    workplaceType: offer.workplaceType ?? "",
    location: offer.location ?? "",
    startDate: offer.startDate ?? "",
    decisionDeadline: offer.decisionDeadline ?? "",
    notes: offer.notes ?? "",
  };
}

function parseAmount(
  raw: string,
  label: string
): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be a number.`);
  }
  if (value < 0) {
    throw new Error(`${label} cannot be negative.`);
  }
  return value;
}

function formatMoney(value: number | null, currency: string | null): string {
  if (value === null) return "—";
  const formatter =
    currency && /^[A-Za-z]{3}$/.test(currency)
      ? new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: currency.toUpperCase(),
          maximumFractionDigits: 0,
        })
      : new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  return formatter.format(value);
}

function statusTone(status: OfferStatus): "accent" | "danger" | "warning" | "neutral" {
  switch (status) {
    case "accepted":
      return "accent";
    case "declined":
    case "expired":
      return "danger";
    case "negotiating":
      return "warning";
    default:
      return "neutral";
  }
}

export function OfferPanel({
  applicationId,
  onApplicationChanged,
}: OfferPanelProps) {
  const { toast } = useToast();
  const [offers, setOffers] = React.useState<ApplicationOfferRecord[]>([]);
  const [comparison, setComparison] = React.useState<OfferComparisonGroup[]>([]);
  const [loadedAppId, setLoadedAppId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const loading = loadedAppId !== applicationId && error === null;
  const [formOpen, setFormOpen] = React.useState(false);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<OfferFormState>(emptyForm);
  const [saving, setSaving] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    // Reset local state after the commit so switching applications never shows
    // the previous application's offers or form.
    queueMicrotask(() => {
      if (!active) return;
      setOffers([]);
      setComparison([]);
      setLoadedAppId(null);
      setForm(emptyForm());
      setFormOpen(false);
      setEditingId(null);
      setError(null);
    });
    void listOffers(applicationId)
      .then((result) => {
        if (!active) return;
        setOffers(result.offers);
        setComparison(result.comparison);
        setError(null);
        setLoadedAppId(applicationId);
      })
      .catch((err) => {
        if (!active) return;
        setOffers([]);
        setComparison([]);
        setError(err instanceof Error ? err.message : "Failed to load offers.");
      });
    return () => {
      active = false;
    };
  }, [applicationId]);

  const comparisonById = React.useMemo(() => {
    const map = new Map<
      string,
      { annualizedTotal: number | null; isBest: boolean }
    >();
    for (const group of comparison) {
      for (const entry of group.offers) {
        map.set(entry.offerId, {
          annualizedTotal: entry.annualizedTotal,
          isBest: entry.isBest,
        });
      }
    }
    return map;
  }, [comparison]);

  const startCreate = () => {
    setEditingId(null);
    setForm(emptyForm());
    setFormOpen(true);
    setError(null);
  };

  const startEdit = (offer: ApplicationOfferRecord) => {
    setEditingId(offer.id);
    setForm(formFromOffer(offer));
    setFormOpen(true);
    setError(null);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setForm(emptyForm());
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const currency = form.currency.trim().toUpperCase();
      if (currency && !/^[A-Z]{3}$/.test(currency)) {
        throw new Error("Currency must be a 3-letter ISO code.");
      }
      const baseAmount = parseAmount(form.baseAmount, "Base amount");
      const bonusAmount = parseAmount(form.bonusAmount, "Bonus amount");
      const equityAmount = parseAmount(form.equityAmount, "Equity amount");

      const payload = {
        status: form.status,
        baseAmount,
        bonusAmount,
        equityAmount,
        equityVesting: form.equityVesting.trim() || null,
        currency: currency || null,
        period: form.period || null,
        workplaceType: form.workplaceType || null,
        location: form.location.trim() || null,
        startDate: form.startDate.trim() || null,
        decisionDeadline: form.decisionDeadline.trim() || null,
        notes: form.notes.trim() || null,
      };

      if (editingId) {
        const result = await updateOffer(applicationId, editingId, payload);
        setOffers(result.offers);
        setComparison(result.comparison);
        toast({ title: "Offer updated", tone: "accent" });
      } else {
        const result = await createOffer(applicationId, payload);
        setOffers(result.offers);
        setComparison(result.comparison);
        onApplicationChanged?.(result.application);
        toast({ title: "Offer saved", tone: "accent" });
      }
      closeForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save offer.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (offer: ApplicationOfferRecord) => {
    if (!window.confirm("Delete this offer? This cannot be undone.")) return;
    setDeletingId(offer.id);
    try {
      const result = await deleteOffer(applicationId, offer.id);
      setOffers(result.offers);
      setComparison(result.comparison);
      if (editingId === offer.id) closeForm();
      toast({ title: "Offer deleted", tone: "accent" });
    } catch (err) {
      toast({
        title: "Could not delete offer",
        description: err instanceof Error ? err.message : "Delete failed.",
        tone: "danger",
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <Banknote className="h-4 w-4 text-[#416653]" aria-hidden="true" />
            <h4 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Offers &amp; compensation
            </h4>
            <Badge tone="neutral" className="font-data text-[11px]">
              {offers.length}
            </Badge>
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            Annualized = base + bonus + equity ÷ 4 (4-year vest). Currencies are
            never converted; the best offer is marked per currency.
          </p>
        </div>
        <Button
          variant={formOpen ? "secondary" : "primary"}
          size="sm"
          onClick={() => (formOpen ? closeForm() : startCreate())}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{formOpen ? "Close form" : "Add offer"}</span>
        </Button>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--danger)]"
        >
          {error}
        </div>
      ) : null}

      {formOpen ? (
        <div className="space-y-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-3">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-[var(--text-primary)]">
              {editingId ? "Edit offer" : "New offer"}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              onClick={closeForm}
              aria-label="Close offer form"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Status
              </label>
              <Select
                value={form.status}
                onValueChange={(value) =>
                  setForm((prev) => ({ ...prev, status: value as OfferStatus }))
                }
              >
                <SelectTrigger className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OFFER_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {OFFER_STATUS_LABELS[status]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Base
              </label>
              <Input
                inputMode="decimal"
                value={form.baseAmount}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, baseAmount: e.target.value }))
                }
                placeholder="150000"
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Annual bonus
              </label>
              <Input
                inputMode="decimal"
                value={form.bonusAmount}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, bonusAmount: e.target.value }))
                }
                placeholder="20000"
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Equity grant (total)
              </label>
              <Input
                inputMode="decimal"
                value={form.equityAmount}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, equityAmount: e.target.value }))
                }
                placeholder="100000"
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Equity vesting
              </label>
              <Input
                value={form.equityVesting}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, equityVesting: e.target.value }))
                }
                placeholder="4 years"
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Currency
              </label>
              <Input
                value={form.currency}
                maxLength={3}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    currency: e.target.value.toUpperCase(),
                  }))
                }
                placeholder="USD"
                className="h-8 text-[12px] uppercase"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Period
              </label>
              <Select
                value={form.period || "__none__"}
                onValueChange={(value) =>
                  setForm((prev) => ({
                    ...prev,
                    period:
                      value === "__none__" ? "" : (value as OfferSalaryPeriod),
                  }))
                }
              >
                <SelectTrigger className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Not specified</SelectItem>
                  {OFFER_SALARY_PERIODS.map((period) => (
                    <SelectItem key={period} value={period}>
                      {OFFER_SALARY_PERIOD_LABELS[period]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Workplace
              </label>
              <Select
                value={form.workplaceType || "__none__"}
                onValueChange={(value) =>
                  setForm((prev) => ({
                    ...prev,
                    workplaceType:
                      value === "__none__"
                        ? ""
                        : (value as OfferWorkplaceType),
                  }))
                }
              >
                <SelectTrigger className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Not specified</SelectItem>
                  {OFFER_WORKPLACE_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {OFFER_WORKPLACE_LABELS[type]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Location
              </label>
              <Input
                value={form.location}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, location: e.target.value }))
                }
                placeholder="City / remote"
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Start date
              </label>
              <Input
                type="date"
                value={form.startDate}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, startDate: e.target.value }))
                }
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Decision deadline
              </label>
              <Input
                type="date"
                value={form.decisionDeadline}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    decisionDeadline: e.target.value,
                  }))
                }
                className="h-8 text-[12px]"
              />
            </div>
          </div>
          <Textarea
            value={form.notes}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, notes: e.target.value }))
            }
            placeholder="Negotiation notes, benefits, vesting details..."
            rows={2}
            className="min-h-[56px] text-[12px]"
          />
          <div className="flex justify-end">
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              onClick={() => void handleSave()}
            >
              {editingId ? "Save changes" : "Add offer"}
            </Button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <Skeleton className="h-16 w-full rounded-[6px]" />
      ) : offers.length === 0 ? (
        <p className="rounded-[6px] border border-dashed border-[var(--border)] bg-[var(--surface-raised)] p-3 text-[12px] text-[var(--text-secondary)]">
          No offers recorded. Adding an offer moves an applied, responded, or
          interviewing application to Offer.
        </p>
      ) : (
        <div className="space-y-2">
          {offers.map((offer) => {
            const comparisonEntry = comparisonById.get(offer.id);
            return (
              <div
                key={offer.id}
                className={cn(
                  "space-y-1.5 rounded-[6px] border px-3 py-2",
                  comparisonEntry?.isBest
                    ? "border-[#C4D6CA] bg-[var(--accent-soft)]/40"
                    : "border-[var(--border)] bg-[var(--surface-raised)]"
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={statusTone(offer.status)}>
                      {OFFER_STATUS_LABELS[offer.status]}
                    </Badge>
                    {comparisonEntry?.isBest ? (
                      <Badge tone="accent">
                        <BadgeCheck className="h-3 w-3" aria-hidden="true" />
                        Best in {offer.currency ?? "this set"}
                      </Badge>
                    ) : null}
                    <span className="font-data text-[12px] font-semibold text-[var(--text-primary)]">
                      {formatMoney(
                        comparisonEntry?.annualizedTotal ?? null,
                        offer.currency
                      )}
                      <span className="ml-1 font-sans text-[11px] font-normal text-[var(--text-tertiary)]">
                        / yr
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => startEdit(offer)}
                      aria-label="Edit offer"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      loading={deletingId === offer.id}
                      onClick={() => void handleDelete(offer)}
                      aria-label="Delete offer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--text-secondary)]">
                  <span>Base {formatMoney(offer.baseAmount, offer.currency)}</span>
                  <span>Bonus {formatMoney(offer.bonusAmount, offer.currency)}</span>
                  <span>
                    Equity {formatMoney(offer.equityAmount, offer.currency)}
                    {offer.equityVesting ? ` (${offer.equityVesting})` : ""}
                  </span>
                  <span>
                    {offer.currency ?? "Currency not set"}
                    {offer.period
                      ? ` · ${OFFER_SALARY_PERIOD_LABELS[offer.period]}`
                      : ""}
                  </span>
                  {offer.workplaceType ? (
                    <span>{OFFER_WORKPLACE_LABELS[offer.workplaceType]}</span>
                  ) : null}
                  {offer.location ? <span>{offer.location}</span> : null}
                  {offer.startDate ? (
                    <span>Starts {formatShortDate(offer.startDate)}</span>
                  ) : null}
                  {offer.decisionDeadline ? (
                    <span className="font-medium text-[var(--warning)]">
                      Decide by {formatShortDate(offer.decisionDeadline)}
                    </span>
                  ) : null}
                </div>

                {offer.notes ? (
                  <p className="whitespace-pre-wrap text-[12px] text-[var(--text-secondary)]">
                    {offer.notes}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {comparison.length > 1 ? (
        <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2">
          <p className="text-[11px] font-semibold tracking-wide text-[var(--text-tertiary)] uppercase">
            Comparison by currency
          </p>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)]">
            {comparison.map((group) => (
              <span key={group.currency ?? "unset"}>
                <strong className="font-medium text-[var(--text-primary)]">
                  {group.currency ?? "No currency"}
                </strong>
                {": "}
                {formatMoney(group.bestAnnualizedTotal, group.currency)} best
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

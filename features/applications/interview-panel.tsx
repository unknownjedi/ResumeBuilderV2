"use client";

import * as React from "react";
import {
  CalendarClock,
  CalendarPlus,
  Check,
  Trash2,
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
import { formatDateTime, formatShortDate } from "@/features/job-discovery/types";
import {
  createInterviewRound,
  deleteInterviewRound,
  listInterviewRounds,
  updateInterviewRound,
} from "./api";
import {
  INTERVIEW_OUTCOMES,
  INTERVIEW_OUTCOME_LABELS,
  INTERVIEW_ROUND_TYPES,
  INTERVIEW_ROUND_TYPE_LABELS,
  type ApplicationRecord,
  type InterviewOutcome,
  type InterviewRoundRecord,
  type InterviewRoundType,
} from "./types";

export interface InterviewPanelProps {
  applicationId: string;
  onApplicationChanged?: (application: ApplicationRecord | null) => void;
}

function outcomeTone(
  outcome: InterviewOutcome
): "accent" | "danger" | "warning" | "neutral" {
  switch (outcome) {
    case "passed":
      return "accent";
    case "failed":
      return "danger";
    case "scheduled":
      return "warning";
    default:
      return "neutral";
  }
}

function emptyForm() {
  return {
    roundType: "technical" as InterviewRoundType,
    scheduledAt: "",
    durationMinutes: "60",
    interviewer: "",
    location: "",
    notes: "",
  };
}

export function InterviewPanel({
  applicationId,
  onApplicationChanged,
}: InterviewPanelProps) {
  const { toast } = useToast();
  const [rounds, setRounds] = React.useState<InterviewRoundRecord[]>([]);
  const [loadedAppId, setLoadedAppId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const loading = loadedAppId !== applicationId && error === null;
  const [formOpen, setFormOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [updatingId, setUpdatingId] = React.useState<string | null>(null);
  const [form, setForm] = React.useState(emptyForm);

  React.useEffect(() => {
    let active = true;
    // Reset local state after the commit so switching applications never shows
    // the previous application's rounds or form.
    queueMicrotask(() => {
      if (!active) return;
      setRounds([]);
      setLoadedAppId(null);
      setForm(emptyForm());
      setFormOpen(false);
      setError(null);
    });
    void listInterviewRounds(applicationId)
      .then((items) => {
        if (!active) return;
        setRounds(items);
        setError(null);
        setLoadedAppId(applicationId);
      })
      .catch((err) => {
        if (!active) return;
        setRounds([]);
        setError(
          err instanceof Error ? err.message : "Failed to load interview rounds."
        );
      });
    return () => {
      active = false;
    };
  }, [applicationId]);

  const nextInterview = React.useMemo(() => {
    return (
      rounds
        .filter((round) => round.outcome === "scheduled" && round.scheduledAt)
        .sort(
          (a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!)
        )[0] ?? null
    );
  }, [rounds]);

  const handleCreate = async () => {
    if (!form.scheduledAt.trim() && !form.roundType) {
      setError("Choose an interview type or date before saving.");
      return;
    }
    const duration = form.durationMinutes.trim()
      ? Number.parseInt(form.durationMinutes, 10)
      : 60;
    if (!Number.isFinite(duration) || duration < 1 || duration > 480) {
      setError("Duration must be between 1 and 480 minutes.");
      return;
    }
    let scheduledAt: string | null = null;
    if (form.scheduledAt.trim()) {
      const parsed = new Date(form.scheduledAt);
      if (!Number.isFinite(parsed.getTime())) {
        setError("Interview date/time is invalid.");
        return;
      }
      scheduledAt = parsed.toISOString();
    }

    setSaving(true);
    setError(null);
    try {
      const { interview, application } = await createInterviewRound(
        applicationId,
        {
          roundType: form.roundType,
          scheduledAt,
          durationMinutes: duration,
          interviewer: form.interviewer.trim() || null,
          location: form.location.trim() || null,
          notes: form.notes.trim() || null,
        }
      );
      setRounds((prev) =>
        [...prev, interview].sort((a, b) => a.roundNumber - b.roundNumber)
      );
      setForm(emptyForm());
      setFormOpen(false);
      onApplicationChanged?.(application);
      toast({
        title: `Interview round ${interview.roundNumber} added`,
        tone: "accent",
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to add interview round."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleOutcomeChange = async (
    round: InterviewRoundRecord,
    outcome: InterviewOutcome
  ) => {
    if (outcome === round.outcome) return;
    setUpdatingId(round.id);
    try {
      const updated = await updateInterviewRound(applicationId, round.id, {
        outcome,
      });
      setRounds((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      toast({
        title: `Round ${updated.roundNumber} marked ${INTERVIEW_OUTCOME_LABELS[updated.outcome]}`,
        tone: "accent",
      });
    } catch (err) {
      toast({
        title: "Could not update interview outcome",
        description: err instanceof Error ? err.message : "Update failed.",
        tone: "danger",
      });
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDelete = async (round: InterviewRoundRecord) => {
    if (
      !window.confirm(
        `Delete interview round ${round.roundNumber}? This cannot be undone.`
      )
    ) {
      return;
    }
    setDeletingId(round.id);
    try {
      await deleteInterviewRound(applicationId, round.id);
      setRounds((prev) => prev.filter((item) => item.id !== round.id));
      toast({ title: "Interview round deleted", tone: "accent" });
    } catch (err) {
      toast({
        title: "Could not delete interview round",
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
            <CalendarClock className="h-4 w-4 text-[#416653]" aria-hidden="true" />
            <h4 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Interview timeline
            </h4>
            <Badge tone="neutral" className="font-data text-[11px]">
              {rounds.length} round{rounds.length === 1 ? "" : "s"}
            </Badge>
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            {nextInterview
              ? `Next interview: ${INTERVIEW_ROUND_TYPE_LABELS[nextInterview.roundType]} · ${formatDateTime(nextInterview.scheduledAt!)}`
              : "No upcoming interview scheduled."}
          </p>
        </div>
        <Button
          variant={formOpen ? "secondary" : "primary"}
          size="sm"
          onClick={() => setFormOpen((prev) => !prev)}
        >
          <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{formOpen ? "Close form" : "Add round"}</span>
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
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Round type
              </label>
              <Select
                value={form.roundType}
                onValueChange={(value) =>
                  setForm((prev) => ({
                    ...prev,
                    roundType: value as InterviewRoundType,
                  }))
                }
              >
                <SelectTrigger className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INTERVIEW_ROUND_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {INTERVIEW_ROUND_TYPE_LABELS[type]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Date &amp; time
              </label>
              <Input
                type="datetime-local"
                value={form.scheduledAt}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, scheduledAt: e.target.value }))
                }
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Duration (minutes)
              </label>
              <Input
                type="number"
                min={1}
                max={480}
                value={form.durationMinutes}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    durationMinutes: e.target.value,
                  }))
                }
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Interviewer
              </label>
              <Input
                value={form.interviewer}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, interviewer: e.target.value }))
                }
                placeholder="Name or panel"
                className="h-8 text-[12px]"
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                Location / link
              </label>
              <Input
                value={form.location}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, location: e.target.value }))
                }
                placeholder="Video call link, office, phone..."
                className="h-8 text-[12px]"
              />
            </div>
          </div>
          <Textarea
            value={form.notes}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, notes: e.target.value }))
            }
            placeholder="Preparation notes, topics, thank-you follow-up..."
            rows={2}
            className="min-h-[56px] text-[12px]"
          />
          <div className="flex justify-end">
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              onClick={() => void handleCreate()}
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Save round
            </Button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <Skeleton className="h-14 w-full rounded-[6px]" />
      ) : rounds.length === 0 ? (
        <p className="rounded-[6px] border border-dashed border-[var(--border)] bg-[var(--surface-raised)] p-3 text-[12px] text-[var(--text-secondary)]">
          No interview rounds yet. Add the recruiter screen once it is booked;
          adding a round moves an applied application into Interviewing.
        </p>
      ) : (
        <div className="space-y-2">
          {rounds.map((round) => {
            const isUpdating = updatingId === round.id;
            const isNext = nextInterview?.id === round.id;
            return (
              <div
                key={round.id}
                className={cn(
                  "flex flex-wrap items-start justify-between gap-2 rounded-[6px] border px-3 py-2",
                  isNext
                    ? "border-[#C4D6CA] bg-[var(--accent-soft)]/40"
                    : "border-[var(--border)] bg-[var(--surface-raised)]"
                )}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-data text-[11px] font-semibold text-[var(--text-tertiary)]">
                      R{round.roundNumber}
                    </span>
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">
                      {INTERVIEW_ROUND_TYPE_LABELS[round.roundType]}
                    </span>
                    <Badge tone={outcomeTone(round.outcome)}>
                      {INTERVIEW_OUTCOME_LABELS[round.outcome]}
                    </Badge>
                    {isNext ? <Badge tone="accent">Next up</Badge> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--text-secondary)]">
                    <span>
                      {round.scheduledAt
                        ? formatDateTime(round.scheduledAt)
                        : "Date not set"}
                    </span>
                    {round.durationMinutes ? (
                      <span>{round.durationMinutes} min</span>
                    ) : null}
                    {round.interviewer ? (
                      <span>with {round.interviewer}</span>
                    ) : null}
                    {round.location ? <span>{round.location}</span> : null}
                  </div>
                  {round.notes ? (
                    <p className="whitespace-pre-wrap text-[12px] text-[var(--text-secondary)]">
                      {round.notes}
                    </p>
                  ) : null}
                  {round.completedAt ? (
                    <p className="font-data text-[11px] text-[var(--text-tertiary)]">
                      Completed {formatShortDate(round.completedAt)}
                    </p>
                  ) : null}
                </div>

                <div className="flex items-center gap-1.5">
                  <Select
                    value={round.outcome}
                    onValueChange={(value) =>
                      void handleOutcomeChange(round, value as InterviewOutcome)
                    }
                    disabled={isUpdating}
                  >
                    <SelectTrigger className="h-7 w-[128px] text-[11px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {INTERVIEW_OUTCOMES.map((outcome) => (
                        <SelectItem key={outcome} value={outcome}>
                          {INTERVIEW_OUTCOME_LABELS[outcome]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-[11px]"
                    loading={deletingId === round.id}
                    disabled={isUpdating}
                    onClick={() => void handleDelete(round)}
                    aria-label={`Delete interview round ${round.roundNumber}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

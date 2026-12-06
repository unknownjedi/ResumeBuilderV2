"use client";

import * as React from "react";
import {
  BookOpen,
  Check,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { formatShortDate } from "@/features/job-discovery/types";
import {
  applyAnswerBankEntry,
  deleteAnswerBankEntry,
  listAnswerBankEntries,
  saveAnswerToAnswerBank,
  updateAnswerBankEntry,
} from "./api";
import type {
  AnswerBankEntryRecord,
  ApplicationAnswerRecord,
} from "./types";

export interface AnswerBankPanelProps {
  answers: ApplicationAnswerRecord[];
  onAnswersUpdated: (answers: ApplicationAnswerRecord[]) => void;
}

function splitTags(raw: string): string[] {
  return raw
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function AnswerBankPanel({
  answers,
  onAnswersUpdated,
}: AnswerBankPanelProps) {
  const { toast } = useToast();
  const [entries, setEntries] = React.useState<AnswerBankEntryRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState("");
  const [selectedAnswerId, setSelectedAnswerId] = React.useState<string>(
    answers[0]?.id ?? ""
  );
  const [savingCurrent, setSavingCurrent] = React.useState(false);
  const [insertingEntryId, setInsertingEntryId] = React.useState<string | null>(
    null
  );
  const [deletingEntryId, setDeletingEntryId] = React.useState<string | null>(
    null
  );
  const [editingEntryId, setEditingEntryId] = React.useState<string | null>(
    null
  );
  const [editDraft, setEditDraft] = React.useState({ answerText: "", tags: "" });
  const [savingEdit, setSavingEdit] = React.useState(false);

  const effectiveAnswerId = answers.some(
    (answer) => answer.id === selectedAnswerId
  )
    ? selectedAnswerId
    : (answers[0]?.id ?? "");

  const loadEntries = React.useCallback(async (search: string) => {
    setLoading(true);
    try {
      const items = await listAnswerBankEntries({ query: search || undefined });
      setEntries(items);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load answer bank."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void listAnswerBankEntries({ query: query.trim() || undefined })
        .then((items) => {
          if (!active) return;
          setEntries(items);
          setError(null);
        })
        .catch((err) => {
          if (!active) return;
          setError(
            err instanceof Error ? err.message : "Failed to load answer bank."
          );
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);

  const selectedAnswer =
    answers.find((answer) => answer.id === effectiveAnswerId) ?? null;

  const handleSaveCurrent = async () => {
    if (!selectedAnswer) {
      toast({ title: "Select an answer to save first", tone: "warning" });
      return;
    }
    if (!selectedAnswer.answerText.trim()) {
      toast({
        title: "Answer is empty",
        description: "Write an answer before saving it to the bank.",
        tone: "warning",
      });
      return;
    }
    setSavingCurrent(true);
    try {
      const { entry, created } = await saveAnswerToAnswerBank({
        applicationAnswerId: selectedAnswer.id,
      });
      setEntries((prev) => {
        const exists = prev.some((item) => item.id === entry.id);
        return exists
          ? prev.map((item) => (item.id === entry.id ? entry : item))
          : [entry, ...prev];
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
      setSavingCurrent(false);
    }
  };

  const handleInsert = async (entry: AnswerBankEntryRecord) => {
    if (!selectedAnswer) {
      toast({ title: "Select an answer to insert into", tone: "warning" });
      return;
    }
    if (
      selectedAnswer.answerText.trim() &&
      selectedAnswer.answerText.trim() !== entry.answerText.trim() &&
      !window.confirm(
        "Replace the current answer text with this answer bank entry?"
      )
    ) {
      return;
    }
    setInsertingEntryId(entry.id);
    try {
      const result = await applyAnswerBankEntry(entry.id, selectedAnswer.id);
      onAnswersUpdated(
        answers.map((answer) =>
          answer.id === result.answer.id ? result.answer : answer
        )
      );
      setEntries((prev) =>
        prev.map((item) => (item.id === result.entry.id ? result.entry : item))
      );
      toast({ title: "Answer inserted", tone: "accent" });
    } catch (err) {
      toast({
        title: "Could not insert answer",
        description: err instanceof Error ? err.message : "Insert failed.",
        tone: "danger",
      });
    } finally {
      setInsertingEntryId(null);
    }
  };

  const handleDelete = async (entry: AnswerBankEntryRecord) => {
    if (!window.confirm("Delete this answer bank entry?")) return;
    setDeletingEntryId(entry.id);
    try {
      await deleteAnswerBankEntry(entry.id);
      setEntries((prev) => prev.filter((item) => item.id !== entry.id));
      if (editingEntryId === entry.id) setEditingEntryId(null);
      toast({ title: "Answer bank entry deleted", tone: "accent" });
    } catch (err) {
      toast({
        title: "Could not delete answer bank entry",
        description: err instanceof Error ? err.message : "Delete failed.",
        tone: "danger",
      });
    } finally {
      setDeletingEntryId(null);
    }
  };

  const beginEdit = (entry: AnswerBankEntryRecord) => {
    setEditingEntryId(entry.id);
    setEditDraft({
      answerText: entry.answerText,
      tags: entry.tags.join(", "),
    });
  };

  const handleSaveEdit = async (entry: AnswerBankEntryRecord) => {
    if (!editDraft.answerText.trim()) {
      toast({ title: "Answer text cannot be empty", tone: "warning" });
      return;
    }
    setSavingEdit(true);
    try {
      const updated = await updateAnswerBankEntry(entry.id, {
        answerText: editDraft.answerText.trim(),
        tags: splitTags(editDraft.tags),
      });
      setEntries((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      setEditingEntryId(null);
      toast({ title: "Answer bank entry updated", tone: "accent" });
    } catch (err) {
      toast({
        title: "Could not update answer bank entry",
        description: err instanceof Error ? err.message : "Update failed.",
        tone: "danger",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <section className="space-y-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <BookOpen className="h-4 w-4 text-[#416653]" aria-hidden="true" />
            <h4 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Answer bank
            </h4>
            <Badge tone="neutral" className="font-data text-[11px]">
              {entries.length}
            </Badge>
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            Reuse proven answers across applications. Saving the same question
            again updates the existing entry instead of duplicating it.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void loadEntries(query)}
          disabled={loading}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </Button>
      </div>

      <div className="grid gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] p-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Select
          value={effectiveAnswerId || "__none__"}
          onValueChange={(value) =>
            setSelectedAnswerId(value === "__none__" ? "" : value)
          }
        >
          <SelectTrigger className="h-8 text-[12px]">
            <SelectValue placeholder="Select a current answer" />
          </SelectTrigger>
          <SelectContent>
            {answers.length === 0 ? (
              <SelectItem value="__none__" disabled>
                No application answers yet
              </SelectItem>
            ) : (
              answers.map((answer) => (
                <SelectItem key={answer.id} value={answer.id}>
                  {answer.promptText.length > 70
                    ? `${answer.promptText.slice(0, 70)}…`
                    : answer.promptText}
                </SelectItem>
              ))
            )}
          </SelectContent>
        </Select>
        <Button
          variant="primary"
          size="sm"
          loading={savingCurrent}
          disabled={!selectedAnswer || !selectedAnswer.answerText.trim()}
          onClick={() => void handleSaveCurrent()}
        >
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          Save current answer
        </Button>
      </div>

      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-tertiary)]"
          aria-hidden="true"
        />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search saved questions, answers, or tags..."
          className="h-8 pl-8 text-[12px]"
        />
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-[6px] border border-[#E4B8B4] bg-[#F8EAE8] px-3 py-2 text-[12px] text-[var(--danger)]"
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <Skeleton className="h-16 w-full rounded-[6px]" />
      ) : entries.length === 0 ? (
        <p className="rounded-[6px] border border-dashed border-[var(--border)] bg-[var(--surface-raised)] p-3 text-[12px] text-[var(--text-secondary)]">
          {query.trim()
            ? "No saved answers match that search."
            : "The answer bank is empty. Select a filled answer above and save it to start building your library."}
        </p>
      ) : (
        <div className="space-y-2">
          {entries.map((entry) => {
            const isEditing = editingEntryId === entry.id;
            const canInsert = Boolean(selectedAnswer);
            return (
              <div
                key={entry.id}
                className="space-y-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-[var(--text-primary)]">
                      {entry.question}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {entry.tags.map((tag) => (
                        <Badge key={tag} tone="neutral" className="text-[10px]">
                          {tag}
                        </Badge>
                      ))}
                      <span className="font-data text-[11px] text-[var(--text-tertiary)]">
                        used {entry.timesUsed}×
                        {entry.lastUsedAt
                          ? ` · last ${formatShortDate(entry.lastUsedAt)}`
                          : ""}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      loading={insertingEntryId === entry.id}
                      disabled={!canInsert}
                      onClick={() => void handleInsert(entry)}
                    >
                      Use answer
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-1.5"
                      onClick={() =>
                        isEditing ? setEditingEntryId(null) : beginEdit(entry)
                      }
                      aria-label="Edit answer bank entry"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-1.5"
                      loading={deletingEntryId === entry.id}
                      onClick={() => void handleDelete(entry)}
                      aria-label="Delete answer bank entry"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-1.5">
                    <Textarea
                      value={editDraft.answerText}
                      onChange={(e) =>
                        setEditDraft((prev) => ({
                          ...prev,
                          answerText: e.target.value,
                        }))
                      }
                      rows={3}
                      className="min-h-[72px] text-[12px]"
                    />
                    <Input
                      value={editDraft.tags}
                      onChange={(e) =>
                        setEditDraft((prev) => ({
                          ...prev,
                          tags: e.target.value,
                        }))
                      }
                      placeholder="Tags, comma separated"
                      className="h-7 text-[11px]"
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => setEditingEntryId(null)}
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                        Cancel
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        loading={savingEdit}
                        onClick={() => void handleSaveEdit(entry)}
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="line-clamp-3 whitespace-pre-wrap text-[12px] text-[var(--text-secondary)]">
                    {entry.answerText}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

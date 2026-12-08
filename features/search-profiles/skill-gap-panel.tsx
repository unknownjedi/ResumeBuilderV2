"use client";

import * as React from "react";
import { RefreshCw, Sparkles, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getSkillGap } from "./api";
import type { SkillGapReport } from "./types";

export interface SkillGapPanelProps {
  profileId: string;
}

function sourceNote(report: SkillGapReport): string {
  switch (report.jobSource) {
    case "match_runs":
      return "Based on analyzed open jobs already matched to this profile.";
    case "title_fallback":
      return "Few analyzed matches, so open jobs matching your target titles were included.";
    case "mixed":
      return "Combines analyzed matches with open jobs matching your target titles.";
    case "empty":
      return "No open jobs match this profile yet. Run a discovery scan or import a job to populate the gap report.";
  }
}

/**
 * Market skill-gap panel for a search profile. Aggregates job requirements
 * across eligible open jobs and separates skills the candidate already covers
 * from unmet, frequently requested skills.
 */
export function SkillGapPanel({ profileId }: SkillGapPanelProps) {
  const [report, setReport] = React.useState<SkillGapReport | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await getSkillGap(profileId));
    } catch (err) {
      setReport(null);
      setError(
        err instanceof Error ? err.message : "Could not load the skill gap report."
      );
    } finally {
      setLoading(false);
    }
  }, [profileId]);

  React.useEffect(() => {
    let active = true;
    getSkillGap(profileId)
      .then((next) => {
        if (active) {
          setReport(next);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setReport(null);
          setError(
            err instanceof Error
              ? err.message
              : "Could not load the skill gap report."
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

  const maxGapScore = report
    ? Math.max(1, ...report.gaps.slice(0, 8).map((gap) => gap.weightedScore))
    : 1;
  const topGaps = report ? report.gaps.slice(0, 8) : [];

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
            <TrendingUp className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            Skill gap from matching jobs
          </h4>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
            What the jobs you are targeting ask for, and which requested skills
            are not yet covered by your profile or search skills.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          onClick={() => void load()}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Recalculate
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

      {loading && !report ? (
        <Skeleton className="h-48 w-full" />
      ) : report ? (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
              <p className="text-[11px] font-medium tracking-wide text-[var(--text-tertiary)] uppercase">
                Jobs considered
              </p>
              <p className="font-data text-[20px] font-semibold text-[var(--text-primary)]">
                {report.totalJobsConsidered}
              </p>
            </div>
            <div className="rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
              <p className="text-[11px] font-medium tracking-wide text-[var(--text-tertiary)] uppercase">
                Covered skills
              </p>
              <p className="font-data text-[20px] font-semibold text-[var(--accent)]">
                {report.coveredSkills.length}
              </p>
            </div>
            <div className="rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
              <p className="text-[11px] font-medium tracking-wide text-[var(--text-tertiary)] uppercase">
                Open gaps
              </p>
              <p className="font-data text-[20px] font-semibold text-[var(--warning)]">
                {report.gaps.length}
              </p>
            </div>
          </div>

          <p className="text-[12px] text-[var(--text-tertiary)]">{sourceNote(report)}</p>

          {topGaps.length > 0 ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h5 className="text-[13px] font-semibold text-[var(--text-primary)]">
                  Top unmet skills
                </h5>
                <Badge tone="warning">learn next</Badge>
              </div>
              <ul className="space-y-2">
                {topGaps.map((gap) => (
                  <li
                    key={gap.skill}
                    className="rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {gap.display}
                      </span>
                      <span className="font-data text-[12px] text-[var(--text-secondary)]">
                        {gap.count} mention{gap.count === 1 ? "" : "s"} ·{" "}
                        {Math.round(gap.frequency * 100)}%
                      </span>
                    </div>
                    <div
                      className="mt-1.5 h-1.5 w-full overflow-hidden rounded-[2px] bg-[var(--surface-muted)]"
                      role="img"
                      aria-label={`${gap.display} weighted demand`}
                    >
                      <span
                        className="block h-full bg-[var(--warning)]"
                        style={{
                          width: `${Math.max(
                            6,
                            Math.round((gap.weightedScore / maxGapScore) * 100)
                          )}%`,
                        }}
                      />
                    </div>
                    {gap.sampleJobTitles.length > 0 ? (
                      <p className="mt-1 truncate text-[11px] text-[var(--text-tertiary)]">
                        Sample roles: {gap.sampleJobTitles.join(" · ")}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : report.totalJobsConsidered > 0 ? (
            <p className="rounded-[6px] border border-dashed border-[var(--border)] px-3 py-4 text-[12px] text-[var(--text-secondary)]">
              No unmet skills detected across the {report.totalJobsConsidered}{" "}
              matching job{report.totalJobsConsidered === 1 ? "" : "s"}. Nice.
            </p>
          ) : null}

          {report.learnNext.length > 0 ? (
            <div className="rounded-[6px] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
              <h5 className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                Learn-next ranking
              </h5>
              <ol className="mt-1.5 space-y-1">
                {report.learnNext.map((item) => (
                  <li key={item.skill} className="text-[12px] text-[var(--text-secondary)]">
                    <span className="font-data font-semibold text-[var(--text-primary)]">
                      {item.rank}.
                    </span>{" "}
                    <span className="font-medium text-[var(--text-primary)]">
                      {item.display}
                    </span>{" "}
                    — {item.reason}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {report.coveredSkills.length > 0 ? (
            <div className="space-y-1.5">
              <h5 className="text-[12px] font-semibold text-[var(--text-primary)]">
                Covered skills in demand
              </h5>
              <div className="flex flex-wrap gap-1.5">
                {report.coveredSkills.slice(0, 16).map((skill) => (
                  <span
                    key={skill.skill}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-[#C4D6CA] bg-[var(--accent-soft)] px-2 py-0.5 text-[12px] text-[var(--accent)]"
                  >
                    {skill.display}
                    <span className="font-data text-[11px] opacity-80">
                      {skill.count}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

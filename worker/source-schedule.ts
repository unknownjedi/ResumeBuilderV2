import type { SourceType } from "../server/db/schema/jobs";

/**
 * Canonical list of job source types the always-on worker scheduler may refresh
 * in the background. Kept in one place so Overview's "next scheduled scan"
 * estimate (server/services/overview.ts) and the worker scheduler cannot drift.
 *
 * Mirrors the fetchable source types: every connector-backed type except
 * `manual` and `gmail` (import-only integrations that are never remotely fetched).
 */
export const SCHEDULABLE_SOURCE_TYPES: readonly SourceType[] = [
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "workday",
  "workable",
  "bamboohr",
  "breezy",
  "phenom",
  "scrape_recipe",
  "generic_career_page",
  "rss_feed",
  "json_feed",
  "adzuna",
];

const SCHEDULABLE_SOURCE_TYPE_SET = new Set<string>(SCHEDULABLE_SOURCE_TYPES);

/**
 * Returns true when a source type is refreshed by the background scheduler.
 */
export function isSchedulableSourceType(sourceType: string): boolean {
  return SCHEDULABLE_SOURCE_TYPE_SET.has(sourceType);
}

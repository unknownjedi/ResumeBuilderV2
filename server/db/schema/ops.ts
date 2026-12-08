import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { applications } from "./applications";
import { jobSources, searchProfiles, SALARY_PERIODS, WORKPLACE_TYPES } from "./jobs";

// ---------------------------------------------------------------------------
// Interview pipeline
// ---------------------------------------------------------------------------

export const INTERVIEW_ROUND_TYPES = [
  "recruiter_screen",
  "phone_screen",
  "technical",
  "coding",
  "system_design",
  "behavioral",
  "hiring_manager",
  "onsite",
  "final",
  "other",
] as const;
export type InterviewRoundType = (typeof INTERVIEW_ROUND_TYPES)[number];

export const INTERVIEW_OUTCOMES = [
  "scheduled",
  "completed",
  "passed",
  "failed",
  "cancelled",
  "no_show",
] as const;
export type InterviewOutcome = (typeof INTERVIEW_OUTCOMES)[number];

export const interviewRounds = sqliteTable(
  "interview_rounds",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    roundNumber: integer("round_number").notNull().default(1),
    roundType: text("round_type", { enum: INTERVIEW_ROUND_TYPES })
      .notNull()
      .default("technical"),
    scheduledAt: text("scheduled_at"),
    durationMinutes: integer("duration_minutes"),
    interviewer: text("interviewer"),
    location: text("location"),
    notes: text("notes"),
    outcome: text("outcome", { enum: INTERVIEW_OUTCOMES })
      .notNull()
      .default("scheduled"),
    completedAt: text("completed_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("interview_rounds_app_idx").on(t.applicationId),
    index("interview_rounds_scheduled_idx").on(t.scheduledAt),
  ]
);

// ---------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------

export const OFFER_STATUSES = [
  "received",
  "negotiating",
  "accepted",
  "declined",
  "expired",
] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const applicationOffers = sqliteTable(
  "application_offers",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    status: text("status", { enum: OFFER_STATUSES })
      .notNull()
      .default("received"),
    baseAmount: real("base_amount"),
    bonusAmount: real("bonus_amount"),
    equityAmount: real("equity_amount"),
    equityVesting: text("equity_vesting"),
    currency: text("currency"),
    period: text("period", { enum: SALARY_PERIODS }),
    location: text("location"),
    workplaceType: text("workplace_type", { enum: WORKPLACE_TYPES }),
    startDate: text("start_date"),
    decisionDeadline: text("decision_deadline"),
    notes: text("notes"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("application_offers_app_idx").on(t.applicationId),
    index("application_offers_status_idx").on(t.status),
  ]
);

// ---------------------------------------------------------------------------
// Answer bank (reusable application answers)
// ---------------------------------------------------------------------------

export const answerBankEntries = sqliteTable(
  "answer_bank_entries",
  {
    id: text("id").primaryKey(),
    question: text("question").notNull(),
    normalizedQuestion: text("normalized_question").notNull(),
    answerText: text("answer_text").notNull(),
    tagsJson: text("tags_json").notNull().default("[]"),
    sourceApplicationId: text("source_application_id").references(
      () => applications.id,
      { onDelete: "set null" }
    ),
    timesUsed: integer("times_used").notNull().default(0),
    lastUsedAt: text("last_used_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("answer_bank_normalized_idx").on(t.normalizedQuestion),
    index("answer_bank_updated_idx").on(t.updatedAt),
  ]
);

// ---------------------------------------------------------------------------
// Search-profile exclusions ("never show me these") + remembered mismatches
// ---------------------------------------------------------------------------

export const EXCLUSION_KINDS = [
  "title",
  "keyword",
  "company",
  "location",
  "source",
  "language",
] as const;
export type ExclusionKind = (typeof EXCLUSION_KINDS)[number];

export const searchProfileExclusions = sqliteTable(
  "search_profile_exclusions",
  {
    id: text("id").primaryKey(),
    searchProfileId: text("search_profile_id")
      .notNull()
      .references(() => searchProfiles.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: EXCLUSION_KINDS }).notNull(),
    value: text("value").notNull(),
    normalizedValue: text("normalized_value").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("search_profile_exclusions_profile_kind_value_uidx").on(
      t.searchProfileId,
      t.kind,
      t.normalizedValue
    ),
    index("search_profile_exclusions_profile_idx").on(t.searchProfileId),
  ]
);

// ---------------------------------------------------------------------------
// Company watchlist (target companies -> auto-resolved ATS board)
// ---------------------------------------------------------------------------

export const WATCHLIST_STATUSES = ["pending", "resolved", "failed"] as const;
export type WatchlistStatus = (typeof WATCHLIST_STATUSES)[number];

export const companyWatchlist = sqliteTable(
  "company_watchlist",
  {
    id: text("id").primaryKey(),
    companyName: text("company_name").notNull(),
    normalizedCompanyName: text("normalized_company_name").notNull(),
    website: text("website"),
    scheduleId: text("schedule_id"),
    sourceId: text("source_id").references(() => jobSources.id, {
      onDelete: "set null",
    }),
    status: text("status", { enum: WATCHLIST_STATUSES })
      .notNull()
      .default("pending"),
    autoScan: integer("auto_scan", { mode: "boolean" }).notNull().default(true),
    notes: text("notes"),
    lastResolvedAt: text("last_resolved_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("company_watchlist_normalized_uidx").on(
      t.normalizedCompanyName
    ),
    index("company_watchlist_status_idx").on(t.status),
  ]
);

// ---------------------------------------------------------------------------
// Notifications / digest
// ---------------------------------------------------------------------------

export const NOTIFICATION_KINDS = [
  "new_job_match",
  "due_followup",
  "stale_application",
  "interview_scheduled",
  "offer_deadline",
  "source_failure",
  "digest",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFICATION_SEVERITIES = ["info", "action", "warning"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: NOTIFICATION_KINDS }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    severity: text("severity", { enum: NOTIFICATION_SEVERITIES })
      .notNull()
      .default("info"),
    resourceType: text("resource_type"),
    resourceId: text("resource_id"),
    dedupeKey: text("dedupe_key").notNull(),
    readAt: text("read_at"),
    dismissedAt: text("dismissed_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("notifications_dedupe_uidx").on(t.dedupeKey),
    index("notifications_read_idx").on(t.readAt),
    index("notifications_created_idx").on(t.createdAt),
  ]
);

/**
 * Read/dismiss state that must survive pruning of the notification row itself.
 * Retention deletes old read notifications; the refresh job re-creates still
 * applicable alerts from live data, so without this side table they would come
 * back as unread (BUG-177). Rows are removed when the condition is retracted.
 */
export const notificationReceipts = sqliteTable(
  "notification_receipts",
  {
    dedupeKey: text("dedupe_key").primaryKey(),
    readAt: text("read_at"),
    dismissedAt: text("dismissed_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("notification_receipts_updated_idx").on(t.updatedAt)]
);

// ---------------------------------------------------------------------------
// Local integration credentials (e.g. Adzuna app id/key)
// ---------------------------------------------------------------------------

export const integrationCredentials = sqliteTable("integration_credentials", {
  id: text("id").primaryKey(),
  configJson: text("config_json").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

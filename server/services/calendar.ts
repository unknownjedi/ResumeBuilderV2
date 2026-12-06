import { and, eq, isNull } from "drizzle-orm";
import { getDb, type AppDatabase } from "../db/client";
import { applicationFollowups, applications } from "../db/schema/applications";
import { jobs } from "../db/schema/jobs";
import { applicationOffers, interviewRounds } from "../db/schema/ops";
import { ApplicationServiceError } from "./applications";
import {
  INTERVIEW_OUTCOME_LABELS,
  INTERVIEW_ROUND_TYPE_LABELS,
} from "./interviews";
import {
  annualizedOfferTotal,
  OFFER_STATUS_LABELS,
} from "./offers";

export const CALENDAR_CONTENT_TYPE = "text/calendar; charset=utf-8";

export interface CalendarEvent {
  uid: string;
  start: Date;
  durationMinutes: number;
  allDay: boolean;
  summary: string;
  description: string | null;
  location: string | null;
}

export interface BuildCalendarOptions {
  applicationId?: string | null;
  db?: AppDatabase;
  now?: Date;
}

interface CalendarApplicationRow {
  id: string;
  status: string;
  jobTitle: string;
  companyName: string;
}

const DEFAULT_INTERVIEW_DURATION_MINUTES = 60;
const FOLLOW_UP_DURATION_MINUTES = 30;

/**
 * Escapes text per RFC 5545 §3.3.11. Backslashes must be escaped before the
 * other separators, and CR/LF collapse into the literal `\n` sequence.
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/**
 * Folds a content line to at most 75 octets excluding CRLF. Continuation lines
 * begin with a single space, which is counted in the octet budget, and
 * multi-byte UTF-8 sequences are never split.
 */
export function foldIcsLine(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;

  const chunks: string[] = [];
  let offset = 0;
  let budget = 75;
  while (offset < bytes.length) {
    let end = Math.min(offset + budget, bytes.length);
    // Back off to the start of a UTF-8 sequence so we never split a code point.
    while (end > offset && end < bytes.length && (bytes[end] & 0xc0) === 0x80) {
      end -= 1;
    }
    const chunk = bytes.subarray(offset, end).toString("utf8");
    chunks.push(chunks.length === 0 ? chunk : ` ${chunk}`);
    offset = end;
    budget = 74;
  }
  return chunks.join("\r\n");
}

function formatUtcTimestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

function parseIsoDateOnly(value: string): Date | null {
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (match) {
    const date = new Date(
      Date.UTC(
        Number.parseInt(match[1], 10),
        Number.parseInt(match[2], 10) - 1,
        Number.parseInt(match[3], 10)
      )
    );
    return Number.isFinite(date.getTime()) ? date : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

function formatDateOnlyUtc(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

function formatDateProperty(name: string, date: Date): string {
  return `${name};VALUE=DATE:${formatDateOnlyUtc(date)}`;
}

function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

function buildDescription(lines: Array<string | null | undefined>): string | null {
  const filtered = lines
    .map((line) => line?.trim() ?? "")
    .filter((line) => line.length > 0);
  return filtered.length > 0 ? filtered.join("\n") : null;
}

function loadApplications(
  db: AppDatabase,
  applicationId?: string | null
): CalendarApplicationRow[] {
  const rows = db
    .select({
      id: applications.id,
      status: applications.status,
      jobTitle: jobs.title,
      companyName: jobs.companyName,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId));

  if (applicationId) {
    const row = rows.where(eq(applications.id, applicationId)).get();
    if (!row) {
      throw new ApplicationServiceError(
        "APPLICATION_NOT_FOUND",
        404,
        `Application not found: ${applicationId}`
      );
    }
    return [row];
  }

  // Archived applications stay out of the global calendar feed.
  return rows.all().filter((row) => row.status !== "archived");
}

function collectCalendarEvents(
  db: AppDatabase,
  appRows: CalendarApplicationRow[],
  applicationId?: string | null
): CalendarEvent[] {
  const appById = new Map(appRows.map((row) => [row.id, row]));
  const events: CalendarEvent[] = [];

  const interviewRows = applicationId
    ? db
        .select()
        .from(interviewRounds)
        .where(eq(interviewRounds.applicationId, applicationId))
        .all()
    : db.select().from(interviewRounds).all();

  for (const round of interviewRows) {
    if (!round.scheduledAt) continue;
    if (round.outcome === "cancelled" || round.outcome === "no_show") continue;
    const app = appById.get(round.applicationId);
    if (!app) continue;
    const start = new Date(round.scheduledAt);
    if (!Number.isFinite(start.getTime())) continue;
    const duration =
      typeof round.durationMinutes === "number" &&
      round.durationMinutes >= 1 &&
      round.durationMinutes <= 480
        ? round.durationMinutes
        : DEFAULT_INTERVIEW_DURATION_MINUTES;

    events.push({
      uid: `interview-${round.id}@personal-job-copilot.local`,
      start,
      durationMinutes: duration,
      allDay: false,
      summary: `Interview: ${INTERVIEW_ROUND_TYPE_LABELS[round.roundType]} — ${app.companyName}`,
      description: buildDescription([
        `Role: ${app.jobTitle}`,
        `Round ${round.roundNumber} · ${INTERVIEW_OUTCOME_LABELS[round.outcome]}`,
        round.interviewer ? `Interviewer: ${round.interviewer}` : null,
        round.location ? `Location: ${round.location}` : null,
        round.notes,
      ]),
      location: round.location,
    });
  }

  const offerRows = applicationId
    ? db
        .select()
        .from(applicationOffers)
        .where(eq(applicationOffers.applicationId, applicationId))
        .all()
    : db.select().from(applicationOffers).all();

  for (const offer of offerRows) {
    if (!offer.decisionDeadline) continue;
    const app = appById.get(offer.applicationId);
    if (!app) continue;
    const start = parseIsoDateOnly(offer.decisionDeadline);
    if (!start) continue;
    const total = annualizedOfferTotal(offer);
    events.push({
      uid: `offer-deadline-${offer.id}@personal-job-copilot.local`,
      start,
      durationMinutes: 0,
      allDay: true,
      summary: `Offer decision deadline: ${app.companyName}`,
      description: buildDescription([
        `Role: ${app.jobTitle}`,
        `Offer status: ${OFFER_STATUS_LABELS[offer.status]}`,
        total !== null
          ? `Annualized offer: ${Math.round(total).toLocaleString("en-US")}${
              offer.currency ? ` ${offer.currency}` : ""
            }`
          : null,
        offer.notes,
      ]),
      location: offer.location,
    });
  }

  const followupRows = db
    .select()
    .from(applicationFollowups)
    .where(
      and(
        applicationId ? eq(applicationFollowups.applicationId, applicationId) : undefined,
        isNull(applicationFollowups.completedAt),
        isNull(applicationFollowups.dismissedAt)
      )
    )
    .all();

  for (const followup of followupRows) {
    const app = appById.get(followup.applicationId);
    if (!app) continue;
    const start = new Date(followup.dueAt);
    if (!Number.isFinite(start.getTime())) continue;
    events.push({
      uid: `followup-${followup.id}@personal-job-copilot.local`,
      start,
      durationMinutes: FOLLOW_UP_DURATION_MINUTES,
      allDay: false,
      summary: `Follow up: ${app.companyName}`,
      description: buildDescription([
        `Role: ${app.jobTitle}`,
        `Reminder: ${followup.reminderType.replaceAll("_", " ")}`,
        followup.note,
      ]),
      location: null,
    });
  }

  return events.sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() || a.uid.localeCompare(b.uid)
  );
}

function renderEvent(event: CalendarEvent, now: Date): string[] {
  const lines: string[] = ["BEGIN:VEVENT", `UID:${escapeIcsText(event.uid)}`];
  lines.push(`DTSTAMP:${formatUtcTimestamp(now)}`);

  if (event.allDay) {
    lines.push(formatDateProperty("DTSTART", event.start));
    lines.push(formatDateProperty("DTEND", addDaysUtc(event.start, 1)));
  } else {
    lines.push(`DTSTART:${formatUtcTimestamp(event.start)}`);
    lines.push(
      `DTEND:${formatUtcTimestamp(
        new Date(
          event.start.getTime() +
            Math.max(event.durationMinutes, 1) * 60_000
        )
      )}`
    );
  }

  lines.push(`SUMMARY:${escapeIcsText(event.summary)}`);
  if (event.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
  }
  if (event.location) {
    lines.push(`LOCATION:${escapeIcsText(event.location)}`);
  }
  lines.push("STATUS:CONFIRMED", "END:VEVENT");
  return lines;
}

/**
 * Builds a deterministic RFC 5545 calendar for one application or the whole
 * pipeline (interview rounds, offer decision deadlines, pending follow-ups).
 * Output always uses CRLF line endings and folded 75-octet lines.
 */
export function buildCalendarIcs(options: BuildCalendarOptions = {}): string {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const applicationId = options.applicationId ?? null;

  const appRows = loadApplications(db, applicationId);
  const events = collectCalendarEvents(db, appRows, applicationId);

  const calendarName = applicationId
    ? `${appRows[0]?.companyName ?? "Application"} — ${
        appRows[0]?.jobTitle ?? "Interview calendar"
      }`
    : "Personal Job Copilot — Application Pipeline";

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Personal Job Copilot//Career Ops Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
  ];

  for (const event of events) {
    lines.push(...renderEvent(event, now));
  }
  lines.push("END:VCALENDAR");

  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

export function calendarFileName(
  applicationId?: string | null,
  companyName?: string | null
): string {
  if (!applicationId) return "personal-job-copilot-calendar.ics";
  const slug = (companyName ?? "application")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${slug || "application"}-${applicationId.slice(0, 8)}.ics`;
}

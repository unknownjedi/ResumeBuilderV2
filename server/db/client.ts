import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { ensureAppDirectories } from "../files/paths";
import * as schema from "./schema/index";
import type { MaintenanceState } from "./schema/system";

export type SqliteDatabase = InstanceType<typeof BetterSqlite3>;
export type AppDatabase = BetterSQLite3Database<typeof schema>;

const globalForDb = globalThis as typeof globalThis & {
  jobCopilotDb?: SqliteDatabase;
  jobCopilotDrizzle?: AppDatabase;
};

let productionSqlite: SqliteDatabase | undefined;
let productionDrizzle: AppDatabase | undefined;

// File identity of the process-wide singleton database. Tracked so a singleton
// opened before a restore/reset is detected and re-opened against the new
// `database/app.sqlite` instead of silently reading the unlinked old inode.
let singletonDatabasePath: string | null = null;
let singletonDatabaseIno: number | bigint | null = null;

function readFileInode(filePath: string): number | bigint | null {
  try {
    return fs.statSync(filePath).ino;
  } catch {
    return null;
  }
}

function rememberSingletonDatabaseIdentity(filePath: string): void {
  singletonDatabasePath = filePath;
  singletonDatabaseIno = readFileInode(filePath);
}

function clearSingletonDatabaseIdentity(): void {
  singletonDatabasePath = null;
  singletonDatabaseIno = null;
}

/**
 * Returns the path/inode recorded when the process singleton was opened, or
 * null when no singleton is open. Used by the worker to verify that it is still
 * connected to the live `database/app.sqlite` after maintenance.
 */
export function getOpenDatabaseIdentity(): {
  filePath: string;
  ino: number | bigint | null;
} | null {
  if (!singletonDatabasePath) {
    return null;
  }
  return { filePath: singletonDatabasePath, ino: singletonDatabaseIno };
}

function singletonDatabaseFileReplaced(): boolean {
  if (!singletonDatabasePath || singletonDatabaseIno === null) {
    return false;
  }
  const diskIno = readFileInode(singletonDatabasePath);
  return diskIno !== null && diskIno !== singletonDatabaseIno;
}

const SCHEMA_DDL = `
-- 14.1 Career data
CREATE TABLE IF NOT EXISTS profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT,
  phone TEXT,
  location TEXT,
  headline TEXT,
  summary TEXT,
  website_url TEXT,
  linkedin_url TEXT,
  github_url TEXT,
  notice_period TEXT,
  work_authorization_summary TEXT,
  additional_details_json TEXT,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS experiences (
  id TEXT PRIMARY KEY,
  employer TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  start_date TEXT,
  end_date TEXT,
  is_current INTEGER NOT NULL DEFAULT 0,
  employment_type TEXT,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  experience_id TEXT REFERENCES experiences(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  problem TEXT,
  description TEXT,
  role_contribution TEXT,
  architecture TEXT,
  challenges_solved TEXT,
  outcomes TEXT,
  metrics_json TEXT,
  start_date TEXT,
  end_date TEXT,
  url TEXT,
  target_roles_json TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS achievements (
  id TEXT PRIMARY KEY,
  experience_id TEXT REFERENCES experiences(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  metric_value REAL,
  metric_unit TEXT,
  metric_context TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL,
  normalized_key TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  category TEXT,
  proficiency TEXT,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS experience_skills (
  experience_id TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY (experience_id, skill_id)
);

CREATE TABLE IF NOT EXISTS project_skills (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, skill_id)
);

CREATE TABLE IF NOT EXISTS achievement_skills (
  achievement_id TEXT NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY (achievement_id, skill_id)
);

CREATE TABLE IF NOT EXISTS education (
  id TEXT PRIMARY KEY,
  institution TEXT NOT NULL,
  qualification TEXT NOT NULL,
  field_of_study TEXT,
  start_date TEXT,
  end_date TEXT,
  details TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS certifications (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  issuer TEXT,
  issue_date TEXT,
  expiry_date TEXT,
  credential_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS languages (
  id TEXT PRIMARY KEY,
  language TEXT NOT NULL,
  proficiency TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_documents (
  id TEXT PRIMARY KEY,
  display_filename TEXT NOT NULL,
  original_file_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL,
  file_hash TEXT NOT NULL,
  extracted_text_path TEXT,
  extraction_status TEXT NOT NULL DEFAULT 'pending',
  parser_version TEXT,
  error_message TEXT,
  imported_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence_links (
  id TEXT PRIMARY KEY,
  source_document_id TEXT REFERENCES source_documents(id) ON DELETE SET NULL,
  excerpt TEXT,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  extraction_confidence REAL,
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  origin TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bullet_variants (
  id TEXT PRIMARY KEY,
  parent_type TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  variant_label TEXT NOT NULL,
  text TEXT NOT NULL,
  focus_tags_json TEXT NOT NULL DEFAULT '[]',
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS career_personas (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  custom_headline TEXT,
  custom_summary TEXT,
  target_role_focus TEXT,
  preferred_section_order_json TEXT NOT NULL DEFAULT '[]',
  default_template_settings_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS career_persona_items (
  id TEXT PRIMARY KEY,
  persona_id TEXT NOT NULL REFERENCES career_personas(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL,
  item_id TEXT NOT NULL,
  included INTEGER NOT NULL DEFAULT 1,
  preferred_variant_id TEXT REFERENCES bullet_variants(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  priority_boost REAL NOT NULL DEFAULT 0
);

-- 14.2 Search and job data
CREATE TABLE IF NOT EXISTS search_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  persona_id TEXT REFERENCES career_personas(id) ON DELETE SET NULL,
  target_titles_json TEXT NOT NULL DEFAULT '[]',
  target_seniority_json TEXT NOT NULL DEFAULT '[]',
  allowed_seniorities_json TEXT NOT NULL DEFAULT '["sde2","sde3","senior_sde"]',
  seniority_hard_filter INTEGER NOT NULL DEFAULT 1,
  treat_unspecified_seniority_as TEXT NOT NULL DEFAULT 'allow_soft_review',
  min_years_experience INTEGER,
  max_years_experience INTEGER,
  experience_min_years REAL,
  experience_max_years REAL,
  experience_hard_filter INTEGER NOT NULL DEFAULT 0,
  locations_json TEXT NOT NULL DEFAULT '[]',
  remote_eligible_countries_json TEXT NOT NULL DEFAULT '[]',
  workplace_types_json TEXT NOT NULL DEFAULT '[]',
  employment_types_json TEXT NOT NULL DEFAULT '[]',
  relocation_allowed INTEGER,
  max_job_age_days INTEGER,
  hard_filters_json TEXT NOT NULL DEFAULT '{}',
  ranking_weights_json TEXT NOT NULL DEFAULT '{}',
  resume_preferences_json TEXT NOT NULL DEFAULT '{}',
  fail_closed_on_unknown INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS search_profile_skills (
  id TEXT PRIMARY KEY,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
  normalized_skill_key TEXT NOT NULL,
  display_label TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  preference TEXT NOT NULL,
  filter_mode TEXT NOT NULL,
  weight REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  website TEXT,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  industry_tags_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_sources (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  display_name TEXT NOT NULL,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  source_identifier TEXT,
  base_url TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  refresh_interval_minutes INTEGER NOT NULL DEFAULT 360,
  health_state TEXT NOT NULL DEFAULT 'untested',
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_successful_full_scan_at TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  last_error_detail TEXT,
  last_etag TEXT,
  last_modified TEXT,
  origin TEXT NOT NULL DEFAULT 'manual',
  discovered_via_scan_id TEXT,
  approval_status TEXT NOT NULL DEFAULT 'approved',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_runs (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES job_sources(id) ON DELETE CASCADE,
  task_id TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  fetched_count INTEGER NOT NULL DEFAULT 0,
  new_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  closed_count INTEGER NOT NULL DEFAULT 0,
  is_complete_snapshot INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL DEFAULT 'running',
  error_code TEXT,
  error_detail TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  primary_source_id TEXT REFERENCES job_sources(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description_text TEXT NOT NULL,
  description_html_sanitized TEXT,
  description_hash TEXT NOT NULL,
  location_text TEXT,
  country_code TEXT,
  workplace_type TEXT NOT NULL DEFAULT 'unspecified',
  employment_type TEXT,
  seniority_level TEXT,
  seniority_min_years REAL,
  seniority_max_years REAL,
  detected_seniority TEXT,
  detected_min_years REAL,
  detected_max_years REAL,
  discovery_scan_id TEXT,
  salary_min REAL,
  salary_max REAL,
  salary_currency TEXT,
  salary_period TEXT,
  salary_source_type TEXT,
  employer_posted_at TEXT,
  date_conflict_json TEXT,
  source_updated_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_verified_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  canonical_url TEXT,
  apply_url TEXT,
  merged_into_job_id TEXT,
  merged_at TEXT,
  analysis_status TEXT NOT NULL DEFAULT 'pending',
  analysis_version TEXT,
  analyzed_description_hash TEXT,
  analyzed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_source_records (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES job_sources(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  source_url TEXT,
  apply_url TEXT,
  raw_json TEXT NOT NULL,
  source_posted_at_text TEXT,
  source_posted_at TEXT,
  source_updated_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  missing_run_count INTEGER NOT NULL DEFAULT 0,
  record_status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_requirements (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  requirement_key TEXT NOT NULL,
  requirement_text TEXT NOT NULL,
  normalized_skill TEXT,
  category TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'unspecified',
  machine_support_state TEXT NOT NULL DEFAULT 'not_found_in_profile',
  candidate_response TEXT NOT NULL DEFAULT 'not_reviewed',
  evidence_link_ids_json TEXT NOT NULL DEFAULT '[]',
  extraction_confidence REAL,
  analysis_source TEXT NOT NULL DEFAULT 'deterministic',
  analysis_version TEXT NOT NULL,
  stable_signature TEXT NOT NULL,
  user_priority_override TEXT,
  override_state TEXT NOT NULL DEFAULT 'active',
  override_updated_at TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_compensation_overrides (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  min_amount REAL,
  max_amount REAL,
  currency TEXT,
  period TEXT,
  provenance TEXT NOT NULL DEFAULT 'user_supplied',
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_duplicate_candidates (
  id TEXT PRIMARY KEY,
  job_a_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  job_b_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  match_method TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  similarity_score REAL NOT NULL,
  state TEXT NOT NULL DEFAULT 'proposed',
  job_a_description_hash TEXT,
  job_b_description_hash TEXT,
  created_at TEXT NOT NULL,
  dismissed_at TEXT,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS match_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
  documented_fit_score REAL,
  search_skill_alignment_score REAL,
  priority_score REAL,
  hard_filter_passed INTEGER NOT NULL DEFAULT 1,
  hard_filter_status TEXT NOT NULL DEFAULT 'eligible',
  included_factors_json TEXT NOT NULL DEFAULT '{}',
  inputs_snapshot_json TEXT NOT NULL DEFAULT '{}',
  weight_version TEXT NOT NULL,
  calculation_version TEXT NOT NULL,
  analysis_version TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS match_evidence (
  id TEXT PRIMARY KEY,
  match_run_id TEXT NOT NULL REFERENCES match_runs(id) ON DELETE CASCADE,
  job_requirement_id TEXT NOT NULL REFERENCES job_requirements(id) ON DELETE CASCADE,
  support_state TEXT NOT NULL,
  linked_fact_type TEXT,
  linked_fact_id TEXT,
  evidence_link_id TEXT REFERENCES evidence_links(id) ON DELETE SET NULL,
  explanation TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_job_states (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
  discovery_state TEXT NOT NULL,
  mismatch_reason TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS discovery_scans (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  search_profile_id TEXT REFERENCES search_profiles(id) ON DELETE SET NULL,
  persona_id TEXT REFERENCES career_personas(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  region_filter TEXT,
  queries_run_json TEXT NOT NULL DEFAULT '[]',
  jobs_discovered_count INTEGER NOT NULL DEFAULT 0,
  sources_discovered_count INTEGER NOT NULL DEFAULT 0,
  sources_promoted_count INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL
);

-- 14.3 Application and document data
CREATE TABLE IF NOT EXISTS resume_drafts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
  persona_id TEXT REFERENCES career_personas(id) ON DELETE SET NULL,
  career_profile_snapshot_json TEXT NOT NULL,
  career_profile_hash TEXT NOT NULL,
  job_snapshot_json TEXT NOT NULL,
  job_description_hash TEXT NOT NULL,
  structured_content_json TEXT NOT NULL,
  template_settings_json TEXT NOT NULL DEFAULT '{}',
  model_provider TEXT,
  model_name TEXT,
  prompt_version TEXT,
  state TEXT NOT NULL DEFAULT 'draft',
  latest_ats_score REAL,
  ats_status TEXT NOT NULL DEFAULT 'pending',
  ats_evaluation_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resume_claims (
  id TEXT PRIMARY KEY,
  resume_draft_id TEXT NOT NULL REFERENCES resume_drafts(id) ON DELETE CASCADE,
  stable_claim_id TEXT NOT NULL,
  stable_entry_id TEXT NOT NULL,
  section_id TEXT NOT NULL,
  section_type TEXT NOT NULL,
  text TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  user_edited_state TEXT NOT NULL DEFAULT 'generated',
  verification_status TEXT NOT NULL DEFAULT 'needs_review',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resume_claim_evidence (
  id TEXT PRIMARY KEY,
  resume_claim_id TEXT NOT NULL REFERENCES resume_claims(id) ON DELETE CASCADE,
  evidence_link_id TEXT REFERENCES evidence_links(id) ON DELETE SET NULL,
  fact_type TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  excerpt TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resume_versions (
  id TEXT PRIMARY KEY,
  resume_draft_id TEXT NOT NULL REFERENCES resume_drafts(id) ON DELETE RESTRICT,
  version_number INTEGER NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE RESTRICT,
  job_description_snapshot_json TEXT NOT NULL,
  job_description_hash TEXT NOT NULL,
  career_profile_snapshot_json TEXT NOT NULL,
  career_profile_hash TEXT NOT NULL,
  structured_content_json TEXT NOT NULL,
  claim_evidence_snapshot_json TEXT NOT NULL,
  template_settings_json TEXT NOT NULL DEFAULT '{}',
  model_provider TEXT,
  model_name TEXT,
  prompt_version TEXT,
  user_edited_state TEXT NOT NULL DEFAULT 'generated',
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document_exports (
  id TEXT PRIMARY KEY,
  resume_version_id TEXT REFERENCES resume_versions(id) ON DELETE RESTRICT,
  cover_letter_id TEXT,
  document_type TEXT NOT NULL DEFAULT 'resume',
  format TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL,
  exported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'preparing',
  applied_at TEXT,
  resume_version_id TEXT REFERENCES resume_versions(id) ON DELETE RESTRICT,
  original_apply_url TEXT,
  submitted_materials_snapshot_json TEXT,
  submitted_materials_hash TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS application_events (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  prior_status TEXT,
  new_status TEXT NOT NULL,
  note TEXT,
  occurred_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cover_letters (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
  application_id TEXT REFERENCES applications(id) ON DELETE SET NULL,
  structured_content_json TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL DEFAULT '[]',
  model_provider TEXT,
  model_name TEXT,
  prompt_version TEXT,
  user_edited_state TEXT NOT NULL DEFAULT 'generated',
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS application_answers (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
  application_id TEXT REFERENCES applications(id) ON DELETE SET NULL,
  prompt_key TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL DEFAULT '[]',
  model_provider TEXT,
  model_name TEXT,
  prompt_version TEXT,
  user_edited_state TEXT NOT NULL DEFAULT 'generated',
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ats_evaluations (
  id TEXT PRIMARY KEY,
  resume_draft_id TEXT NOT NULL REFERENCES resume_drafts(id) ON DELETE CASCADE,
  resume_version_id TEXT REFERENCES resume_versions(id) ON DELETE SET NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  pass_number INTEGER NOT NULL DEFAULT 1,
  composite_score REAL NOT NULL,
  threshold_target REAL NOT NULL,
  status TEXT NOT NULL,
  parse_integrity_score REAL NOT NULL,
  lexical_bm25_score REAL NOT NULL,
  semantic_seniority_score REAL NOT NULL,
  preferred_skills_score REAL NOT NULL,
  engineering_quality_score REAL NOT NULL,
  hiring_agent_score_120 REAL,
  matched_keywords_json TEXT NOT NULL DEFAULT '[]',
  missing_required_json TEXT NOT NULL DEFAULT '[]',
  missing_preferred_json TEXT NOT NULL DEFAULT '[]',
  parse_warnings_json TEXT NOT NULL DEFAULT '[]',
  mismatch_diagnosis_json TEXT,
  evidence_used_json TEXT NOT NULL DEFAULT '[]',
  resolved_keywords_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS application_followups (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  due_at TEXT NOT NULL,
  reminder_type TEXT NOT NULL,
  note TEXT,
  completed_at TEXT,
  dismissed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 14.4 System data
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS background_tasks (
  id TEXT PRIMARY KEY,
  task_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  run_after TEXT NOT NULL,
  lease_owner TEXT,
  lease_expires_at TEXT,
  cancel_requested_at TEXT,
  progress_stage TEXT,
  progress_percent INTEGER,
  resource_type TEXT,
  resource_id TEXT,
  result_summary_json TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES background_tasks(id) ON DELETE CASCADE,
  task_type TEXT NOT NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL,
  progress_stage TEXT,
  progress_percent INTEGER,
  resource_type TEXT,
  resource_id TEXT,
  occurred_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES background_tasks(id) ON DELETE SET NULL,
  task_type TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  latency_ms INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  estimated_cost_usd REAL,
  validation_outcome TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integration_tokens (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  expires_at TEXT,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gmail_sync_state (
  id TEXT PRIMARY KEY,
  query TEXT NOT NULL DEFAULT '',
  label TEXT,
  history_id TEXT,
  last_sync_at TEXT,
  connection_state TEXT NOT NULL DEFAULT 'disconnected',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_maintenance (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  state TEXT NOT NULL DEFAULT 'normal',
  request_id TEXT,
  request_type TEXT,
  requested_at TEXT,
  worker_ack_at TEXT,
  worker_heartbeat_at TEXT,
  journal_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_tool_runs (
  id TEXT PRIMARY KEY,
  tool_name TEXT NOT NULL,
  transport TEXT NOT NULL DEFAULT 'stdio',
  status TEXT NOT NULL,
  request_summary_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);

-- V2.1 career-ops tables
CREATE TABLE IF NOT EXISTS interview_rounds (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL DEFAULT 1,
  round_type TEXT NOT NULL DEFAULT 'technical',
  scheduled_at TEXT,
  duration_minutes INTEGER,
  interviewer TEXT,
  location TEXT,
  notes TEXT,
  outcome TEXT NOT NULL DEFAULT 'scheduled',
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS application_offers (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'received',
  base_amount REAL,
  bonus_amount REAL,
  equity_amount REAL,
  equity_vesting TEXT,
  currency TEXT,
  period TEXT,
  location TEXT,
  workplace_type TEXT,
  start_date TEXT,
  decision_deadline TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS answer_bank_entries (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  normalized_question TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  source_application_id TEXT REFERENCES applications(id) ON DELETE SET NULL,
  times_used INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS search_profile_exclusions (
  id TEXT PRIMARY KEY,
  search_profile_id TEXT NOT NULL REFERENCES search_profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS company_watchlist (
  id TEXT PRIMARY KEY,
  company_name TEXT NOT NULL,
  normalized_company_name TEXT NOT NULL,
  website TEXT,
  schedule_id TEXT,
  source_id TEXT REFERENCES job_sources(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  auto_scan INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  last_resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'info',
  resource_type TEXT,
  resource_id TEXT,
  dedupe_key TEXT NOT NULL,
  read_at TEXT,
  dismissed_at TEXT,
  created_at TEXT NOT NULL
);

-- Durable read/dismiss state per dedupe key. Retention prunes old read
-- notification rows, but the pipeline refresh job re-creates every still
-- applicable alert; without this side table those alerts reappear as unread.
CREATE TABLE IF NOT EXISTS notification_receipts (
  dedupe_key TEXT PRIMARY KEY,
  read_at TEXT,
  dismissed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integration_credentials (
  id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Indexes & Uniqueness Constraints
CREATE INDEX IF NOT EXISTS experiences_verification_idx ON experiences (verification_status);
CREATE INDEX IF NOT EXISTS projects_experience_idx ON projects (experience_id);
CREATE INDEX IF NOT EXISTS projects_verification_idx ON projects (verification_status);
CREATE INDEX IF NOT EXISTS achievements_experience_idx ON achievements (experience_id);
CREATE INDEX IF NOT EXISTS achievements_project_idx ON achievements (project_id);
CREATE INDEX IF NOT EXISTS achievements_verification_idx ON achievements (verification_status);
CREATE UNIQUE INDEX IF NOT EXISTS skills_normalized_key_uidx ON skills (normalized_key);
CREATE INDEX IF NOT EXISTS skills_verification_idx ON skills (verification_status);
CREATE INDEX IF NOT EXISTS evidence_links_target_idx ON evidence_links (target_type, target_id);
CREATE INDEX IF NOT EXISTS evidence_links_source_doc_idx ON evidence_links (source_document_id);
CREATE INDEX IF NOT EXISTS bullet_variants_parent_idx ON bullet_variants (parent_type, parent_id);
CREATE INDEX IF NOT EXISTS bullet_variants_verification_idx ON bullet_variants (verification_status);
CREATE UNIQUE INDEX IF NOT EXISTS career_personas_slug_uidx ON career_personas (slug);
CREATE INDEX IF NOT EXISTS career_personas_default_idx ON career_personas (is_default);
CREATE UNIQUE INDEX IF NOT EXISTS career_persona_items_persona_item_uidx ON career_persona_items (persona_id, item_type, item_id);
CREATE INDEX IF NOT EXISTS career_persona_items_persona_idx ON career_persona_items (persona_id);

CREATE UNIQUE INDEX IF NOT EXISTS search_profile_skills_profile_key_uidx ON search_profile_skills (search_profile_id, normalized_skill_key);
CREATE INDEX IF NOT EXISTS companies_normalized_name_idx ON companies (normalized_name);
CREATE UNIQUE INDEX IF NOT EXISTS job_sources_type_identifier_uidx ON job_sources (source_type, source_identifier) WHERE source_identifier IS NOT NULL;
CREATE INDEX IF NOT EXISTS job_sources_enabled_idx ON job_sources (enabled);
CREATE INDEX IF NOT EXISTS source_runs_source_started_idx ON source_runs (source_id, started_at);

CREATE INDEX IF NOT EXISTS jobs_status_idx ON jobs (status);
CREATE INDEX IF NOT EXISTS jobs_employer_posted_at_idx ON jobs (employer_posted_at);
CREATE INDEX IF NOT EXISTS jobs_first_seen_at_idx ON jobs (first_seen_at);
CREATE INDEX IF NOT EXISTS jobs_primary_source_id_idx ON jobs (primary_source_id);
CREATE INDEX IF NOT EXISTS jobs_company_id_idx ON jobs (company_id);
CREATE INDEX IF NOT EXISTS jobs_merged_into_idx ON jobs (merged_into_job_id);

CREATE UNIQUE INDEX IF NOT EXISTS job_source_records_source_external_uidx ON job_source_records (source_id, external_id);
CREATE INDEX IF NOT EXISTS job_source_records_job_id_idx ON job_source_records (job_id);
CREATE INDEX IF NOT EXISTS job_requirements_job_id_idx ON job_requirements (job_id);
CREATE INDEX IF NOT EXISTS job_requirements_signature_idx ON job_requirements (job_id, stable_signature);
CREATE UNIQUE INDEX IF NOT EXISTS job_compensation_overrides_job_uidx ON job_compensation_overrides (job_id);
CREATE UNIQUE INDEX IF NOT EXISTS job_duplicate_candidates_pair_uidx ON job_duplicate_candidates (job_a_id, job_b_id);
CREATE INDEX IF NOT EXISTS job_duplicate_candidates_state_idx ON job_duplicate_candidates (state);
CREATE INDEX IF NOT EXISTS match_runs_job_profile_idx ON match_runs (job_id, search_profile_id);
CREATE INDEX IF NOT EXISTS match_runs_profile_priority_idx ON match_runs (search_profile_id, priority_score);
CREATE INDEX IF NOT EXISTS match_evidence_run_idx ON match_evidence (match_run_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_job_states_job_profile_uidx ON user_job_states (job_id, search_profile_id);
CREATE INDEX IF NOT EXISTS user_job_states_profile_state_idx ON user_job_states (search_profile_id, discovery_state);
CREATE INDEX IF NOT EXISTS discovery_scans_status_idx ON discovery_scans (status);
CREATE INDEX IF NOT EXISTS discovery_scans_created_at_idx ON discovery_scans (created_at);

CREATE INDEX IF NOT EXISTS resume_drafts_job_profile_idx ON resume_drafts (job_id, search_profile_id);
CREATE UNIQUE INDEX IF NOT EXISTS resume_claims_draft_claim_uidx ON resume_claims (resume_draft_id, stable_claim_id);
CREATE INDEX IF NOT EXISTS resume_claims_draft_entry_idx ON resume_claims (resume_draft_id, stable_entry_id);
CREATE INDEX IF NOT EXISTS resume_claim_evidence_claim_idx ON resume_claim_evidence (resume_claim_id);
CREATE UNIQUE INDEX IF NOT EXISTS resume_versions_draft_version_uidx ON resume_versions (resume_draft_id, version_number);
CREATE INDEX IF NOT EXISTS resume_versions_job_idx ON resume_versions (job_id);
CREATE INDEX IF NOT EXISTS document_exports_version_idx ON document_exports (resume_version_id);
CREATE UNIQUE INDEX IF NOT EXISTS applications_job_profile_uidx ON applications (job_id, search_profile_id);
CREATE INDEX IF NOT EXISTS applications_status_idx ON applications (status);
CREATE INDEX IF NOT EXISTS application_events_app_idx ON application_events (application_id);
CREATE INDEX IF NOT EXISTS cover_letters_job_profile_idx ON cover_letters (job_id, search_profile_id);
CREATE INDEX IF NOT EXISTS application_answers_job_profile_idx ON application_answers (job_id, search_profile_id);
CREATE INDEX IF NOT EXISTS ats_evaluations_draft_idx ON ats_evaluations (resume_draft_id, pass_number);
CREATE INDEX IF NOT EXISTS ats_evaluations_job_idx ON ats_evaluations (job_id);
CREATE INDEX IF NOT EXISTS application_followups_app_idx ON application_followups (application_id);
CREATE INDEX IF NOT EXISTS application_followups_due_idx ON application_followups (due_at);

CREATE UNIQUE INDEX IF NOT EXISTS background_tasks_active_idempotency_uidx ON background_tasks (task_type, idempotency_key) WHERE idempotency_key IS NOT NULL AND status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS background_tasks_claim_idx ON background_tasks (status, run_after, priority);
CREATE INDEX IF NOT EXISTS task_events_task_id_idx ON task_events (task_id);
CREATE INDEX IF NOT EXISTS task_events_occurred_at_idx ON task_events (occurred_at);
CREATE INDEX IF NOT EXISTS ai_runs_task_id_idx ON ai_runs (task_id);
CREATE INDEX IF NOT EXISTS ai_runs_created_at_idx ON ai_runs (created_at);
CREATE UNIQUE INDEX IF NOT EXISTS integration_tokens_provider_uidx ON integration_tokens (provider);
CREATE INDEX IF NOT EXISTS mcp_tool_runs_tool_created_idx ON mcp_tool_runs (tool_name, created_at);

-- FTS5 virtual table and sync triggers for jobs
CREATE VIRTUAL TABLE IF NOT EXISTS job_fts USING fts5(
  id UNINDEXED,
  title,
  company_name,
  location_text,
  description_text,
  content='jobs',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS jobs_fts_ai AFTER INSERT ON jobs BEGIN
  INSERT INTO job_fts(rowid, id, title, company_name, location_text, description_text)
  VALUES (new.rowid, new.id, new.title, new.company_name, COALESCE(new.location_text, ''), new.description_text);
END;

CREATE TRIGGER IF NOT EXISTS jobs_fts_ad AFTER DELETE ON jobs BEGIN
  INSERT INTO job_fts(job_fts, rowid, id, title, company_name, location_text, description_text)
  VALUES ('delete', old.rowid, old.id, old.title, old.company_name, COALESCE(old.location_text, ''), old.description_text);
END;

CREATE TRIGGER IF NOT EXISTS jobs_fts_au AFTER UPDATE ON jobs BEGIN
  INSERT INTO job_fts(job_fts, rowid, id, title, company_name, location_text, description_text)
  VALUES ('delete', old.rowid, old.id, old.title, old.company_name, COALESCE(old.location_text, ''), old.description_text);
  INSERT INTO job_fts(rowid, id, title, company_name, location_text, description_text)
  VALUES (new.rowid, new.id, new.title, new.company_name, COALESCE(new.location_text, ''), new.description_text);
END;
`;

const V2_ADDITIVE_COLUMN_MIGRATIONS: ReadonlyArray<{
  table: string;
  column: string;
  definition: string;
}> = [
  // search_profiles V2 extensions
  {
    table: "search_profiles",
    column: "persona_id",
    definition: "TEXT REFERENCES career_personas(id) ON DELETE SET NULL",
  },
  {
    table: "search_profiles",
    column: "allowed_seniorities_json",
    definition: `TEXT NOT NULL DEFAULT '["sde2","sde3","senior_sde"]'`,
  },
  {
    table: "search_profiles",
    column: "seniority_hard_filter",
    definition: "INTEGER NOT NULL DEFAULT 1",
  },
  {
    table: "search_profiles",
    column: "treat_unspecified_seniority_as",
    definition: "TEXT NOT NULL DEFAULT 'allow_soft_review'",
  },
  {
    table: "search_profiles",
    column: "experience_min_years",
    definition: "REAL",
  },
  {
    table: "search_profiles",
    column: "experience_max_years",
    definition: "REAL",
  },
  {
    table: "search_profiles",
    column: "experience_hard_filter",
    definition: "INTEGER NOT NULL DEFAULT 0",
  },
  // job_sources V2 extensions
  {
    table: "job_sources",
    column: "origin",
    definition: "TEXT NOT NULL DEFAULT 'manual'",
  },
  {
    table: "job_sources",
    column: "discovered_via_scan_id",
    definition: "TEXT",
  },
  {
    table: "job_sources",
    column: "approval_status",
    definition: "TEXT NOT NULL DEFAULT 'approved'",
  },
  // jobs V2 extensions
  {
    table: "jobs",
    column: "detected_seniority",
    definition: "TEXT",
  },
  {
    table: "jobs",
    column: "detected_min_years",
    definition: "REAL",
  },
  {
    table: "jobs",
    column: "detected_max_years",
    definition: "REAL",
  },
  {
    table: "jobs",
    column: "discovery_scan_id",
    definition: "TEXT",
  },
  // user_job_states V2 extension
  {
    table: "user_job_states",
    column: "mismatch_reason",
    definition: "TEXT",
  },
  // resume_drafts V2 extensions
  {
    table: "resume_drafts",
    column: "persona_id",
    definition: "TEXT REFERENCES career_personas(id) ON DELETE SET NULL",
  },
  {
    table: "resume_drafts",
    column: "latest_ats_score",
    definition: "REAL",
  },
  {
    table: "resume_drafts",
    column: "ats_status",
    definition: "TEXT NOT NULL DEFAULT 'pending'",
  },
  {
    table: "resume_drafts",
    column: "ats_evaluation_id",
    definition: "TEXT",
  },
  {
    table: "ats_evaluations",
    column: "resolved_keywords_json",
    definition: "TEXT NOT NULL DEFAULT '{}'",
  },
  {
    table: "job_requirements",
    column: "evidence_link_ids_json",
    definition: "TEXT NOT NULL DEFAULT '[]'",
  },
  // jobs V2.1 extensions
  {
    table: "jobs",
    column: "language",
    definition: "TEXT",
  },
];

const V2_ADDITIVE_INDEXES_DDL = `
CREATE INDEX IF NOT EXISTS search_profiles_persona_idx ON search_profiles (persona_id);
CREATE INDEX IF NOT EXISTS job_sources_approval_idx ON job_sources (approval_status);
CREATE INDEX IF NOT EXISTS jobs_discovery_scan_idx ON jobs (discovery_scan_id);
CREATE INDEX IF NOT EXISTS resume_drafts_persona_idx ON resume_drafts (persona_id);
CREATE INDEX IF NOT EXISTS jobs_language_idx ON jobs (language);
CREATE UNIQUE INDEX IF NOT EXISTS interview_rounds_app_round_uidx ON interview_rounds (application_id, round_number);
CREATE INDEX IF NOT EXISTS interview_rounds_app_idx ON interview_rounds (application_id);
CREATE INDEX IF NOT EXISTS interview_rounds_scheduled_idx ON interview_rounds (scheduled_at);
CREATE INDEX IF NOT EXISTS application_offers_app_idx ON application_offers (application_id);
CREATE INDEX IF NOT EXISTS application_offers_status_idx ON application_offers (status);
CREATE INDEX IF NOT EXISTS answer_bank_normalized_idx ON answer_bank_entries (normalized_question);
CREATE INDEX IF NOT EXISTS answer_bank_updated_idx ON answer_bank_entries (updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS search_profile_exclusions_profile_kind_value_uidx ON search_profile_exclusions (search_profile_id, kind, normalized_value);
CREATE INDEX IF NOT EXISTS search_profile_exclusions_profile_idx ON search_profile_exclusions (search_profile_id);
CREATE UNIQUE INDEX IF NOT EXISTS company_watchlist_normalized_uidx ON company_watchlist (normalized_company_name);
CREATE INDEX IF NOT EXISTS company_watchlist_status_idx ON company_watchlist (status);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_uidx ON notifications (dedupe_key);
CREATE INDEX IF NOT EXISTS notifications_read_idx ON notifications (read_at);
CREATE INDEX IF NOT EXISTS notifications_created_idx ON notifications (created_at);
CREATE INDEX IF NOT EXISTS notification_receipts_updated_idx ON notification_receipts (updated_at);
`;

function getTableColumns(sqlite: SqliteDatabase, table: string): Set<string> {
  const rows = sqlite
    .prepare(`PRAGMA table_info(${table})`)
    .all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

/**
 * Idempotently upgrades existing v1.4 SQLite databases in place with V2 columns,
 * indexes, and the default Career Persona row without disturbing existing data.
 */
export function runAdditiveMigrations(sqlite: SqliteDatabase): void {
  const nowIso = new Date().toISOString();
  sqlite.transaction(() => {
    const columnCache = new Map<string, Set<string>>();

    for (const migration of V2_ADDITIVE_COLUMN_MIGRATIONS) {
      let cols = columnCache.get(migration.table);
      if (!cols) {
        cols = getTableColumns(sqlite, migration.table);
        columnCache.set(migration.table, cols);
      }
      if (!cols.has(migration.column)) {
        sqlite.exec(
          `ALTER TABLE ${migration.table} ADD COLUMN ${migration.column} ${migration.definition}`
        );
        cols.add(migration.column);
      }
    }

    sqlite.exec(V2_ADDITIVE_INDEXES_DDL);

    const personaCountRow = sqlite
      .prepare(`SELECT COUNT(*) AS count FROM career_personas`)
      .get() as { count: number };
    if (personaCountRow.count === 0) {
      sqlite
        .prepare(
          `INSERT INTO career_personas (
            id, slug, name, is_default, preferred_section_order_json,
            default_template_settings_json, enabled, created_at, updated_at
          ) VALUES ('default', 'default', 'Default Profile', 1, '[]', '{}', 1, ?, ?)`
        )
        .run(nowIso, nowIso);
    }
  })();
}

function applyConnectionPragmas(sqlite: SqliteDatabase, isMemory: boolean): void {
  sqlite.pragma("foreign_keys = ON");
  if (!isMemory) {
    sqlite.pragma("journal_mode = WAL");
  }
  sqlite.pragma("busy_timeout = 5000");
}

/**
 * A maintenance operation without live-owner metadata is considered abandoned
 * only after this long. Concurrent operations in the current process are
 * protected by the PID recorded in the journal.
 */
const STALE_MAINTENANCE_AGE_MS = 10 * 60 * 1000;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Resets a `system_maintenance` row left behind by a crashed restore/reset back
 * to `normal`, so the app does not stay frozen forever. A live owner process
 * (same host, PID still running) is never disturbed; legacy rows without owner
 * metadata are only reclaimed once they are clearly stale.
 */
export function reconcileStaleMaintenanceState(
  sqlite: SqliteDatabase,
  now: Date = new Date()
): boolean {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const tx = sqlite.transaction((): boolean => {
    const row = sqlite
      .prepare(
        `SELECT state, updated_at, journal_json
         FROM system_maintenance
         WHERE id = 1`
      )
      .get() as
      | {
          state: MaintenanceState;
          updated_at: string;
          journal_json: string | null;
        }
      | undefined;

    if (!row || row.state === "normal") {
      return false;
    }

    let ownerPid: number | null = null;
    let ownerHostname: string | null = null;
    if (row.journal_json) {
      try {
        const journal = JSON.parse(row.journal_json) as {
          ownerPid?: unknown;
          ownerHostname?: unknown;
        };
        if (typeof journal.ownerPid === "number") {
          ownerPid = journal.ownerPid;
        }
        if (typeof journal.ownerHostname === "string") {
          ownerHostname = journal.ownerHostname;
        }
      } catch {
        // Malformed journal: fall through to the age-based check.
      }
    }

    const ownerIsCheckable =
      ownerPid !== null && ownerHostname === os.hostname();
    if (
      ownerIsCheckable &&
      ownerPid !== null &&
      isProcessAlive(ownerPid)
    ) {
      return false;
    }
    if (!ownerIsCheckable) {
      const updatedMs = Date.parse(row.updated_at);
      if (!Number.isNaN(updatedMs) && nowMs - updatedMs < STALE_MAINTENANCE_AGE_MS) {
        return false;
      }
    }

    const result = sqlite
      .prepare(
        `UPDATE system_maintenance
         SET state = 'normal',
             request_id = NULL,
             request_type = NULL,
             requested_at = NULL,
             worker_ack_at = NULL,
             journal_json = ?,
             updated_at = ?
         WHERE id = 1 AND state = ? AND updated_at = ?`
      )
      .run(
        JSON.stringify({
          lastCompletedReason: "stale_maintenance_recovered",
          finishedAt: nowIso,
        }),
        nowIso,
        row.state,
        row.updated_at
      );

    return result.changes === 1;
  });

  return tx.immediate();
}

/**
 * Idempotently creates all tables, unique/query indexes, FTS5 table + triggers,
 * additive V2 migrations, and default singleton/seed rows.
 */
export function ensureDatabaseInitialized(sqlite: SqliteDatabase): void {
  sqlite.exec(SCHEMA_DDL);
  runAdditiveMigrations(sqlite);
  const nowIso = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO system_maintenance (id, state, updated_at) VALUES (1, 'normal', ?)`
    )
    .run(nowIso);
  try {
    reconcileStaleMaintenanceState(sqlite);
  } catch {
    // Recovery is best-effort; a failure here must not prevent the app from opening.
  }
}

/**
 * Opens a configured SQLite connection with required PRAGMAs and initialized schema.
 */
export function createSqliteConnection(dbPath?: string): SqliteDatabase {
  let targetPath = dbPath;
  if (!targetPath) {
    const paths = ensureAppDirectories();
    targetPath = paths.databaseFile;
  }

  const isMemory = targetPath === ":memory:";
  if (!isMemory) {
    const resolved = path.resolve(targetPath);
    fs.mkdirSync(path.dirname(resolved), {
      recursive: true,
      ...(process.platform !== "win32" ? { mode: 0o700 } : {}),
    });
    targetPath = resolved;
  }

  const sqlite = new BetterSqlite3(targetPath);
  applyConnectionPragmas(sqlite, isMemory);
  ensureDatabaseInitialized(sqlite);

  if (!isMemory && process.platform !== "win32" && fs.existsSync(targetPath)) {
    fs.chmodSync(targetPath, 0o600);
  }

  return sqlite;
}

/**
 * Returns the process-appropriate SQLite singleton (globalThis cached in development).
 *
 * If `database/app.sqlite` was atomically replaced (restore/reset) while a
 * singleton handle was still cached, the stale handle is closed and the live
 * file is re-opened. This prevents the worker/MCP server from continuing to
 * read and write the unlinked pre-maintenance inode.
 */
export function getSqlite(): SqliteDatabase {
  if (process.env.NODE_ENV === "development") {
    if (
      globalForDb.jobCopilotDb &&
      (!globalForDb.jobCopilotDb.open || singletonDatabaseFileReplaced())
    ) {
      closeDatabase();
    }
    if (!globalForDb.jobCopilotDb) {
      const opened = createSqliteConnection();
      rememberSingletonDatabaseIdentity(ensureAppDirectories().databaseFile);
      globalForDb.jobCopilotDb = opened;
    }
    return globalForDb.jobCopilotDb;
  }
  if (productionSqlite && (!productionSqlite.open || singletonDatabaseFileReplaced())) {
    closeDatabase();
  }
  if (!productionSqlite) {
    productionSqlite = createSqliteConnection();
    rememberSingletonDatabaseIdentity(ensureAppDirectories().databaseFile);
  }
  return productionSqlite;
}

/**
 * Returns the Drizzle ORM instance bound to the process SQLite singleton.
 */
export function getDb(): AppDatabase {
  const sqlite = getSqlite();
  if (process.env.NODE_ENV === "development") {
    return (globalForDb.jobCopilotDrizzle ??= drizzle(sqlite, { schema }));
  }
  if (!productionDrizzle) {
    productionDrizzle = drizzle(sqlite, { schema });
  }
  return productionDrizzle;
}

/**
 * Closes the cached SQLite connection if open.
 */
export function closeDatabase(): void {
  clearSingletonDatabaseIdentity();
  if (globalForDb.jobCopilotDb) {
    if (globalForDb.jobCopilotDb.open) {
      globalForDb.jobCopilotDb.close();
    }
    globalForDb.jobCopilotDb = undefined;
    globalForDb.jobCopilotDrizzle = undefined;
  }
  if (productionSqlite) {
    if (productionSqlite.open) {
      productionSqlite.close();
    }
    productionSqlite = undefined;
    productionDrizzle = undefined;
  }
}

/**
 * Creates an isolated SQLite + Drizzle database instance for unit and integration tests.
 */
export function createTestDatabase(options?: { filePath?: string }): {
  sqlite: SqliteDatabase;
  db: AppDatabase;
  cleanup: () => void;
} {
  const sqlite = createSqliteConnection(options?.filePath ?? ":memory:");
  const db = drizzle(sqlite, { schema });
  return {
    sqlite,
    db,
    cleanup: () => {
      if (sqlite.open) {
        sqlite.close();
      }
    },
  };
}

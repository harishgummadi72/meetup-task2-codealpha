-- Meetup PostgreSQL Migration 0002: Workspaces, AI Jobs, Note Versioning, Consent History, Whiteboard Snapshots & Indexes
-- Strictly additive & non-destructive. Zero existing rows dropped or truncated.

CREATE TABLE IF NOT EXISTS "schema_migrations" (
  "version" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "applied_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "workspaces" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "slug" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "owner_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "plan" text DEFAULT 'free' NOT NULL,
  "retention_days" integer DEFAULT 90 NOT NULL,
  "transcript_retention_days" integer DEFAULT 90 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "workspace_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "role" text DEFAULT 'member' NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "joined_at" timestamp DEFAULT now() NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "workspace_invitations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
  "email" text NOT NULL,
  "role" text DEFAULT 'member' NOT NULL,
  "invited_by" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "token_hash" text NOT NULL UNIQUE,
  "status" text DEFAULT 'pending' NOT NULL,
  "expires_at" timestamp NOT NULL,
  "accepted_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "whiteboard_snapshots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "whiteboard_id" uuid NOT NULL REFERENCES "whiteboards"("id") ON DELETE cascade,
  "version" integer NOT NULL,
  "objects" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "compacted_through_seq" integer DEFAULT 0 NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ai_note_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "note_id" uuid NOT NULL REFERENCES "ai_meeting_notes"("id") ON DELETE cascade,
  "version_number" integer NOT NULL,
  "snapshot_json" jsonb NOT NULL,
  "change_reason" text DEFAULT 'generated' NOT NULL,
  "model_used" text DEFAULT 'gemini-helium' NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ai_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE set null,
  "meeting_id" uuid NOT NULL REFERENCES "meetings"("id") ON DELETE cascade,
  "job_type" text NOT NULL,
  "idempotency_key" text NOT NULL UNIQUE,
  "status" text DEFAULT 'queued' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 3 NOT NULL,
  "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "result_json" jsonb,
  "error_message" text,
  "locked_by" text,
  "locked_at" timestamp,
  "started_at" timestamp,
  "completed_at" timestamp,
  "created_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "consent_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "meeting_id" uuid NOT NULL REFERENCES "meetings"("id") ON DELETE cascade,
  "user_id" uuid REFERENCES "users"("id") ON DELETE set null,
  "participant_name" text NOT NULL,
  "action" text NOT NULL,
  "policy_version" text DEFAULT 'v1' NOT NULL,
  "reason" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);

-- Additive columns on existing tables
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE set null;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE set null;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "consent_policy" text DEFAULT 'host_or_all' NOT NULL;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "retention_days" integer DEFAULT 90 NOT NULL;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "purge_after" timestamp;
ALTER TABLE "shared_files" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE set null;
ALTER TABLE "shared_files" ADD COLUMN IF NOT EXISTS "purge_after" timestamp;
ALTER TABLE "whiteboards" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE set null;
ALTER TABLE "whiteboards" ADD COLUMN IF NOT EXISTS "latest_snapshot_version" integer DEFAULT 0 NOT NULL;
ALTER TABLE "whiteboard_operations" ADD COLUMN IF NOT EXISTS "seq" integer DEFAULT 0 NOT NULL;
ALTER TABLE "meeting_transcripts" ADD COLUMN IF NOT EXISTS "retention_days" integer DEFAULT 90 NOT NULL;
ALTER TABLE "meeting_transcripts" ADD COLUMN IF NOT EXISTS "purge_after" timestamp;
ALTER TABLE "meeting_transcripts" ADD COLUMN IF NOT EXISTS "chunk_count" integer DEFAULT 0 NOT NULL;
ALTER TABLE "transcript_segments" ADD COLUMN IF NOT EXISTS "confidence" text DEFAULT 'inferred' NOT NULL;
ALTER TABLE "transcript_segments" ADD COLUMN IF NOT EXISTS "is_partial" boolean DEFAULT false NOT NULL;
ALTER TABLE "transcript_segments" ADD COLUMN IF NOT EXISTS "overlap_warning" boolean DEFAULT false NOT NULL;
ALTER TABLE "transcript_segments" ADD COLUMN IF NOT EXISTS "source_chunk_id" text;
ALTER TABLE "ai_meeting_notes" ADD COLUMN IF NOT EXISTS "current_version" integer DEFAULT 1 NOT NULL;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "workspace_id" uuid REFERENCES "workspaces"("id") ON DELETE set null;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "request_id" text;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "ip_prefix" text;

-- Indexes (idempotent)
CREATE INDEX IF NOT EXISTS "workspaces_owner_idx" ON "workspaces" ("owner_id");
CREATE INDEX IF NOT EXISTS "workspaces_slug_idx" ON "workspaces" ("slug");
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_members_ws_user_uidx" ON "workspace_members" ("workspace_id", "user_id");
CREATE INDEX IF NOT EXISTS "workspace_members_user_idx" ON "workspace_members" ("user_id");
CREATE INDEX IF NOT EXISTS "ws_invites_workspace_idx" ON "workspace_invitations" ("workspace_id");
CREATE INDEX IF NOT EXISTS "ws_invites_email_idx" ON "workspace_invitations" ("email");
CREATE INDEX IF NOT EXISTS "meetings_ws_status_sched_idx" ON "meetings" ("workspace_id", "status", "scheduled_at");
CREATE INDEX IF NOT EXISTS "participants_meeting_user_idx" ON "meeting_participants" ("meeting_id", "user_id");
CREATE INDEX IF NOT EXISTS "chat_meeting_created_idx" ON "chat_messages" ("meeting_id", "created_at");
CREATE INDEX IF NOT EXISTS "files_ws_created_idx" ON "shared_files" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "whiteboards_ws_updated_idx" ON "whiteboards" ("workspace_id", "updated_at");
CREATE INDEX IF NOT EXISTS "wb_ops_board_seq_idx" ON "whiteboard_operations" ("whiteboard_id", "seq");
CREATE UNIQUE INDEX IF NOT EXISTS "wb_snap_board_ver_uidx" ON "whiteboard_snapshots" ("whiteboard_id", "version");
CREATE UNIQUE INDEX IF NOT EXISTS "speakers_transcript_label_uidx" ON "transcript_speakers" ("transcript_id", "label");
CREATE INDEX IF NOT EXISTS "segments_transcript_ts_idx" ON "transcript_segments" ("transcript_id", "timestamp_ms", "created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "note_versions_note_ver_uidx" ON "ai_note_versions" ("note_id", "version_number");
CREATE INDEX IF NOT EXISTS "ai_jobs_status_updated_idx" ON "ai_jobs" ("status", "updated_at");
CREATE INDEX IF NOT EXISTS "ai_jobs_meeting_created_idx" ON "ai_jobs" ("meeting_id", "created_at");
CREATE INDEX IF NOT EXISTS "actions_assignee_status_idx" ON "meeting_action_items" ("assignee_id", "status");
CREATE INDEX IF NOT EXISTS "note_shares_note_email_idx" ON "note_shares" ("note_id", "shared_with_email");
CREATE INDEX IF NOT EXISTS "consents_meeting_user_idx" ON "transcription_consents" ("meeting_id", "user_id");
CREATE INDEX IF NOT EXISTS "consent_events_meeting_created_idx" ON "consent_events" ("meeting_id", "created_at");
CREATE INDEX IF NOT EXISTS "notifications_user_read_idx" ON "notifications" ("user_id", "read", "created_at");
CREATE INDEX IF NOT EXISTS "audit_ws_created_idx" ON "audit_logs" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "audit_actor_created_idx" ON "audit_logs" ("actor_id", "created_at");

INSERT INTO "schema_migrations" ("version", "name")
VALUES ('0002', 'workspaces_ai_jobs_snapshots')
ON CONFLICT ("version") DO NOTHING;

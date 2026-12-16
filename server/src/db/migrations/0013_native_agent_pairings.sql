CREATE TABLE IF NOT EXISTS "native_agent_pairings" (
  "code_hash" text PRIMARY KEY,
  "submission_id" uuid NOT NULL REFERENCES "submissions"("id") ON DELETE CASCADE,
  "exam_id" uuid NOT NULL REFERENCES "exams"("id") ON DELETE CASCADE,
  "permitted_processes" jsonb NOT NULL,
  "api_base_url" text NOT NULL,
  "expires_at" timestamptz NOT NULL
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "native_agent_pairings_expires_at_idx"
  ON "native_agent_pairings" ("expires_at");

CREATE TABLE IF NOT EXISTS "exam_join_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "exam_id" uuid NOT NULL REFERENCES "exams"("id") ON DELETE CASCADE,
  "student_name" text NOT NULL,
  "student_reg_number" text NOT NULL,
  "request_token_hash" text NOT NULL UNIQUE,
  "status" varchar(20) NOT NULL DEFAULT 'pending',
  "is_rejoin" boolean NOT NULL DEFAULT false,
  "submission_id" uuid REFERENCES "submissions"("id") ON DELETE SET NULL,
  "ip_address" text,
  "decided_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "decided_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "exam_join_requests_exam_status_idx"
  ON "exam_join_requests" ("exam_id", "status");

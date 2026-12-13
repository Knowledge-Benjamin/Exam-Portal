ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS submission_file_count integer NOT NULL DEFAULT 0;

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS submission_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  drive_file_id text NOT NULL UNIQUE,
  file_name text NOT NULL,
  file_type text NOT NULL,
  file_size integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS submission_files_submission_id_idx
  ON submission_files (submission_id);

--> statement-breakpoint

INSERT INTO submission_files (submission_id, drive_file_id, file_name, file_type, file_size)
SELECT id, submission_file_id, COALESCE(submission_file_name, 'uploaded-submission'),
       COALESCE(submission_file_type, 'application/octet-stream'),
       COALESCE(submission_file_size, 0)
FROM submissions
WHERE submission_file_id IS NOT NULL
ON CONFLICT (drive_file_id) DO NOTHING;

--> statement-breakpoint

UPDATE submissions
SET submission_file_count = (
  SELECT COUNT(*)::integer FROM submission_files
  WHERE submission_files.submission_id = submissions.id
);

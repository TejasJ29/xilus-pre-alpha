-- Plans: a goal from the user and the task plan the lead agent proposed for it.

CREATE TABLE plans (
  id          TEXT PRIMARY KEY,
  goal        TEXT NOT NULL CHECK (length(trim(goal)) > 0),
  project_dir TEXT NOT NULL,
  model       TEXT NOT NULL,
  -- approved and rejected are for the next task (plan approval); this one only uses the other three.
  status      TEXT NOT NULL DEFAULT 'planning'
              CHECK (status IN ('planning', 'proposed', 'failed', 'approved', 'rejected')),
  tasks       TEXT,  -- validated JSON array, only set when proposed
  error       TEXT,  -- short, safe message, only set when failed
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX plans_by_created ON plans (created_at);

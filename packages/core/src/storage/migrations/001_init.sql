-- First schema: the event log and the task queue.

-- Every agent action, decision and state change. Append-only (SPEC section 6).
CREATE TABLE events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT, -- also gives the order events happened in
  timestamp  TEXT    NOT NULL,                  -- ISO 8601, UTC
  agent_id   TEXT,
  task_id    TEXT,                              -- no foreign key: the log must always accept a write
  type       TEXT    NOT NULL,
  payload    TEXT    NOT NULL DEFAULT '{}'      -- JSON
);
CREATE INDEX events_by_task ON events (task_id, id);

-- The database itself refuses edits and deletes, so no code path can rewrite history.
CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN
  SELECT RAISE(ABORT, 'events are append-only');
END;

-- One row per task, with every field of the task template (SPEC section 5).
CREATE TABLE tasks (
  id                  TEXT    PRIMARY KEY,
  parent_id           TEXT    REFERENCES tasks (id),
  goal                TEXT    NOT NULL CHECK (length(trim(goal)) > 0),
  allowed_files       TEXT    NOT NULL,                 -- JSON array of paths or globs
  acceptance_test     TEXT    NOT NULL CHECK (length(trim(acceptance_test)) > 0),
  dependencies        TEXT    NOT NULL DEFAULT '[]',    -- JSON array of task ids
  assigned_agent      TEXT,
  assignment_reason   TEXT,
  status              TEXT    NOT NULL DEFAULT 'todo'
                      CHECK (status IN ('todo', 'claimed', 'working', 'review', 'done', 'blocked', 'cancelled')),
  status_before_block TEXT,                             -- where a blocked task returns to
  failed_reviews      INTEGER NOT NULL DEFAULT 0,
  branch              TEXT,
  worktree_path       TEXT,
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL
);
CREATE INDEX tasks_by_status ON tasks (status);

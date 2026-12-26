-- Plan approval. The revision goes up on every edit, so a screen showing an older plan cannot approve it.
ALTER TABLE plans ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
-- Which approved plan a task came from. NULL for tasks made any other way.
ALTER TABLE tasks ADD COLUMN plan_id TEXT REFERENCES plans (id);

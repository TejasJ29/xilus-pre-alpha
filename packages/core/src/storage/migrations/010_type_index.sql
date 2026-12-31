-- Many questions are about one kind of event ("the newest setting", "all chats"). Without this index
-- each of them reads the whole log, which gets slower with every job.
CREATE INDEX events_by_type ON events (type, id);

-- What SQLite should expect of a log in use: many lines of one type, few of one task. Without these
-- numbers it only guesses, and looks through a whole type although the task is known. They are rough on
-- purpose and need no upkeep. ANALYZE of the schema alone makes the table for them and reads no events.
ANALYZE sqlite_schema;
DELETE FROM sqlite_stat1 WHERE tbl = 'events';
INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES
  ('events', 'events_by_type', '200000 5000 1'),
  ('events', 'events_by_task', '200000 100 1'),
  ('events', 'events_decisions', '5000 1'),
  ('events', 'events_allowance', '5000 2000 1000 1'),
  ('events', 'events_approval', '10 10 1');
ANALYZE sqlite_schema;

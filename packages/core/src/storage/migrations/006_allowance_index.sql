-- allowance.ts asks for the newest of its own events again and again. Without an index that means
-- reading the whole log. Partial (only these types), so it stays tiny and SQLite cannot pick it for
-- the other queries on the log, which are better served by events_by_task.
CREATE INDEX events_allowance ON events (type, json_extract(payload, '$.window'), id)
  WHERE type IN ('allowance_seen', 'allowance_limits_set', 'allowance_ignored');

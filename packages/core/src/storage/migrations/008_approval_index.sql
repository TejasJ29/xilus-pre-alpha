-- approval-mode.ts asks for the newest event of this type for every finished task. Partial, for the same
-- reason as events_allowance.
CREATE INDEX events_approval ON events (type, id) WHERE type = 'approval_mode_set';

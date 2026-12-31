-- decisions.ts shows the newest decisions out of a log that is mostly tools and usage. Partial, for the same
-- reason as events_allowance. This has to be the same list as DECISION_EVENTS there: only then can SQLite
-- use the index.
CREATE INDEX events_decisions ON events (id) WHERE type IN (
  'plan_proposed', 'plan_edited', 'plan_approved', 'plan_rejected',
  'task_created', 'lead_decision', 'task_approved', 'rejected', 'gate_result', 'review_result',
  'agent_changed', 'task_blocked', 'task_cancelled', 'secrets_allowed',
  'retry_waiting', 'work_resumed', 'repair_planned', 'repair_advice',
  'check_added', 'plan_check_failed', 'plan_merged', 'plan_dropped', 'plan_undo_checked', 'plan_undone',
  'approval_mode_set', 'auto_pick_set', 'crew_chosen', 'agent_switched',
  'allowance_limits_set', 'allowance_ignored'
);

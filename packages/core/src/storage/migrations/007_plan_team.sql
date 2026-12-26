-- The team the user shaped for the plan (templates/plan-team.ts), as JSON. NULL: the template's own team.
ALTER TABLE plans ADD COLUMN team TEXT;

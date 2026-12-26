-- The template role a task was given (such as "frontend"). NULL for tasks made before roles existed.
ALTER TABLE tasks ADD COLUMN role TEXT;

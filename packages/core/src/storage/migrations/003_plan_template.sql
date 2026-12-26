-- The project template the user chose for a plan. Plans made before this stay NULL.
ALTER TABLE plans ADD COLUMN template TEXT;

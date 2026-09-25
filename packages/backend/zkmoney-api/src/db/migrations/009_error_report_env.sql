-- The reporting device's closed-vocabulary description; NULL when absent or invalid.
ALTER TABLE error_reports
  ADD COLUMN IF NOT EXISTS env JSONB;

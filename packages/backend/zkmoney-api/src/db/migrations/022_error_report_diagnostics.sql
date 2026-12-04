-- The passkey snapshot a refusal or failure sheet sent; NULL when absent or invalid.
ALTER TABLE error_reports
  ADD COLUMN IF NOT EXISTS diagnostics JSONB;

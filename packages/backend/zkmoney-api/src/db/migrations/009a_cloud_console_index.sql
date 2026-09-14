-- Keep this as a single statement: the runner submits each file outside an explicit transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS error_reports_environment_created_id_idx
  ON error_reports (report_environment, created_at DESC, id DESC);

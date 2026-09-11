CREATE TABLE IF NOT EXISTS cloud_console_policy (
  singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
  report_environment TEXT NOT NULL CHECK (report_environment IN ('staging', 'production'))
);

CREATE INDEX IF NOT EXISTS error_reports_environment_created_id_idx
  ON error_reports (report_environment, created_at DESC, id DESC);

CREATE OR REPLACE VIEW cloud_console_error_reports WITH (security_barrier = true) AS
  SELECT r.id, r.title, r.message, r.detail, r.context, r.session_id,
         r.platform, r.app_version, r.user_agent, r.created_at, r.report_environment
  FROM error_reports r JOIN cloud_console_policy p ON p.report_environment = r.report_environment
  WHERE r.created_at >= statement_timestamp() - INTERVAL '90 days';

REVOKE ALL ON cloud_console_error_reports FROM PUBLIC;

-- The database owner provisions readers without superuser: it grants view SELECT onward and
-- writes the environment policy row.
GRANT SELECT ON cloud_console_error_reports TO pg_database_owner WITH GRANT OPTION;
GRANT SELECT, INSERT, UPDATE ON cloud_console_policy TO pg_database_owner;

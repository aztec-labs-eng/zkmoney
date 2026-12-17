-- When the last push round started. One row: a round claims it, so rounds stay one interval apart.
CREATE TABLE IF NOT EXISTS push_rounds (
  id         smallint PRIMARY KEY CHECK (id = 1),
  started_at timestamptz NOT NULL
);
INSERT INTO push_rounds (id, started_at) VALUES (1, 'epoch') ON CONFLICT (id) DO NOTHING;

-- The push sender's own role reads only the columns it pushes, never the App Attest key.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'push_sender') THEN
    EXECUTE 'GRANT SELECT (token, revision, environment), DELETE ON push_devices TO push_sender';
    EXECUTE 'GRANT SELECT, UPDATE ON push_rounds TO push_sender';
  ELSE
    RAISE WARNING 'push_sender role absent; push tables created without its grants. Run iac/scripts/rds-bootstrap.sh, then redeploy this commit so the migrations run again.';
  END IF;
END
$$;

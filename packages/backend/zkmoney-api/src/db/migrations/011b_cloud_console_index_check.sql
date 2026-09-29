-- IF NOT EXISTS in 011a skips an existing index of this name, whether a cancelled concurrent build left it invalid
-- or it was built with other keys.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = 'public.error_reports_environment_created_id_idx'::regclass
      AND indrelid = 'public.error_reports'::regclass AND indisvalid AND indisready
      AND pg_get_indexdef(indexrelid) = 'CREATE INDEX error_reports_environment_created_id_idx ON public.error_reports USING btree (report_environment, created_at DESC, id DESC)'
  ) THEN
    RAISE EXCEPTION 'cloud-console index is invalid or differs from its definition; DROP INDEX CONCURRENTLY public.error_reports_environment_created_id_idx outside a transaction, then rerun migrations';
  END IF;
END $$;

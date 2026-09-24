-- A cancelled concurrent build can leave an invalid index that IF NOT EXISTS would skip.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = 'public.error_reports_environment_created_id_idx'::regclass
      AND indrelid = 'public.error_reports'::regclass AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'cloud-console index is invalid; DROP INDEX CONCURRENTLY public.error_reports_environment_created_id_idx outside a transaction, then rerun migrations';
  END IF;
END $$;

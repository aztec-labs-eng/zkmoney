-- The hourly PostHog job (posthog/passkeyForward.ts) carries every onboarding event, so its scans
-- by hour read this predicate, which must match PASSKEY_ROWS exactly. The build blocks inserts into
-- events for its duration; to avoid that, pre-create the index CONCURRENTLY by hand before deploying
-- with EXACTLY this name, columns and WHERE clause. 014's index stays: every run re-applies 014.
CREATE INDEX IF NOT EXISTS events_onboarding_forward_idx ON events (created_at)
  WHERE event IN ('passkey_ceremony', 'onboarding_started', 'onboarding_create_attempted', 'onboarding_tag_drawn', 'onboarding_account_created', 'onboarding_oxide_stage', 'onboarding_failed', 'wallet_entered', 'registration_deposit_opened', 'name_sheet_opened', 'onboarding_handle_checked', 'name_route_chosen', 'registration_deposit_shown', 'registration_deposit_funded', 'registration_deposit_swept', 'onboarding_tag_custody', 'onboarding_tag_claimed', 'onboarding_completed', 'registration_lapsed', 'handoff_received', 'handoff_adopted') AND platform IS DISTINCT FROM 'web';

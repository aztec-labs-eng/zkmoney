-- The keyed viewer IP digest limits new assignments. Existing assignments have no IP.
ALTER TABLE past_user_links ADD COLUMN IF NOT EXISTS viewer_ip_hash BYTEA UNIQUE;

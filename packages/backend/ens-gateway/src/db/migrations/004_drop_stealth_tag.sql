-- 004_drop_stealth_tag.sql
--
-- Phase D of the oxide-interop refactor (docs/plans/oxide-interop-refactor.md
-- §3.2 / §D.2): drop the `stealth_tag` column.
--
-- The L2 bridge's `claim(recipient, amount, shared_secret, message_leaf_index)`
-- recomputes the stealth tag internally from `(shared_secret, recipient)`,
-- so the gateway no longer needs to persist it. `nonce` stays — the gateway
-- still uses it for deterministic ephemeral-key and refund-address derivation.

BEGIN;

ALTER TABLE stealth_addresses
  DROP COLUMN stealth_tag;

COMMIT;

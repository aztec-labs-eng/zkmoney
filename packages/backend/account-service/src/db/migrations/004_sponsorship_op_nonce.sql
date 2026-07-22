-- The EntryPoint nonce the issued grant's op spends. EntryPoint nonces advance only for mined
-- ops, so a live grant whose stored nonce is below the account's current nonce can never
-- validate again — that on-chain proof is what lets a fingerprint conflict reissue safely
-- (a mined-but-execution-failed op consumed the nonce and would otherwise wedge behind the
-- one-live-grant rule for the rest of the validity window).
ALTER TABLE sponsorship_claims ADD COLUMN IF NOT EXISTS op_nonce NUMERIC;

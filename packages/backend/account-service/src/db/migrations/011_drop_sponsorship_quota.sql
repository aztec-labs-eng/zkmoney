-- The a1 gasless stack (paymaster + bundler + Pimlico) is removed (registration-fee.md): sponsored
-- ops no longer exist, so the per-subject ledger that bounded their spend goes with it.
DROP TABLE IF EXISTS sponsorship_quota;

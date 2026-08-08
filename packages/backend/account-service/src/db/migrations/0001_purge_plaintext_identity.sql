-- user_address / account hold HMAC-SHA256 digests (32 bytes); plaintext-era rows hold raw
-- 20-byte addresses. The length predicate makes this re-run-safe — migrate.ts re-applies every
-- file on every run, and the pepper is not available here to hash in place. First data-mutating
-- migration in this package.
DELETE FROM domain_claims WHERE octet_length(user_address) = 20;
DELETE FROM sponsorship_quota WHERE octet_length(account) = 20;

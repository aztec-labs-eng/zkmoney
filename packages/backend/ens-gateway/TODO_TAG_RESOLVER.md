# Tag Resolver — Deferred Improvements

Items deferred from the initial L2 tag resolver implementation. Address these before production deployment.

## Security

- **Rate limiting** — Add IP-based rate limiting (e.g. `express-rate-limit`, 5 registrations per IP per hour) for when App Attest is disabled. Currently no DoS protection in dev/test mode.

- **Full App Attest verification** — `AppAttestVerifier.ts` is currently a stub that accepts all assertions. Implement real Apple assertion verification: CBOR decode, authenticator data parsing, signature verification against stored public key, counter validation, nonce check against `sha256(clientDataHash)`.

- **App Attest attestation endpoint** — Add `POST /attest-device` for initial device attestation registration (`attestKey` → server stores attested device public key). Currently only assertion verification is stubbed.

- **Audit logging** — Log all mutations (register, edit) with timestamps, IP addresses, and request metadata for abuse investigation.

## Data Integrity

- **Single normalizeTag implementation** — Currently duplicated in `ens-gateway/src/utils/normalizeTag.ts` and `front-core/src/utils/normalizeTag.ts`. Extract to a single shared package or add conformance test suite that both packages run to prevent behavioral drift.

- **Database migration** — JSON file storage (`tags-snapshot.json`) works for development but won't scale. Plan SQLite or Postgres migration for production. The atomic snapshot pattern will need to become proper transactions.

## Policy

- **Tombstone reclaim policy** — Tags are permanently burned on edit. Consider whether to allow reclaiming after a cooldown period (e.g. 90 days) under admin policy. Would need a `retiredAt` timestamp on retired tags.

## Testing

- **Cross-platform message parity** — Add a test that generates Schnorr signatures on the mobile foundation fork (via a Node.js test harness) and verifies them on the server, confirming the length-prefix handling is compatible.

- **E2E L2 route tests** — `test/e2e-l2.test.ts` was planned but not created in this pass. Should cover: register → lookup → resolve → update → retired lookup → re-register rejected, route shadowing, CCIP regression, concurrent races.

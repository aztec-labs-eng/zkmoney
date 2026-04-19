# TODO — real App Attest fixtures

The `verifyAttestation` unit tests currently skip 5 cert-chain-dependent
failure cases, and `verifyAssertion` is only covered against a synthetic
P-256 signer (no real Apple assertion). Closing this gap requires a one-time
capture of real attestation + assertion bytes from a physical iOS device.

Captured here so whoever picks this up later can execute it cold without
piecing together conversations.

## What the fixtures unlock

1. **`verifyAttestation` happy-path test.** Asserts a real Apple-signed
   attestation parses and verifies cleanly. Currently we only test failure
   paths that don't touch the cert chain.

2. **`verifyAttestation` cert-chain-dependent failure cases** (the 5
   `it.todo` entries in `test/verifyAttestation.test.ts`):
   - `cert_chain_invalid` — swap one byte in the leaf cert's signature.
   - `bad_nonce_extension` — strip the OID-1.2.840.113635.100.8.2 extension
     from the leaf cert.
   - `nonce_mismatch` — flip a byte in the extension OCTET STRING.
   - `bad_leaf_public_key` — replace the leaf cert with one whose
     subjectPublicKey isn't 65-byte uncompressed P-256.
   - `credential_public_key_mismatch` — mutate the COSE_Key at the tail of
     `authData` to describe a different EC point than the leaf.

   All five mutations operate on a captured valid fixture — none require a
   separate capture.

3. **`verifyAssertion` real-world happy-path test.** The current coverage
   uses a synthetic P-256 signer; a real-fixture test confirms the Node
   implementation agrees with Apple's Secure Enclave byte-for-byte.

## Capture workflow

### Step 1 — backend prep (my side, ~10 min; not yet landed)

Add a `FIXTURE_CAPTURE=true` env branch to `src/routes/v2/register.ts` and
`src/routes/v2/transfer.ts` that, after successful verification, writes a
JSON blob to `test/fixtures/`:

```
test/fixtures/register.json = {
  network, appVersion, appAttestKeyId,
  attestation,                       // base64 CBOR from the request
  clientDataHash_register,           // hex
  environment,                       // "prod" or "sandbox"
  capturedAt
}

test/fixtures/transfer.json = {
  network, appVersion, appAttestKeyId,
  recipientHash, encryptedSender,
  assertion,                         // base64 CBOR from the request
  clientDataHash_transfer,           // hex
  attestedPublicKey,                 // hex (pulled from device_keys_v2 row)
  counter,                           // uint32 from parsed assertion
  capturedAt
}
```

This is 5–10 lines per handler, all behind the env flag — no prod code path
touched.

### Step 2 — run the backend in capture mode (user side)

```shell
APP_ATTEST_ENABLED=true \
APP_ATTEST_ENV=sandbox \
FIXTURE_CAPTURE=true \
NETWORK=sandbox \
MIN_APP_VERSION=0.0.0 \
pnpm start
```

`APP_ATTEST_ENV=sandbox` if capturing from an Xcode debug build (aaguid is
`AAGUID_DEV`). Switch both env vars to `prod` if capturing from a TestFlight
or App Store build (aaguid is `AAGUID_PROD`). The test harness accepts
either — just record which one was used so the test passes `acceptedEnvironment`
correctly.

### Step 3 — run wallet-mobile on a physical iPhone (user side)

Must be a physical device. App Attest does not work on the iOS simulator
(`AppAttest.isSupported()` returns false), so no fixture can come from
there.

1. Set `EXPO_PUBLIC_SENDER_DISCOVERY_URL` to the dev backend's URL (use LAN
   IP if backend is on a dev machine, not localhost).
2. Build + install on device: `pnpm ios`.
3. Let the app start — the `ensureRegistered` effect in
   `app/(tabs)/index.tsx` fires `registerDevice()` on mount, which POSTs to
   `/v2/register`. Backend writes `register.json`.
4. Send any test transfer — `announceTransfer()` fires, POSTs to
   `/v2/transfer`. Backend writes `transfer.json`.

Both fixtures come from the same device / same `appAttestKeyId`, so the
`transfer.json` assertion can be verified against the `register.json`
attestation's leaf-cert public key.

### Step 4 — commit or gitignore (user decision)

**Option A — commit them.** CI gets real-fixture coverage, reviewers can
re-run against live bytes. The attestation contains a hardware public key
Apple signed for the capturing device; it's not PII and doesn't encode any
account identity, but it IS uniquely device-identifying. For a dev iPhone
only used against this repo, the correlation is probably fine.

**Option B — leave them gitignored.** Real-fixture tests gate on file
existence (if fixtures are absent, skip with a clear message). Local dev
still benefits, CI keeps the current todo markers.

**Option C — commit encrypted / to a private artifact store.** More infra
than options A/B; deferred unless there's a concrete reason.

The test harness I'll write (Step 5) auto-skips when fixtures are absent, so
Option B is fine operationally — just less coverage in CI.

### Step 5 — test wiring (my side, ~30–60 min after fixtures land)

Replace the 5 `it.todo` blocks in `test/verifyAttestation.test.ts` with real
tests that:
- Load `register.json`.
- Happy path: call `verifyAttestation(fixture.attestation, fixture.clientDataHash_register, fixture.appAttestKeyId, { acceptedEnvironment: fixture.environment })` and assert `{ valid: true, attestedPublicKey: ..., environment: ... }`.
- Each failure reason: make a deep clone of the fixture, mutate one specific
  byte (e.g. flip the signature's last byte → `cert_chain_invalid`), re-run,
  assert the corresponding failure reason.

Add a new `test/verifyAssertion.real.test.ts` that:
- Loads `transfer.json` + `register.json`.
- Asserts `verifyAssertion(fixture.assertion, fixture.clientDataHash_transfer, attestedPublicKeyFromRegister)` returns `{ valid: true, counter: fixture.counter }`.

Both files start with `describe.skipIf(!fixtureExists)(...)` so the
fixture-present / fixture-absent modes are explicit.

## Estimated time

- Backend fixture-capture mode: ~10 min of edits.
- User runs capture: one build cycle on a physical iPhone.
- Test wiring against fixtures: ~30–60 min.

Total: about an hour of active work, plus whatever it takes to get the
physical iPhone set up and talking to the dev backend.

## When to do this

Low priority. The failure cases covered here are downstream of already-well-
tested cryptographic primitives (ECDSA verify, X.509 cert chain verify, CBOR
decode) via `node:crypto` and `cbor-x` — both of which are heavily-used,
standards-compliant implementations. The code paths under test are mostly
glue that wire these primitives together, and the glue itself is exercised
by the non-cert-chain failure tests already in the suite. So shipping v2
without this fixture coverage is defensible.

Do this when:
- A reviewer specifically asks for real-fixture coverage.
- We hit a bug that would have been caught by real-fixture testing (e.g. a
  regression in Apple's attestation format that our handwritten DER parser
  doesn't handle).
- Before a major external audit.

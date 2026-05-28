// Mock for the Node-using subpaths of @oxide/tee-attestation on mobile.
//
// The metro resolver routes only these subpaths here:
//   - `fixtures/gen_test_attestation.js` — uses `node:crypto`,
//     `node:child_process`, `node:fs`, `node:os`, `node:path` to generate
//     test Nitro attestation fixtures from a local AWS Nitro CLI install.
//     Consumed by `@obsidion/l1-bridge`'s `deploy.ts` for
//     `deployBridgeContractsWithRealNitro` / sandbox-deploy flows — backend
//     / script code paths only.
//   - `nitro_attestation/verify_nitro_attestation.js` — uses `node:crypto`
//     (X509Certificate, verify) to validate COSE_Sign1 attestation chains.
//     Re-exported by the package barrel via `verify_tee_attestation.js` →
//     `verifyTeeAttestation`. No mobile-reachable code calls it: the wallet
//     trusts the on-chain TEE binding registered in the L1 `TEEPortal`
//     instead of re-verifying COSE_Sign1 client-side.
//
// Pure subpaths (`attestation_data.js`, `user_data.js`, `cabundle.js`,
// `pcr0.js`, `attestation_tbs.js`, `nitro_attestation/parsers.js`) are NOT
// routed here — they resolve to vendored `dest/` via the general `@oxide/*`
// resolver because `oxide-lib/codec.js` legitimately needs
// `AttestationDataSchema` at runtime to decode the enclave's `getAttestation`
// response in `RemoteTeeSigner.connect`.
//
// This mock throws if anyone *calls* the gated symbols on mobile, so a
// future regression that wires deploy or COSE_Sign1 verification into the
// mobile runtime fails loudly rather than silently. Bare imports succeed
// so the bundle builds.

function notAvailable(name) {
  throw new Error(
    `[oxide-tee-attestation-mock] \`${name}\` is not available on mobile. The deploy ` +
      `fixtures use Node stdlib (node:crypto, node:child_process, node:fs) and only run ` +
      `in backend / script contexts. If you've reached this error, the mobile bundle has ` +
      `started pulling deploy.ts into a runtime path — fix the import chain instead of ` +
      `extending this mock.`,
  )
}

module.exports = {
  // gen_test_attestation surface
  generateTestAttestation: () => notAvailable("generateTestAttestation"),
  // The `TestAttestationFixture` type-only export is erased at compile time;
  // a runtime `undefined` is fine for any `as` casts.
  // Other potential exports from other tee-attestation subpaths fall through
  // to undefined as well, matching the empty-module semantics other mobile
  // mocks use.
}

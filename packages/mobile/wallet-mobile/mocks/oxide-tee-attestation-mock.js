// Mock for the one Node-using subpath of the oxide attestation library on
// mobile. (Attestation moved from the standalone `@oxide/tee-attestation`
// package into `@oxide/oxide-lib/attestation/*` on oxide `main`.)
//
// The metro resolver routes only this subpath here:
//   - `@oxide/oxide-lib/attestation/nitro_attestation/verify_nitro_attestation.js`
//     — uses `node:crypto` (X509Certificate, verify) to validate
//     COSE_Sign1 attestation chains. Re-exported by
//     `attestation/verify_tee_attestation.js` → `verifyTeeAttestation`.
//     No mobile-reachable code calls it: the wallet trusts the on-chain
//     TEE binding registered in the L1 `OxidePortal` instead of re-verifying
//     COSE_Sign1 client-side.
//
// Pure subpaths (`attestation/attestation_data.js`, `.../user_data.js`,
// `.../cabundle.js`, `.../pcr0.js`, `.../attestation_tbs.js`,
// `.../nitro_attestation/parsers.js`) are NOT routed here — they resolve to
// vendored `dest/` via the general `@oxide/*` resolver because
// `oxide-lib/codec.js` legitimately needs `AttestationDataSchema` at runtime
// to decode the enclave's `getAttestation` response in
// `RemoteTeeSigner.connect`.
//
// The test-attestation generator (`generateTestAttestation`) that used
// `node:crypto`/`fs`/`child_process` no longer lives in oxide at all — it
// moved to oxide's private `end-to-end-oxide` package and obsidion vendors
// its own copy under l1-bridge for deploy/registration. It is therefore not
// stubbed here; only the `verify_nitro_attestation` surface is.
//
// This mock throws if anyone *calls* the gated symbol on mobile, so a
// future regression that wires COSE_Sign1 verification into the mobile
// runtime fails loudly rather than silently. Bare imports succeed so the
// bundle builds.

function notAvailable(name) {
  throw new Error(
    `[oxide-tee-attestation-mock] \`${name}\` is not available on mobile. ` +
      `@oxide/oxide-lib/attestation/nitro_attestation/verify_nitro_attestation uses Node ` +
      `stdlib (node:crypto X509Certificate/verify) and only runs in backend / script ` +
      `contexts. The wallet trusts the on-chain TEE binding instead of re-verifying ` +
      `COSE_Sign1 client-side. If you've reached this error, the mobile bundle has started ` +
      `pulling client-side attestation verification into a runtime path — fix the import ` +
      `chain instead of extending this mock.`,
  )
}

module.exports = {
  // verify_nitro_attestation surface
  verifyNitroAttestation: (...args) => notAvailable("verifyNitroAttestation"),
  // Other potential exports from this subpath fall through to undefined,
  // matching the empty-module semantics other mobile mocks use.
}

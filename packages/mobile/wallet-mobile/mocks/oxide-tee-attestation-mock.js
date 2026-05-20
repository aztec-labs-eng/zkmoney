// Mock for @oxide/tee-attestation/* on mobile.
//
// `@oxide/tee-attestation/fixtures/gen_test_attestation.js` uses Node-only
// APIs (`node:crypto`, `node:child_process`, `node:fs`, `node:os`,
// `node:path`) to generate test Nitro attestation fixtures from a local
// AWS Nitro CLI install. It is consumed by `@obsidion/l1-bridge`'s
// `deploy.ts` for `deployBridgeContractsWithRealNitro` / sandbox-deploy
// flows — backend / script code paths only.
//
// On mobile, the symbol gets pulled in transitively because
// `@obsidion/l1-bridge`'s barrel re-exports `deploy.js`, and the SDK's
// `xmtpCrypto.ts` imports `bigIntToBytes32` from the l1-bridge barrel.
// The deploy code path is never invoked at runtime on a mobile device —
// the wallet doesn't deploy bridge contracts from the phone.
//
// This mock throws if anyone *calls* the fixture generators on mobile, so
// a future regression that wires deploy into the mobile runtime fails
// loudly rather than silently. Bare imports succeed so the bundle builds.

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

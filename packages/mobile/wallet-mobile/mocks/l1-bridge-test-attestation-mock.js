// Mock for l1-bridge's vendored test-attestation utilities on mobile.
//
// `@obsidion/l1-bridge`'s barrel (src/index.ts) re-exports two test-only modules:
//   - `testAttestation/gen_test_attestation.js` — generates a Nitro attestation
//     fixture using `node:crypto`/`node:fs`/`node:child_process` + `openssl`, and
//     runs a top-level `if (process.argv[1] === fileURLToPath(import.meta.url)) main()`
//     CLI guard. In the RN bundle (stubbed process/url, no import.meta) that guard
//     throws "Cannot convert undefined value to object" at module load.
//   - `testAttestation/deploy_test_cert_manager.js` — pulls `@oxide/l1-contracts`
//     bytecode to deploy a test CertManager.
//
// Both only run in backend / script contexts (deploy + relayer registration). No
// mobile-reachable code calls them, but the barrel drags them into the bundle. The
// metro resolver routes both here so bare imports build; calling any exported symbol
// on device fails loudly rather than silently mis-behaving. If you hit one of these
// errors, a runtime path started pulling test-attestation into mobile — fix the
// import chain, don't extend this mock.

function notAvailable(name) {
  throw new Error(
    `[l1-bridge-test-attestation-mock] \`${name}\` is not available on mobile. The l1-bridge ` +
      `test-attestation generator (gen_test_attestation / deploy_test_cert_manager) uses Node ` +
      `stdlib + openssl and only runs in backend / script contexts. It is barrel-reexported from ` +
      `@obsidion/l1-bridge but must never load in the RN bundle.`,
  )
}

module.exports = {
  // gen_test_attestation.js surface
  generateTestAttestation: (...args) => notAvailable("generateTestAttestation"),
  generateTestCertChain: (...args) => notAvailable("generateTestCertChain"),
  signCoseAttestation: (...args) => notAvailable("signCoseAttestation"),
  // deploy_test_cert_manager.js surface
  deployTestCertManager: (...args) => notAvailable("deployTestCertManager"),
  // Value + type exports (LOCAL_DEV_PCR0, TestAttestationFixture, RootArgs,
  // TestCertChain, TestCertManagerRootArgs) fall through to undefined, matching
  // the empty-module semantics the other mobile mocks use.
}

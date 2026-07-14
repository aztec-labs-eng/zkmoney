// Mock for `@crate-crypto/node-eth-kzg` on mobile.
//
// `@aztec/blob-lib/kzg_context.js` does a top-level
// `import { DasContextJs } from '@crate-crypto/node-eth-kzg'`, which tries
// to load a per-arch `.node` native binary. None of those binaries are
// available for iOS / React Native, so the import crashes the bundle.
//
// The mobile bundle pulls `@aztec/blob-lib` transitively for the
// `Poseidon2Sponge` / `SpongeBlob` types used by `@oxide/tee/types.js`
// (e.g. `BRIDGE_CONSTANT_SECRET_HASH` derivation). KZG ops themselves
// are only used by L1 blob/data-availability code that does not run on
// mobile. A stub here lets the bundle build; any accidental runtime use
// throws loudly.
//
// Same pattern as the existing `@aztec/bb-prover` and
// `@oxide/oxide-lib/attestation` (verify_nitro_attestation) mocks: empty
// module-level exports, hard-fail at call time.

class DasContextJs {
  constructor() {
    throw new Error(
      "[crate-crypto-node-eth-kzg-mock] DasContextJs is not available on mobile. " +
        "KZG / blob-DA code paths are L1/backend-only.",
    )
  }
  static create() {
    throw new Error(
      "[crate-crypto-node-eth-kzg-mock] DasContextJs.create is not available on mobile.",
    )
  }
}

module.exports = {
  DasContextJs,
}

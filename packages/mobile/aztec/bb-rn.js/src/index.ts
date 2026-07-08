export {
  // type BackendOptions,
  // Barretenberg,
  BarretenbergSync,
  BarretenbergNative,
  // BarretenbergSyncTest,
  // BarretenbergVerifier,
  // UltraHonkBackend,
  // AztecClientBackend,
} from "./barretenberg/index.js"
export { BarretenbergApiNative } from "./barretenberg_api/native.js"

export { randomBytes } from "./random/index.js"
export { RawBuffer, Fr } from "./types/index.js"
export {
  splitHonkProof,
  reconstructHonkProof,
  deflattenFields,
  flattenFieldsAsArray,
  flattenChonkProofFields,
  type ChonkProofFields,
  type ProofData,
} from './proof/index.js';

// CRS management for React Native (with filesystem caching)
export { Crs, GrumpkinCrs } from "./crs/rn/index.js"
export type { ProgressCallback } from "./crs/rn/index.js"

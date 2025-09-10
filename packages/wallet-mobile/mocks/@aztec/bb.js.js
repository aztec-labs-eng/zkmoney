// Mock implementation of @aztec/bb.js for React Native
// This allows bundling to succeed but throws clear errors at runtime
// since WebAssembly operations are not available in React Native environments

console.warn("Using mock implementation of @aztec/bb.js for React Native")

// Mock types that might be imported
export const Fr = class MockFr {
  constructor(value) {
    throw new Error(
      "Field operations are not supported in React Native environments. " +
        "Field operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for field operations.",
    )
  }
}

export const Point = class MockPoint {
  constructor(x, y) {
    throw new Error(
      "Point operations are not supported in React Native environments. " +
        "Point operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for point operations.",
    )
  }
}

export const Buffer32 = class MockBuffer32 {
  constructor(value) {
    throw new Error(
      "Buffer32 operations are not supported in React Native environments. " +
        "Buffer operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for buffer operations.",
    )
  }
}

export class RawBuffer extends Uint8Array {}

// Mock BarretenbergApiSync class
export class BarretenbergApiSync {
  constructor(wasm) {
    this.wasm = wasm
  }

  // All methods throw runtime errors
  pedersenCommit(inputsBuffer, ctxIndex) {
    throw new Error(
      "Pedersen commit operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  pedersenHash(inputsBuffer, hashIndex) {
    throw new Error(
      "Pedersen hash operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  pedersenHashes(inputsBuffer, hashIndex) {
    throw new Error(
      "Pedersen hashes operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  pedersenHashBuffer(inputBuffer, hashIndex) {
    throw new Error(
      "Pedersen hash buffer operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  poseidon2Hash(inputsBuffer) {
    throw new Error(
      "Poseidon2 hash operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  poseidon2Hashes(inputsBuffer) {
    throw new Error(
      "Poseidon2 hashes operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  poseidon2Permutation(inputsBuffer) {
    throw new Error(
      "Poseidon2 permutation operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  poseidon2HashAccumulate(inputsBuffer) {
    throw new Error(
      "Poseidon2 hash accumulate operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  blake2s(data) {
    throw new Error(
      "Blake2s operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  blake2sToField(data) {
    throw new Error(
      "Blake2s to field operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  aesEncryptBufferCbc(input, iv, key, length) {
    throw new Error(
      "AES encryption operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  aesDecryptBufferCbc(input, iv, key, length) {
    throw new Error(
      "AES decryption operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  srsInitSrs(pointsBuf, numPoints, g2PointBuf) {
    throw new Error(
      "SRS initialization operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for SRS operations.",
    )
  }

  srsInitGrumpkinSrs(pointsBuf, numPoints) {
    throw new Error(
      "Grumpkin SRS initialization operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for SRS operations.",
    )
  }

  testThreads(threads, iterations) {
    throw new Error(
      "Thread testing operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for thread operations.",
    )
  }

  commonInitSlabAllocator(circuitSize) {
    throw new Error(
      "Slab allocator operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for allocator operations.",
    )
  }

  acirGetCircuitSizes(constraintSystemBuf, recursive, honkRecursion) {
    throw new Error(
      "ACIR circuit size operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  acirProveAndVerifyUltraHonk(constraintSystemBuf, witnessBuf) {
    throw new Error(
      "ACIR prove and verify operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  acirProveAndVerifyMegaHonk(constraintSystemBuf, witnessBuf) {
    throw new Error(
      "ACIR mega honk operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  acirProveAztecClient(ivcInputsBuf) {
    throw new Error(
      "ACIR Aztec client prove operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  acirVerifyAztecClient(proofBuf, vkBuf) {
    throw new Error(
      "ACIR Aztec client verify operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  // Add all other ACIR methods with similar error messages
  acirLoadVerificationKey(acirComposerPtr, vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirInitVerificationKey(acirComposerPtr) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirGetVerificationKey(acirComposerPtr) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirGetProvingKey(acirComposerPtr, acirVec, recursive) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyProof(acirComposerPtr, proofBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirGetSolidityVerifier(acirComposerPtr) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirHonkSolidityVerifier(proofBuf, vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirSerializeProofIntoFields(acirComposerPtr, proofBuf, numInnerPublicInputs) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirSerializeVerificationKeyIntoFields(acirComposerPtr) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraHonk(acirVec, witnessVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraKeccakHonk(acirVec, witnessVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraKeccakZkHonk(acirVec, witnessVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraStarknetHonk(acirVec, witnessVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraStarknetZkHonk(acirVec, witnessVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraHonk(proofBuf, vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraKeccakHonk(proofBuf, vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraKeccakZkHonk(proofBuf, vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraStarknetHonk(proofBuf, vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraStarknetZkHonk(proofBuf, vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraHonk(acirVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraKeccakHonk(acirVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraKeccakZkHonk(acirVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraStarknetHonk(acirVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraStarknetZkHonk(acirVec) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProofAsFieldsUltraHonk(proofBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVkAsFieldsUltraHonk(vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVkAsFieldsMegaHonk(vkBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirGatesAztecClient(ivcInputsBuf) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }
}

let barretenbergSyncSingletonPromise
let barretenbergSyncSingleton

// Mock BarretenbergSync class
export class BarretenbergSync extends BarretenbergApiSync {
  constructor(wasm = {}) {
    super(wasm)
  }

  static async new(wasmPath, logger) {
    return new BarretenbergSync(wasm)
  }

  static async initSingleton(wasmPath, logger) {
    if (!barretenbergSyncSingletonPromise) {
      barretenbergSyncSingletonPromise = BarretenbergSync.new(wasmPath, logger)
    }

    barretenbergSyncSingleton = await barretenbergSyncSingletonPromise
    return barretenbergSyncSingleton
  }

  static getSingleton() {
    if (!barretenbergSyncSingleton) {
      throw new Error("First call BarretenbergSync.initSingleton() on @aztec/bb.js module.")
    }
    return barretenbergSyncSingleton
  }

  getWasm() {
    throw new Error(
      "WASM access is not supported in React Native environments. " +
        "WebAssembly operations are not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }
}

// Mock Barretenberg class (async version)
export class Barretenberg {
  constructor(worker, wasm, options) {
    throw new Error(
      "Barretenberg initialization is not supported in React Native environments. " +
        "WebAssembly operations are not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  static async new(options = {}) {
    throw new Error(
      "Barretenberg creation is not supported in React Native environments. " +
        "WebAssembly operations are not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  async getNumThreads() {
    throw new Error(
      "Thread operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  async initSRSForCircuitSize(circuitSize) {
    throw new Error(
      "SRS operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  async initSRSClientIVC(srsSize) {
    throw new Error(
      "SRS operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  getDefaultSrsSize() {
    throw new Error(
      "SRS operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  async acirInitSRS(bytecode, recursive, honkRecursion) {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  async destroy() {
    throw new Error(
      "Barretenberg operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  getWasm() {
    throw new Error(
      "WASM access is not supported in React Native environments. Please use a remote service.",
    )
  }
}

// Mock other exports that might be imported
export const BarretenbergVerifier = class MockBarretenbergVerifier {
  constructor() {
    throw new Error(
      "BarretenbergVerifier is not supported in React Native environments. " +
        "WebAssembly operations are not available in React Native. " +
        "Please use a remote service for verification operations.",
    )
  }
}

export const UltraHonkBackend = class MockUltraHonkBackend {
  constructor() {
    throw new Error(
      "UltraHonkBackend is not supported in React Native environments. " +
        "WebAssembly operations are not available in React Native. " +
        "Please use a remote service for backend operations.",
    )
  }
}

export const AztecClientBackend = class MockAztecClientBackend {
  constructor() {
    throw new Error(
      "AztecClientBackend is not supported in React Native environments. " +
        "WebAssembly operations are not available in React Native. " +
        "Please use a remote service for backend operations.",
    )
  }
}

// Mock utility functions
export const computeCommitment = async () => {
  throw new Error(
    "Commitment computation is not supported in React Native environments. " +
      "WebAssembly operations are not available in React Native. " +
      "Please use a remote service for commitment operations.",
  )
}

export const computeNullifier = async () => {
  throw new Error(
    "Nullifier computation is not supported in React Native environments. " +
      "WebAssembly operations are not available in React Native. " +
      "Please use a remote service for nullifier operations.",
  )
}

export const computeSecretHash = async () => {
  throw new Error(
    "Secret hash computation is not supported in React Native environments. " +
      "WebAssembly operations are not available in React Native. " +
      "Please use a remote service for hash operations.",
  )
}

// Default export
export default {
  Barretenberg,
  BarretenbergSync,
  BarretenbergApiSync,
  BarretenbergVerifier,
  UltraHonkBackend,
  AztecClientBackend,
  Fr,
  Point,
  Buffer32,
  computeCommitment,
  computeNullifier,
  computeSecretHash,
}

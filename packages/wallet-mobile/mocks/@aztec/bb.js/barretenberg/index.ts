// Mock implementation of @aztec/bb.js for React Native
// This allows bundling to succeed but throws clear errors at runtime
// since WebAssembly operations are not available in React Native environments
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { Fr } from "../types"
import { BarretenbergWasmMain } from "../barretenberg_wasm"

console.warn("Using mock implementation of @aztec/bb.js for React Native")

interface Logger {
  debug?: (message: string, ...args: any[]) => void
  info?: (message: string, ...args: any[]) => void
  warn?: (message: string, ...args: any[]) => void
  error?: (message: string, ...args: any[]) => void
}

export class Point {
  constructor(x: any, y: any) {
    throw new Error(
      "Point operations are not supported in React Native environments. " +
        "Point operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for point operations.",
    )
  }
}

export class Buffer32 {
  constructor(value: any) {
    throw new Error(
      "Buffer32 operations are not supported in React Native environments. " +
        "Buffer operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for buffer operations.",
    )
  }
}

// Mock BarretenbergApiSync class
export class BarretenbergApiSync {
  protected wasm: BarretenbergWasmMain

  constructor(wasm: BarretenbergWasmMain) {
    this.wasm = wasm
  }

  // All methods throw runtime errors
  pedersenCommit(inputsBuffer: Uint8Array, ctxIndex: number): Uint8Array {
    throw new Error(
      "Pedersen commit operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  pedersenHash(inputsBuffer: Uint8Array, hashIndex: number): Uint8Array {
    throw new Error(
      "Pedersen hash operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  pedersenHashes(inputsBuffer: Uint8Array, hashIndex: number): Uint8Array {
    throw new Error(
      "Pedersen hashes operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  pedersenHashBuffer(inputBuffer: Uint8Array, hashIndex: number): Uint8Array {
    throw new Error(
      "Pedersen hash buffer operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  poseidon2Hash(inputsBuffer: Fr[]): Fr {
    console.log("poseidon2Hash...")
    // Convert Uint8Array to bigint[] for poseidon2Hash
    const bigintArray = inputsBuffer.map((fr) => BigInt(fr.toString()))

    // poseidon2Hash returns a single bigint, but we need to return Uint8Array
    const hashResult = poseidon2Hash(bigintArray)
    console.log("hashResult", hashResult)
    // Convert bigint back to Uint8Array (32 bytes for field element)
    // return new Fr(this.bigintToUint8Array(hashResult, 32))
    return new Fr(hashResult)
  }

  poseidon2Hashes(inputsBuffer: Uint8Array): Uint8Array {
    console.log("poseidon2Hashes...")
    // Convert Uint8Array to bigint[] for poseidon2Hash
    const bigintArray = Array.from(inputsBuffer, (byte) => BigInt(byte))

    // poseidon2Hash returns a single bigint, but we need to return Uint8Array
    const hashResult = poseidon2Hash(bigintArray)

    // Convert bigint back to Uint8Array (32 bytes for field element)
    return this.bigintToUint8Array(hashResult, 32)
  }

  // Helper method to convert bigint to Uint8Array
  private bigintToUint8Array(value: bigint, byteLength: number = 32): Uint8Array {
    const result = new Uint8Array(byteLength)
    let bigintValue = value

    // Convert bigint to bytes in little-endian format
    for (let i = 0; i < byteLength; i++) {
      result[i] = Number(bigintValue & 0xffn)
      bigintValue = bigintValue >> 8n
    }

    return result
  }

  poseidon2Permutation(inputsBuffer: Uint8Array): Uint8Array {
    throw new Error(
      "Poseidon2 permutation operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  poseidon2HashAccumulate(inputsBuffer: Uint8Array): Uint8Array {
    throw new Error(
      "Poseidon2 hash accumulate operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  blake2s(data: Uint8Array): Uint8Array {
    throw new Error(
      "Blake2s operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  blake2sToField(data: Uint8Array): Uint8Array {
    throw new Error(
      "Blake2s to field operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  aesEncryptBufferCbc(
    input: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length: number,
  ): Uint8Array {
    throw new Error(
      "AES encryption operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  aesDecryptBufferCbc(
    input: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length: number,
  ): Uint8Array {
    throw new Error(
      "AES decryption operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for cryptographic operations.",
    )
  }

  srsInitSrs(pointsBuf: Uint8Array, numPoints: number, g2PointBuf: Uint8Array): void {
    throw new Error(
      "SRS initialization operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for SRS operations.",
    )
  }

  srsInitGrumpkinSrs(pointsBuf: Uint8Array, numPoints: number): void {
    throw new Error(
      "Grumpkin SRS initialization operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for SRS operations.",
    )
  }

  testThreads(threads: number, iterations: number): void {
    throw new Error(
      "Thread testing operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for thread operations.",
    )
  }

  commonInitSlabAllocator(circuitSize: number): void {
    throw new Error(
      "Slab allocator operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for allocator operations.",
    )
  }

  acirGetCircuitSizes(
    constraintSystemBuf: Uint8Array,
    recursive: boolean,
    honkRecursion: boolean,
  ): number[] {
    throw new Error(
      "ACIR circuit size operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  acirProveAndVerifyUltraHonk(constraintSystemBuf: Uint8Array, witnessBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR prove and verify operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  acirProveAndVerifyMegaHonk(constraintSystemBuf: Uint8Array, witnessBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR mega honk operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  acirProveAztecClient(ivcInputsBuf: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR Aztec client prove operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  acirVerifyAztecClient(proofBuf: Uint8Array, vkBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR Aztec client verify operations are not supported in React Native environments. " +
        "These operations require WebAssembly (@aztec/bb.js) that is not available in React Native. " +
        "Please use a remote service for ACIR operations.",
    )
  }

  // Add all other ACIR methods with similar error messages
  acirLoadVerificationKey(acirComposerPtr: number, vkBuf: Uint8Array): void {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirInitVerificationKey(acirComposerPtr: number): void {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirGetVerificationKey(acirComposerPtr: number): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirGetProvingKey(acirComposerPtr: number, acirVec: Uint8Array, recursive: boolean): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyProof(acirComposerPtr: number, proofBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirGetSolidityVerifier(acirComposerPtr: number): string {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirHonkSolidityVerifier(proofBuf: Uint8Array, vkBuf: Uint8Array): string {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirSerializeProofIntoFields(
    acirComposerPtr: number,
    proofBuf: Uint8Array,
    numInnerPublicInputs: number,
  ): string[] {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirSerializeVerificationKeyIntoFields(acirComposerPtr: number): string[] {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraKeccakHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraKeccakZkHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraStarknetHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProveUltraStarknetZkHonk(acirVec: Uint8Array, witnessVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraKeccakHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraKeccakZkHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraStarknetHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVerifyUltraStarknetZkHonk(proofBuf: Uint8Array, vkBuf: Uint8Array): boolean {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraHonk(acirVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraKeccakHonk(acirVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraKeccakZkHonk(acirVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraStarknetHonk(acirVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirWriteVkUltraStarknetZkHonk(acirVec: Uint8Array): Uint8Array {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirProofAsFieldsUltraHonk(proofBuf: Uint8Array): string[] {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVkAsFieldsUltraHonk(vkBuf: Uint8Array): string[] {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirVkAsFieldsMegaHonk(vkBuf: Uint8Array): string[] {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }

  acirGatesAztecClient(ivcInputsBuf: Uint8Array): number {
    throw new Error(
      "ACIR operations are not supported in React Native environments. Please use a remote service.",
    )
  }
}

let barretenbergSyncSingletonPromise: Promise<BarretenbergSync> | undefined
let barretenbergSyncSingleton: BarretenbergSync | undefined

// Mock BarretenbergSync class
export class BarretenbergSync extends BarretenbergApiSync {
  constructor(wasm: BarretenbergWasmMain) {
    super(wasm)
  }

  static async new(wasmPath?: string, logger?: Logger): Promise<BarretenbergSync> {
    return new BarretenbergSync(new BarretenbergWasmMain())
  }

  static async initSingleton(wasmPath?: string, logger?: Logger): Promise<BarretenbergSync> {
    if (!barretenbergSyncSingletonPromise) {
      barretenbergSyncSingletonPromise = BarretenbergSync.new(wasmPath, logger)
    }

    barretenbergSyncSingleton = await barretenbergSyncSingletonPromise
    return barretenbergSyncSingleton
  }

  static getSingleton(): BarretenbergSync {
    if (!barretenbergSyncSingleton) {
      throw new Error("First call BarretenbergSync.initSingleton() on @aztec/bb.js module.")
    }
    return barretenbergSyncSingleton
  }

  getWasm(): BarretenbergWasmMain {
    return this.wasm
  }
}

// // Mock Barretenberg class (async version)
// export class Barretenberg {
//   constructor(worker?: any, wasm?: BarretenbergWasmMain, options?: BarretenbergOptions) {
//     throw new Error(
//       "Barretenberg initialization is not supported in React Native environments. " +
//         "WebAssembly operations are not available in React Native. " +
//         "Please use a remote service for cryptographic operations.",
//     )
//   }

//   static async new(options: BarretenbergOptions = {}): Promise<Barretenberg> {
//     throw new Error(
//       "Barretenberg creation is not supported in React Native environments. " +
//         "WebAssembly operations are not available in React Native. " +
//         "Please use a remote service for cryptographic operations.",
//     )
//   }

//   async getNumThreads(): Promise<number> {
//     throw new Error(
//       "Thread operations are not supported in React Native environments. Please use a remote service.",
//     )
//   }

//   async initSRSForCircuitSize(circuitSize: number): Promise<void> {
//     throw new Error(
//       "SRS operations are not supported in React Native environments. Please use a remote service.",
//     )
//   }

//   async initSRSClientIVC(srsSize: number): Promise<void> {
//     throw new Error(
//       "SRS operations are not supported in React Native environments. Please use a remote service.",
//     )
//   }

//   getDefaultSrsSize(): number {
//     throw new Error(
//       "SRS operations are not supported in React Native environments. Please use a remote service.",
//     )
//   }

//   async acirInitSRS(
//     bytecode: Uint8Array,
//     recursive: boolean,
//     honkRecursion: boolean,
//   ): Promise<void> {
//     throw new Error(
//       "ACIR operations are not supported in React Native environments. Please use a remote service.",
//     )
//   }

//   async destroy(): Promise<void> {
//     throw new Error(
//       "Barretenberg operations are not supported in React Native environments. Please use a remote service.",
//     )
//   }

//   getWasm(): BarretenbergWasmMain {
//     throw new Error(
//       "WASM access is not supported in React Native environments. Please use a remote service.",
//     )
//   }
// }

// // Default export
// export {
//   Barretenberg,
//   BarretenbergSync,
//   BarretenbergApiSync,
//   BarretenbergVerifier,
//   UltraHonkBackend,
//   AztecClientBackend,
//   Point,
//   Buffer32,
//   computeCommitment,
//   computeNullifier,
//   computeSecretHash,
// }

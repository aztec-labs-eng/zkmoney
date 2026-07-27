import { NitroModules } from 'react-native-nitro-modules';
import type { BBRN } from '../specs/BBRN.nitro.js';
import { Fr, Point, Buffer32 } from '../types/index.js';

/**
 * Get the Nitro HybridObject for Barretenberg operations.
 *
 * This replaces the legacy `globalThis.__bbnative` JSI binding with
 * Nitro's type-safe, auto-generated bridge.
 *
 * Key benefits:
 * - Zero-copy ArrayBuffer access (no more slice() calls)
 * - Type-safe interface (generated from BBRN.nitro.ts)
 * - Built-in Promise handling with background dispatch
 */
// Handle is per-instance now (constructor-injected) so a caller can bind a
// specific generation's Nitro HybridObject (e.g. 'BBRNV4' | 'BBRNV5').

/**
 * Helper to cast ArrayBufferLike to ArrayBuffer.
 * TypeScript's Uint8Array.buffer returns ArrayBufferLike (which includes SharedArrayBuffer),
 * but Nitro expects ArrayBuffer. This cast is safe since we never use SharedArrayBuffer.
 */
const toAB = (buf: ArrayBufferLike): ArrayBuffer => buf as ArrayBuffer;

/**
 * BarretenbergApiNative - TypeScript API for native Barretenberg operations.
 *
 * This class wraps the Nitro HybridObject and provides a type-safe API
 * for callers (foundation, prover, etc.).
 *
 * NOTE: With Nitro, we no longer need `buffer.slice()` calls!
 * Nitro handles ArrayBuffer zero-copy access natively.
 */
// Ambient handle for no-arg constructions (the Barretenberg singletons that upstream
// @aztec code and foundation crypto use). setBbGeneration re-points it at the canonical
// generation's image at boot; explicit per-generation constructions are unaffected.
// Pre-selection fallback = canonical generation. setBbGeneration re-points at boot.
let defaultHybridObjectName = 'BBRNV5';

export function setDefaultBBRNHybridObjectName(name: string): void {
  defaultHybridObjectName = name;
}

export function getDefaultBBRNHybridObjectName(): string {
  return defaultHybridObjectName;
}

export class BarretenbergApiNative {
  private readonly bbrn: BBRN;
  /** Resolved Nitro handle this api is bound to — generation-dependent consumers (grumpkin CRS) key off it. */
  readonly hybridObjectName: string;

  /**
   * @param hybridObjectName Nitro HybridObject to bind. Defaults to the ambient
   * generation handle (see setBbGeneration). For the dual-generation runtime, pass
   * the per-generation name ('BBRNV4' | 'BBRNV5') so proving binds that generation's
   * bb image.
   */
  constructor(hybridObjectName?: string) {
    this.hybridObjectName = hybridObjectName ?? defaultHybridObjectName;
    this.bbrn = NitroModules.createHybridObject<BBRN>(this.hybridObjectName);
  }

  async pedersenCommit(inputsBuffer: Fr[], ctxIndex: number): Promise<Point> {
    // Concatenate Fr buffers
    const inputBytes = new Uint8Array(inputsBuffer.length * 32);
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32);
    }

    // Pass ArrayBuffer directly — Nitro handles zero-copy!
    const resultAB = await this.bbrn.pedersenCommit(toAB(inputBytes.buffer), ctxIndex);
    return Point.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
  }

  async pedersenHash(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32);
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32);
    }

    const resultAB = await this.bbrn.pedersenHash(toAB(inputBytes.buffer), hashIndex);
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
  }

  async pedersenHashes(inputsBuffer: Fr[], hashIndex: number): Promise<Fr> {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32);
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32);
    }

    const resultAB = await this.bbrn.pedersenHashes(toAB(inputBytes.buffer), hashIndex);
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
  }

  async pedersenHashBuffer(inputBuffer: Uint8Array, hashIndex: number): Promise<Fr> {
    const resultAB = await this.bbrn.pedersenHashBuffer(toAB(inputBuffer.buffer), hashIndex);
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
  }

  async poseidon2Hash(inputsBuffer: Fr[]): Promise<Fr> {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32);
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32);
    }

    // console.log(`[bb-rn:poseidon2Hash] fields=${inputsBuffer.length} totalBytes=${inputBytes.byteLength}`);
    try {
      const resultAB = await this.bbrn.poseidon2Hash(toAB(inputBytes.buffer));
      // console.log(`[bb-rn:poseidon2Hash] OK resultLen=${resultAB.byteLength}`);
      return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
    } catch (e: any) {
      // console.error(`[bb-rn:poseidon2Hash] FAILED: ${e?.message ?? e}`);
      throw e;
    }
  }

  async poseidon2Hashes(inputsBuffer: Fr[]): Promise<Fr> {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32);
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32);
    }

    const resultAB = await this.bbrn.poseidon2Hashes(toAB(inputBytes.buffer));
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
  }

  async poseidon2Permutation(inputsBuffer: Fr[]): Promise<Fr[]> {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32);
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32);
    }

    const resultAB = await this.bbrn.poseidon2Permutation(toAB(inputBytes.buffer));
    const resultBytes = new Uint8Array(resultAB);

    // Parse: 4-byte length + Fr elements (32 bytes each)
    const count = new DataView(resultBytes.buffer, resultBytes.byteOffset, 4).getUint32(0, false);
    const frs: Fr[] = [];
    for (let i = 0; i < count; i++) {
      const offset = 4 + i * 32;
      frs.push(Fr.fromBuffer(Buffer.from(resultBytes.slice(offset, offset + 32))));
    }
    return frs;
  }

  async poseidon2HashAccumulate(inputsBuffer: Fr[]): Promise<Fr> {
    // Note: This uses poseidon2Hash internally
    return this.poseidon2Hash(inputsBuffer);
  }

  async blake2s(data: Uint8Array): Promise<Buffer32> {
    // blake2s is synchronous in Nitro (fast operation)
    const resultAB = this.bbrn.blake2s(toAB(data.buffer));
    return Buffer32.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
  }

  async blake2sToField(data: Uint8Array): Promise<Fr> {
    // blake2sToField is synchronous in Nitro (fast operation)
    const resultAB = this.bbrn.blake2sToField(toAB(data.buffer));
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)));
  }

  async aesEncryptBufferCbc(input: Uint8Array, iv: Uint8Array, key: Uint8Array, _length: number): Promise<Uint8Array> {
    const resultAB = await this.bbrn.aesEncryptBufferCbc(toAB(input.buffer), toAB(iv.buffer), toAB(key.buffer));
    return new Uint8Array(resultAB);
  }

  async aesDecryptBufferCbc(input: Uint8Array, iv: Uint8Array, key: Uint8Array, _length: number): Promise<Uint8Array> {
    const resultAB = await this.bbrn.aesDecryptBufferCbc(toAB(input.buffer), toAB(iv.buffer), toAB(key.buffer));
    return new Uint8Array(resultAB);
  }

  // MARK: BN254 Functions
  async bn254FrSqrt(fr: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.bn254FrSqrt(toAB(fr.buffer));
    return new Uint8Array(resultAB);
  }

  // MARK: Grumpkin Functions
  async eccGrumpkinMul(point: Buffer, scalar: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccGrumpkinMul(toAB(point.buffer), toAB(scalar.buffer));
    return new Uint8Array(resultAB);
  }

  async eccGrumpkinAdd(point1: Buffer, point2: Buffer): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccGrumpkinAdd(toAB(point1.buffer), toAB(point2.buffer));
    return new Uint8Array(resultAB);
  }

  async eccGrumpkinBatchMul(points: Buffer, scalars: Uint8Array, length: number): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccGrumpkinBatchMul(toAB(points.buffer), toAB(scalars.buffer), length);
    return new Uint8Array(resultAB);
  }

  async eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccGrumpkinGetRandomScalarModCircuitModulus();
    return new Uint8Array(resultAB);
  }

  async eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccGrumpkinReduce512BufferModCircuitModulus(toAB(uint512Buf.buffer));
    return new Uint8Array(resultAB);
  }

  // MARK: ECDSA Functions
  async ecdsaComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.ecdsaComputePublicKey(toAB(privateKey.buffer));
    return new Uint8Array(resultAB);
  }

  async ecdsaConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.ecdsaConstructSignature(toAB(msg.buffer), toAB(privateKey.buffer));
    return new Uint8Array(resultAB);
  }

  async ecdsaRecoverPublicKey(
    msg: Uint8Array,
    sigR: Uint8Array,
    sigS: Uint8Array,
    sigV: Uint8Array,
  ): Promise<Uint8Array> {
    const v = sigV[0]; // Extract single byte
    const resultAB = await this.bbrn.ecdsaRecoverPublicKeyFromSignature(
      toAB(msg.buffer),
      toAB(sigR.buffer),
      toAB(sigS.buffer),
      v,
    );
    return new Uint8Array(resultAB);
  }

  async ecdsaVerifySignature(
    msg: Uint8Array,
    publicKey: Uint8Array,
    sigR: Uint8Array,
    sigS: Uint8Array,
    sigV: Uint8Array,
  ): Promise<boolean> {
    const v = sigV[0]; // Extract single byte
    return await this.bbrn.ecdsaVerifySignature(
      toAB(msg.buffer),
      toAB(publicKey.buffer),
      toAB(sigR.buffer),
      toAB(sigS.buffer),
      v,
    );
  }

  // MARK: Schnorr Functions
  async schnorrComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.schnorrComputePublicKey(toAB(privateKey.buffer));
    return new Uint8Array(resultAB);
  }

  async schnorrConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.schnorrConstructSignature(toAB(msg.buffer), toAB(privateKey.buffer));
    return new Uint8Array(resultAB);
  }

  async schnorrVerifySignature(
    msg: Uint8Array,
    publicKey: Uint8Array,
    sigS: Uint8Array,
    sigE: Uint8Array,
  ): Promise<boolean> {
    // Must copy subarrays — .buffer returns the full backing ArrayBuffer,
    // not the slice. Without copying, both sigS.buffer and sigE.buffer
    // point to the same 64-byte buffer, and the C++ side reads [s,s] instead of [s,e].
    const sCopy = new Uint8Array(sigS).buffer;
    const eCopy = new Uint8Array(sigE).buffer;
    return await this.bbrn.schnorrVerifySignature(toAB(msg.buffer), toAB(publicKey.buffer), toAB(sCopy), toAB(eCopy));
  }

  // MARK: Secp256k1 Functions
  async eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccSecp256k1Mul(toAB(point.buffer), toAB(scalar.buffer));
    return new Uint8Array(resultAB);
  }

  async eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccSecp256k1GetRandomScalarModCircuitModulus();
    return new Uint8Array(resultAB);
  }

  async eccSecp256k1Reduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccSecp256k1Reduce512BufferModCircuitModulus(toAB(uint512Buf.buffer));
    return new Uint8Array(resultAB);
  }

  // MARK: SRS Functions

  /**
   * Initialize BN254 SRS from bundled .local file
   * @param bundlePath - Path to bn254.local in app bundle
   * @param numPoints - Number of points to use
   */
  async srsInitSrs(bundlePath: string, numPoints: number): Promise<void> {
    // srsInitSrs is synchronous in Nitro
    this.bbrn.srsInitSrs(bundlePath, numPoints);
  }

  /**
   * Initialize Grumpkin SRS from bundled .local file
   * @param bundlePath - Path to grumpkin.local in app bundle
   * @param numPoints - Number of points to use
   */
  async srsInitGrumpkinSrs(bundlePath: string, numPoints: number): Promise<void> {
    // srsInitGrumpkinSrs is synchronous in Nitro
    this.bbrn.srsInitGrumpkinSrs(bundlePath, numPoints);
  }

  // MARK: Proving (Chonk)

  /**
   * OPTIMIZED Aztec Client IVC Proving (Chonk)
   *
   * This version eliminates ~4 seconds of JS overhead by performing all
   * witness processing natively in Rust:
   * - Native gzip decompression (10-30x faster)
   * - Native hex parsing & witness serialization (50x faster)
   * - Single data transfer via JSI (vs multiple bridge crossings)
   *
   * @param rawStepsMsgpack MessagePack-encoded array of RawExecutionStep
   * @returns [proof, vk] tuple
   */
  async acirProveAztecClient(rawStepsMsgpack: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
    const { buffer, byteOffset, byteLength } = rawStepsMsgpack;
    const ab =
      byteOffset === 0 && byteLength === buffer.byteLength
        ? toAB(buffer)
        : (buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer);
    const [proofAB, vkAB] = await this.bbrn.chonkProve(ab);
    return [new Uint8Array(proofAB), new Uint8Array(vkAB)];
  }

  async acirVkAsFieldsMegaHonk(vkBuf: Uint8Array): Promise<Fr[]> {
    const resultAB = await this.bbrn.vkAsFieldsMegaHonk(toAB(vkBuf.buffer));
    const resultBuf = new Uint8Array(resultAB);

    // Parse: 4-byte length + Fr elements (32 bytes each)
    const count = new DataView(resultBuf.buffer, resultBuf.byteOffset, 4).getUint32(0, false);
    const frs: Fr[] = [];
    for (let i = 0; i < count; i++) {
      const offset = 4 + i * 32;
      frs.push(Fr.fromBuffer(Buffer.from(resultBuf.slice(offset, offset + 32))));
    }
    return frs;
  }

  async acirGatesAztecClient(ivcInputsBuf: Uint8Array): Promise<Uint8Array> {
    // IMPORTANT: Create a copy to ensure we pass only the actual data, not the entire underlying buffer.
    // The msgpack Encoder may return a Uint8Array view into a larger reused buffer, so passing
    // .buffer directly would include stale/garbage data outside the view's bounds.
    const inputCopy = new Uint8Array(ivcInputsBuf);
    const gatesAB = await this.bbrn.chonkGates(inputCopy.buffer);
    return new Uint8Array(gatesAB);
  }

  // MARK: ECDSA secp256r1 (Phase C)

  /**
   * ECDSA compute public key (secp256r1)
   * @param privateKey Private key (32 bytes)
   * @returns Public key (64 bytes)
   */
  async ecdsaSecp256r1ComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.ecdsaSecp256r1ComputePublicKey(toAB(privateKey.buffer));
    return new Uint8Array(resultAB);
  }

  /**
   * ECDSA construct signature (secp256r1)
   * @param message Message to sign
   * @param privateKey Private key (32 bytes)
   * @returns Signature (65 bytes: r + s + v)
   */
  async ecdsaSecp256r1ConstructSignature(message: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.ecdsaSecp256r1ConstructSignature(toAB(message.buffer), toAB(privateKey.buffer));
    return new Uint8Array(resultAB);
  }

  /**
   * ECDSA recover public key from signature (secp256r1)
   * @param message Original message
   * @param signature Signature (65 bytes: r + s + v)
   * @returns Public key (64 bytes)
   */
  async ecdsaSecp256r1RecoverPublicKey(message: Uint8Array, signature: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.ecdsaSecp256r1RecoverPublicKey(toAB(message.buffer), toAB(signature.buffer));
    return new Uint8Array(resultAB);
  }

  /**
   * ECDSA verify signature (secp256r1)
   * @param message Original message
   * @param publicKey Public key (64 bytes)
   * @param signature Signature (65 bytes: r + s + v)
   * @returns true if valid
   */
  async ecdsaSecp256r1VerifySignature(
    message: Uint8Array,
    publicKey: Uint8Array,
    signature: Uint8Array,
  ): Promise<boolean> {
    return this.bbrn.ecdsaSecp256r1VerifySignature(toAB(message.buffer), toAB(publicKey.buffer), toAB(signature.buffer));
  }

  // ============================================================================
  // BN254 Fq Field (Phase C)
  // ============================================================================

  /**
   * BN254 Fq (base field) square root
   * @param input Fq element (32 bytes)
   * @returns [exists, sqrt] where exists is boolean and sqrt is Fq (32 bytes), or null if no sqrt
   */
  async bn254FqSqrt(input: Uint8Array): Promise<{ exists: boolean; sqrt: Uint8Array }> {
    const resultAB = await this.bbrn.bn254FqSqrt(toAB(input.buffer));
    const resultBytes = new Uint8Array(resultAB);
    const exists = resultBytes[0] === 1;
    const sqrt = resultBytes.slice(1, 33);
    return { exists, sqrt };
  }

  // ============================================================================
  // BN254 G1 ECC (Phase C)
  // ============================================================================

  /**
   * BN254 G1 point multiplication
   * @param point G1 point (64 bytes)
   * @param scalar Fr scalar (32 bytes)
   * @returns G1 point (64 bytes)
   */
  async eccBn254G1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Uint8Array> {
    const resultAB = await this.bbrn.eccBn254G1Mul(toAB(point.buffer), toAB(scalar.buffer));
    return new Uint8Array(resultAB);
  }

  /**
   * BN254 G1 point addition
   * @param pointA First G1 point (64 bytes)
   * @param pointB Second G1 point (64 bytes)
   * @returns G1 point (64 bytes)
   */
  async eccBn254G1Add(pointA: Uint8Array, pointB: Uint8Array): Promise<Uint8Array> {
    throw new Error('eccBn254G1Add: not implemented in bbapi v4 (native stub returns false)');
  }

  /**
   * BN254 G1 point negation
   * @param point G1 point (64 bytes)
   * @returns Negated G1 point (64 bytes)
   */
  async eccBn254G1Neg(point: Uint8Array): Promise<Uint8Array> {
    throw new Error('eccBn254G1Neg: not implemented in bbapi v4 (native stub returns false)');
  }

  /**
   * BN254 G1 point equality check
   * @param pointA First G1 point (64 bytes)
   * @param pointB Second G1 point (64 bytes)
   * @returns true if equal
   */
  async eccBn254G1Eq(pointA: Uint8Array, pointB: Uint8Array): Promise<boolean> {
    throw new Error('eccBn254G1Eq: not implemented in bbapi v4 (native stub returns false)');
  }

  /**
   * Check if a point is on the BN254 G1 curve
   * @param point G1 point (64 bytes)
   * @returns true if on curve
   */
  async eccBn254G1IsOnCurve(point: Uint8Array): Promise<boolean> {
    return this.bbrn.eccBn254G1IsOnCurve(toAB(point.buffer));
  }

  // ============================================================================
  // BN254 G2 ECC (Phase C)
  // ============================================================================

  /**
   * BN254 G2 point multiplication
   * @param point G2 point (128 bytes)
   * @param scalar Fr scalar (32 bytes)
   * @returns G2 point (128 bytes)
   */
  // NOTE: Requires patched barretenberg-rs. Upstream Bn254G2Point is missing serde_bytes
  // on its [Vec<u8>; 2] fields, causing msgpack to serialize bytes as integer arrays
  // instead of bin32 blobs. Fix: add serde_array2_bytes to generated_types.rs.
  async eccBn254G2Mul(point: Uint8Array, scalar: Uint8Array): Promise<Uint8Array> {
    throw new Error('eccBn254G2Mul: implemented in bbapi v4 but has bugs');
    const resultAB = await this.bbrn.eccBn254G2Mul(toAB(point.buffer), toAB(scalar.buffer));
    return new Uint8Array(resultAB);
  }

  /**
   * BN254 G2 point addition
   * @param pointA First G2 point (128 bytes)
   * @param pointB Second G2 point (128 bytes)
   * @returns G2 point (128 bytes)
   */
  async eccBn254G2Add(pointA: Uint8Array, pointB: Uint8Array): Promise<Uint8Array> {
    throw new Error('eccBn254G2Add: not implemented in bbapi v4 (native stub returns false)');
  }

  /**
   * BN254 G2 point negation
   * @param point G2 point (128 bytes)
   * @returns Negated G2 point (128 bytes)
   */
  async eccBn254G2Neg(point: Uint8Array): Promise<Uint8Array> {
    throw new Error('eccBn254G2Neg: not implemented in bbapi v4 (native stub returns false)');
  }

  /**
   * BN254 G2 point equality check
   * @param pointA First G2 point (128 bytes)
   * @param pointB Second G2 point (128 bytes)
   * @returns true if equal
   */
  async eccBn254G2Eq(pointA: Uint8Array, pointB: Uint8Array): Promise<boolean> {
    throw new Error('eccBn254G2Eq: not implemented in bbapi v4 (native stub returns false)');
  }

  // MARK: UltraHonk Circuit Proving

  /**
   * Prove a standalone ACIR circuit with UltraHonk backend.
   *
   * @param bytecode Circuit bytecode (gzipped or raw)
   * @param witness Binary witness data
   * @returns MessagePack-serialized response containing proof fields, public inputs, and vk
   */
  async circuitProve(bytecode: Uint8Array, witness: Uint8Array): Promise<Uint8Array> {
    const { buffer: bBuf, byteOffset: bOff, byteLength: bLen } = bytecode;
    const bytecodeAB =
      bOff === 0 && bLen === bBuf.byteLength ? toAB(bBuf) : (bBuf.slice(bOff, bOff + bLen) as ArrayBuffer);

    const { buffer: wBuf, byteOffset: wOff, byteLength: wLen } = witness;
    const witnessAB =
      wOff === 0 && wLen === wBuf.byteLength ? toAB(wBuf) : (wBuf.slice(wOff, wOff + wLen) as ArrayBuffer);

    const resultAB = await this.bbrn.circuitProve(bytecodeAB, witnessAB);
    return new Uint8Array(resultAB);
  }

  /**
   * circuitProve with explicit proof-system settings. `oracleHashType`
   * "poseidon2" | "keccak"; `disableZk` true produces the no-zk flavor EVM
   * HonkVerifiers expect. Requires a native framework built with
   * `bb_circuit_prove_flavored`; older frameworks lack it (see hasCircuitProveFlavored).
   */
  async circuitProveFlavored(
    bytecode: Uint8Array,
    witness: Uint8Array,
    oracleHashType: string,
    disableZk: boolean,
  ): Promise<Uint8Array> {
    const { buffer: bBuf, byteOffset: bOff, byteLength: bLen } = bytecode;
    const bytecodeAB =
      bOff === 0 && bLen === bBuf.byteLength ? toAB(bBuf) : (bBuf.slice(bOff, bOff + bLen) as ArrayBuffer);

    const { buffer: wBuf, byteOffset: wOff, byteLength: wLen } = witness;
    const witnessAB =
      wOff === 0 && wLen === wBuf.byteLength ? toAB(wBuf) : (wBuf.slice(wOff, wOff + wLen) as ArrayBuffer);

    const resultAB = await this.bbrn.circuitProveFlavored(bytecodeAB, witnessAB, oracleHashType, disableZk);
    return new Uint8Array(resultAB);
  }

  hasCircuitProveFlavored(): boolean {
    return typeof (this.bbrn as { circuitProveFlavored?: unknown }).circuitProveFlavored === 'function';
  }

  /**
   * Verify a standalone ACIR circuit proof with UltraHonk backend.
   *
   * @param vk Verification key buffer
   * @param publicInputs Concatenated public input fields (32 bytes each)
   * @param proof Concatenated proof fields (32 bytes each)
   * @returns true if proof is valid
   */
  async circuitVerify(vk: Uint8Array, publicInputs: Uint8Array, proof: Uint8Array): Promise<boolean> {
    return this.bbrn.circuitVerify(toAB(vk.buffer), toAB(publicInputs.buffer), toAB(proof.buffer));
  }
}

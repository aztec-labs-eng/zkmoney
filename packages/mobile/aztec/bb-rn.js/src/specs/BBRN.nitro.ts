import type { HybridObject } from 'react-native-nitro-modules';

/**
 * Nitro HybridObject interface for Barretenberg cryptographic library.
 *
 * This is the source-of-truth for the JS↔native boundary.
 * Running `npx nitro-codegen` generates C++ specs from this interface.
 *
 * Key design decisions:
 * - All buffer inputs use ArrayBuffer (Nitro handles zero-copy access)
 * - Async methods return Promise<T> (dispatched to background thread)
 * - Sync methods (blake2s, etc.) are for fast operations only
 * - Uses "chonk" naming (replaces legacy "clientIvc" names)
 */
export interface BBRN extends HybridObject<{ ios: 'c++' }> {
  // ============================================================================
  // SRS Initialization
  // ============================================================================

  /**
   * Initialize BN254 SRS from bundled .local file
   * @param path Path to bn254.local file in app bundle
   * @param numPoints Number of SRS points to use
   */
  srsInitSrs(path: string, numPoints: number): void;

  /**
   * Initialize Grumpkin SRS from bundled .local file
   * @param path Path to grumpkin.local file in app bundle
   * @param numPoints Number of SRS points to use
   */
  srsInitGrumpkinSrs(path: string, numPoints: number): void;

  // ============================================================================
  // Proving (Chonk - renamed from ClientIVC)
  // ============================================================================

  /**
   * OPTIMIZED Aztec Client IVC Proving
   *
   * Performs all witness processing natively in Rust:
   * - Native gzip decompression (10-30x faster)
   * - Native hex parsing & witness serialization (50x faster)
   * - Single data transfer via JSI
   *
   * @param rawStepsMsgpack MessagePack-encoded array of RawExecutionStep
   * @returns [proof, vk] tuple as ArrayBuffers
   */
  chonkProve(rawStepsMsgpack: ArrayBuffer): Promise<[ArrayBuffer, ArrayBuffer]>;

  /**
   * Get gate count for Aztec client circuit
   * @param ivcInputs IVC inputs buffer
   * @returns Gate count data as ArrayBuffer
   */
  chonkGates(ivcInputs: ArrayBuffer): Promise<ArrayBuffer>;

  // ============================================================================
  // Verification Key Serialization
  // ============================================================================

  /**
   * Convert verification key to field elements (Mega Honk)
   * @param vk Verification key buffer
   * @returns ArrayBuffer with format: [count: 4 bytes BE] [Fr: 32 bytes]...
   */
  vkAsFieldsMegaHonk(vk: ArrayBuffer): Promise<ArrayBuffer>;

  // ============================================================================
  // Pedersen
  // ============================================================================

  /**
   * Pedersen commitment
   * @param inputs Concatenated Fr inputs (32 bytes each)
   * @param ctxIndex Context index
   * @returns Point (64 bytes)
   */
  pedersenCommit(inputs: ArrayBuffer, ctxIndex: number): Promise<ArrayBuffer>;

  /**
   * Pedersen hash
   * @param inputs Concatenated Fr inputs (32 bytes each)
   * @param hashIndex Hash index
   * @returns Fr (32 bytes)
   */
  pedersenHash(inputs: ArrayBuffer, hashIndex: number): Promise<ArrayBuffer>;

  /**
   * Pedersen hashes (multiple pairs)
   * @param inputs Concatenated Fr inputs (32 bytes each)
   * @param hashIndex Hash index
   * @returns Fr (32 bytes)
   */
  pedersenHashes(inputs: ArrayBuffer, hashIndex: number): Promise<ArrayBuffer>;

  /**
   * Pedersen hash buffer (raw bytes)
   * @param inputs Raw byte buffer
   * @param hashIndex Hash index
   * @returns Fr (32 bytes)
   */
  pedersenHashBuffer(inputs: ArrayBuffer, hashIndex: number): Promise<ArrayBuffer>;

  // ============================================================================
  // Poseidon2
  // ============================================================================

  /**
   * Poseidon2 hash
   * @param inputs Concatenated Fr inputs (32 bytes each)
   * @returns Fr (32 bytes)
   */
  poseidon2Hash(inputs: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * Poseidon2 hashes (multiple)
   * @param inputs Concatenated Fr inputs (32 bytes each)
   * @returns ArrayBuffer with format: [count: 4 bytes BE] [Fr: 32 bytes]...
   */
  poseidon2Hashes(inputs: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * Poseidon2 permutation
   * @param inputs Concatenated Fr inputs (32 bytes each)
   * @returns ArrayBuffer with format: [count: 4 bytes BE] [Fr: 32 bytes]...
   */
  poseidon2Permutation(inputs: ArrayBuffer): Promise<ArrayBuffer>;

  // ============================================================================
  // Blake2s
  // ============================================================================

  /**
   * Blake2s hash (sync - fast operation)
   * @param input Input data
   * @returns 32 bytes hash
   */
  blake2s(input: ArrayBuffer): ArrayBuffer;

  /**
   * Blake2s to field element (sync - fast operation)
   * @param input Input data
   * @returns Fr (32 bytes)
   */
  blake2sToField(input: ArrayBuffer): ArrayBuffer;

  // ============================================================================
  // AES-128-CBC
  // ============================================================================

  /**
   * AES-128-CBC encryption
   * @param input Plaintext
   * @param iv IV (16 bytes)
   * @param key Key (16 bytes)
   * @returns Ciphertext
   */
  aesEncryptBufferCbc(input: ArrayBuffer, iv: ArrayBuffer, key: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * AES-128-CBC decryption
   * @param input Ciphertext
   * @param iv IV (16 bytes)
   * @param key Key (16 bytes)
   * @returns Plaintext
   */
  aesDecryptBufferCbc(input: ArrayBuffer, iv: ArrayBuffer, key: ArrayBuffer): Promise<ArrayBuffer>;

  // ============================================================================
  // BN254 Field Operations
  // ============================================================================

  /**
   * BN254 field element square root
   * @param fr Fr (32 bytes)
   * @returns 33 bytes: [1 byte: has_sqrt] [32 bytes: sqrt if exists]
   */
  bn254FrSqrt(fr: ArrayBuffer): Promise<ArrayBuffer>;

  // ============================================================================
  // Grumpkin ECC
  // ============================================================================

  /**
   * Grumpkin point multiplication
   * @param point Point (64 bytes)
   * @param scalar Scalar (32 bytes)
   * @returns Point (64 bytes)
   */
  eccGrumpkinMul(point: ArrayBuffer, scalar: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * Grumpkin point addition
   * @param pointA Point A (64 bytes)
   * @param pointB Point B (64 bytes)
   * @returns Point (64 bytes)
   */
  eccGrumpkinAdd(pointA: ArrayBuffer, pointB: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * Grumpkin batch point multiplication
   * @param points Concatenated points (64 bytes each)
   * @param scalar Scalar (32 bytes)
   * @param numPoints Number of points
   * @returns Concatenated result points
   */
  eccGrumpkinBatchMul(points: ArrayBuffer, scalar: ArrayBuffer, numPoints: number): Promise<ArrayBuffer>;

  /**
   * Get random scalar mod circuit modulus (Grumpkin)
   * @returns Fr (32 bytes)
   */
  eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<ArrayBuffer>;

  /**
   * Reduce 512-bit buffer mod circuit modulus (Grumpkin)
   * @param uint512Buf 64 bytes
   * @returns Fr (32 bytes)
   */
  eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf: ArrayBuffer): Promise<ArrayBuffer>;

  // ============================================================================
  // ECDSA secp256k1
  // ============================================================================

  /**
   * ECDSA compute public key (secp256k1)
   * @param privateKey Private key (32 bytes)
   * @returns Public key (64 bytes)
   */
  ecdsaComputePublicKey(privateKey: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * ECDSA construct signature (secp256k1)
   * @param message Message to sign
   * @param privateKey Private key (32 bytes)
   * @returns Signature (65 bytes: r + s + v)
   */
  ecdsaConstructSignature(message: ArrayBuffer, privateKey: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * ECDSA recover public key from signature (secp256k1)
   * @param message Original message
   * @param sigR R component (32 bytes)
   * @param sigS S component (32 bytes)
   * @param sigV V component (1 byte as number)
   * @returns Public key (64 bytes)
   */
  ecdsaRecoverPublicKeyFromSignature(
    message: ArrayBuffer,
    sigR: ArrayBuffer,
    sigS: ArrayBuffer,
    sigV: number,
  ): Promise<ArrayBuffer>;

  /**
   * ECDSA verify signature (secp256k1)
   * @param message Original message
   * @param publicKey Public key (64 bytes)
   * @param sigR R component (32 bytes)
   * @param sigS S component (32 bytes)
   * @param sigV V component (1 byte as number)
   * @returns true if valid
   */
  ecdsaVerifySignature(
    message: ArrayBuffer,
    publicKey: ArrayBuffer,
    sigR: ArrayBuffer,
    sigS: ArrayBuffer,
    sigV: number,
  ): Promise<boolean>;

  // ============================================================================
  // Schnorr
  // ============================================================================

  /**
   * Schnorr compute public key
   * @param privateKey Private key (32 bytes)
   * @returns Public key (64 bytes)
   */
  schnorrComputePublicKey(privateKey: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * Schnorr construct signature
   * @param message Message to sign
   * @param privateKey Private key (32 bytes)
   * @returns Signature (64 bytes: s + e)
   */
  schnorrConstructSignature(message: ArrayBuffer, privateKey: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * Schnorr verify signature
   * @param message Original message
   * @param publicKey Public key (64 bytes)
   * @param sigS S component (32 bytes)
   * @param sigE E component (32 bytes)
   * @returns true if valid
   */
  schnorrVerifySignature(
    message: ArrayBuffer,
    publicKey: ArrayBuffer,
    sigS: ArrayBuffer,
    sigE: ArrayBuffer,
  ): Promise<boolean>;

  // ============================================================================
  // Secp256k1 ECC
  // ============================================================================

  /**
   * Secp256k1 point multiplication
   * @param point Point (64 bytes)
   * @param scalar Scalar (32 bytes)
   * @returns Point (64 bytes)
   */
  eccSecp256k1Mul(point: ArrayBuffer, scalar: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * Get random scalar mod circuit modulus (Secp256k1)
   * @returns Fr (32 bytes)
   */
  eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<ArrayBuffer>;

  /**
   * Reduce 512-bit buffer mod circuit modulus (Secp256k1)
   * @param uint512Buf 64 bytes
   * @returns Fr (32 bytes)
   */
  eccSecp256k1Reduce512BufferModCircuitModulus(uint512Buf: ArrayBuffer): Promise<ArrayBuffer>;

  // ============================================================================
  // ECDSA secp256r1 (Phase C addition)
  // ============================================================================

  /**
   * ECDSA compute public key (secp256r1)
   * @param privateKey Private key (32 bytes)
   * @returns Public key (64 bytes)
   */
  ecdsaSecp256r1ComputePublicKey(privateKey: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * ECDSA construct signature (secp256r1)
   * @param message Message to sign
   * @param privateKey Private key (32 bytes)
   * @returns Signature (65 bytes: r + s + v)
   */
  ecdsaSecp256r1ConstructSignature(message: ArrayBuffer, privateKey: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * ECDSA recover public key from signature (secp256r1)
   * @param message Original message
   * @param signature Signature (65 bytes: r + s + v)
   * @returns Public key (64 bytes)
   */
  ecdsaSecp256r1RecoverPublicKey(message: ArrayBuffer, signature: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * ECDSA verify signature (secp256r1)
   * @param message Original message
   * @param publicKey Public key (64 bytes)
   * @param signature Signature (65 bytes: r + s + v)
   * @returns true if valid
   */
  ecdsaSecp256r1VerifySignature(message: ArrayBuffer, publicKey: ArrayBuffer, signature: ArrayBuffer): Promise<boolean>;

  // ============================================================================
  // BN254 Field Operations (Phase C)
  // ============================================================================

  /**
   * BN254 Fq (base field) square root
   * @param input Fq element (32 bytes)
   * @returns ArrayBuffer with format: [exists: 1 byte] [sqrt: 32 bytes] or null if no sqrt
   */
  bn254FqSqrt(input: ArrayBuffer): Promise<ArrayBuffer>;

  // ============================================================================
  // BN254 G1 Curve Operations (Phase C)
  // ============================================================================

  /**
   * BN254 G1 point multiplication
   * @param point G1 point (64 bytes)
   * @param scalar Fr scalar (32 bytes)
   * @returns G1 point (64 bytes)
   */
  eccBn254G1Mul(point: ArrayBuffer, scalar: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * BN254 G1 point addition
   * @param pointA First G1 point (64 bytes)
   * @param pointB Second G1 point (64 bytes)
   * @returns G1 point (64 bytes)
   */
  eccBn254G1Add(pointA: ArrayBuffer, pointB: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * BN254 G1 point negation
   * @param point G1 point (64 bytes)
   * @returns Negated G1 point (64 bytes)
   */
  eccBn254G1Neg(point: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * BN254 G1 point equality check
   * @param pointA First G1 point (64 bytes)
   * @param pointB Second G1 point (64 bytes)
   * @returns true if equal
   */
  eccBn254G1Eq(pointA: ArrayBuffer, pointB: ArrayBuffer): Promise<boolean>;

  /**
   * Check if a point is on the BN254 G1 curve
   * @param point G1 point (64 bytes)
   * @returns true if on curve
   */
  eccBn254G1IsOnCurve(point: ArrayBuffer): Promise<boolean>;

  // ============================================================================
  // BN254 G2 Curve Operations (Phase C)
  // ============================================================================

  /**
   * BN254 G2 point multiplication
   * @param point G2 point (128 bytes)
   * @param scalar Fr scalar (32 bytes)
   * @returns G2 point (128 bytes)
   */
  eccBn254G2Mul(point: ArrayBuffer, scalar: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * BN254 G2 point addition
   * @param pointA First G2 point (128 bytes)
   * @param pointB Second G2 point (128 bytes)
   * @returns G2 point (128 bytes)
   */
  eccBn254G2Add(pointA: ArrayBuffer, pointB: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * BN254 G2 point negation
   * @param point G2 point (128 bytes)
   * @returns Negated G2 point (128 bytes)
   */
  eccBn254G2Neg(point: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * BN254 G2 point equality check
   * @param pointA First G2 point (128 bytes)
   * @param pointB Second G2 point (128 bytes)
   * @returns true if equal
   */
  eccBn254G2Eq(pointA: ArrayBuffer, pointB: ArrayBuffer): Promise<boolean>;

  // ============================================================================
  // UltraHonk Circuit Proving (standalone Noir circuits)
  // ============================================================================

  /**
   * Prove a standalone ACIR circuit with UltraHonk backend.
   *
   * @param bytecode Circuit bytecode (gzipped or raw)
   * @param witness Binary witness data
   * @returns MessagePack-serialized CircuitProveResponse containing:
   *          proof (Vec<Vec<u8>>), public_inputs (Vec<Vec<u8>>), vk
   */
  circuitProve(bytecode: ArrayBuffer, witness: ArrayBuffer): Promise<ArrayBuffer>;

  /**
   * circuitProve with explicit proof-system settings.
   *
   * @param oracleHashType "poseidon2" | "keccak" (keccak for EVM verifiers)
   * @param disableZk true for the no-zk flavor EVM HonkVerifiers expect
   */
  circuitProveFlavored(
    bytecode: ArrayBuffer,
    witness: ArrayBuffer,
    oracleHashType: string,
    disableZk: boolean,
  ): Promise<ArrayBuffer>;

  /**
   * Verify a standalone ACIR circuit proof with UltraHonk backend.
   *
   * @param vk Verification key buffer
   * @param publicInputs Concatenated public input fields (32 bytes each)
   * @param proof Concatenated proof fields (32 bytes each)
   * @returns true if proof is valid
   */
  circuitVerify(vk: ArrayBuffer, publicInputs: ArrayBuffer, proof: ArrayBuffer): Promise<boolean>;
}

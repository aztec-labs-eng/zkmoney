import {
  BarretenbergApiNative,
  getDefaultBBRNHybridObjectName,
  setDefaultBBRNHybridObjectName,
} from '../barretenberg_api/index.js';
import { Crs } from '../crs/rn/index.js';
import { unpack } from 'msgpackr';
import type { ChonkProofFields } from '../proof/index.js';
import { Fr } from '../types/index.js';
import { createDebugLogger } from '../log/index.js';

let barretenbergNativeSingletonPromise: Promise<BarretenbergNative> | undefined;
let barretenbergNativeSingleton: BarretenbergNative | undefined;
let barretenbergSingletonPromise: Promise<Barretenberg> | undefined;
let barretenbergSingleton: Barretenberg | undefined;

/**
 * Bind the ambient (no-arg) BBRN handle to a generation's native image ('BBRNV4' | 'BBRNV5')
 * and drop any singleton constructed before the generation was selected so the next use
 * rebinds. Called by the generation toolchain at PXE init, alongside setNoircGeneration /
 * setHonkGeneration.
 */
export function setBbGeneration(hybridObjectName: string): void {
  setDefaultBBRNHybridObjectName(hybridObjectName);
  barretenbergNativeSingletonPromise = undefined;
  barretenbergNativeSingleton = undefined;
  barretenbergSingletonPromise = undefined;
  barretenbergSingleton = undefined;
}
let barretenbergSyncSingletonPromise: Promise<BarretenbergSync> | undefined;
let barretenbergSyncSingleton: BarretenbergSync | undefined;

type BarretenbergLogger = (msg: string) => void;
type BarretenbergOptions = { logger?: BarretenbergLogger } | BarretenbergLogger;
type FieldInput = { inputs: Uint8Array[] };
type PointOutput = { x: Uint8Array; y: Uint8Array };

const getLogger = (options: BarretenbergOptions = {}) => (typeof options === 'function' ? options : options.logger);

const exactBytes = (value: Uint8Array) => new Uint8Array(value);
const concatExact = (chunks: Uint8Array[]) => {
  const output = Buffer.alloc(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
};
const toFr = (value: Uint8Array) => Fr.fromBuffer(Buffer.from(value));
const pointFromBytes = (bytes: Uint8Array): PointOutput => ({
  x: bytes.slice(0, 32),
  y: bytes.slice(32, 64),
});

export class BarretenbergNative extends BarretenbergApiNative {
  private constructor() {
    super();
  }

  private static async new(logger: (msg: string) => void = createDebugLogger('bb_native_sync')) {
    logger('Initializing Barretenberg with JSI bridge');
    return new BarretenbergNative();
  }

  static async initSingleton(logger: (msg: string) => void = createDebugLogger('bb_native_sync')) {
    if (!barretenbergNativeSingletonPromise) {
      // console.log("BarretenbergNative.new(...) called")
      barretenbergNativeSingletonPromise = BarretenbergNative.new(logger);
    }

    barretenbergNativeSingleton = await barretenbergNativeSingletonPromise;
    // console.log("BarretenbergNative.initSingleton(...) returned")
    return barretenbergNativeSingleton;
  }
}

export class Barretenberg {
  private constructor(private readonly native: BarretenbergNative) {}

  static async new(options: BarretenbergOptions = {}): Promise<Barretenberg> {
    const native = await BarretenbergNative.initSingleton(getLogger(options));
    return new Barretenberg(native);
  }

  static async initSingleton(options: BarretenbergOptions = {}): Promise<Barretenberg> {
    if (!barretenbergSingletonPromise) {
      barretenbergSingletonPromise = Barretenberg.new(options);
    }

    try {
      barretenbergSingleton = await barretenbergSingletonPromise;
      return barretenbergSingleton;
    } catch (error) {
      barretenbergSingleton = undefined;
      barretenbergSingletonPromise = undefined;
      throw error;
    }
  }

  static async destroySingleton() {
    barretenbergSingleton = undefined;
    barretenbergSingletonPromise = undefined;
  }

  static getSingleton(): Barretenberg {
    if (!barretenbergSingleton) {
      throw new Error('First call Barretenberg.initSingleton() on @aztec/bb.js module.');
    }
    return barretenbergSingleton;
  }

  async destroy() {}

  async poseidon2Hash(input: FieldInput) {
    const hash = await this.native.poseidon2Hash(input.inputs.map(toFr));
    return { hash: hash.toBuffer() };
  }

  async poseidon2Permutation(input: FieldInput) {
    const outputs = await this.native.poseidon2Permutation(input.inputs.map(toFr));
    return { outputs: outputs.map(output => output.toBuffer()) };
  }

  async blake2s(input: { data: Uint8Array }) {
    const hash = await this.native.blake2s(exactBytes(input.data));
    return { hash: hash.toBuffer() };
  }

  async blake2sToField(input: { data: Uint8Array }) {
    const field = await this.native.blake2sToField(exactBytes(input.data));
    return { field: field.toBuffer() };
  }

  async megaVkAsFields(input: { verificationKey: Uint8Array }) {
    const fields = await this.native.acirVkAsFieldsMegaHonk(exactBytes(input.verificationKey));
    return { fields: fields.map(field => field.toBuffer()) };
  }

  async pedersenCommit(input: { inputs: Uint8Array[]; hashIndex: number }) {
    const point = await this.native.pedersenCommit(input.inputs.map(toFr), input.hashIndex);
    return { point: { x: point.x.toBuffer(), y: point.y.toBuffer() } };
  }

  async pedersenHash(input: { inputs: Uint8Array[]; hashIndex: number }) {
    const hash = await this.native.pedersenHash(input.inputs.map(toFr), input.hashIndex);
    return { hash: hash.toBuffer() };
  }

  async pedersenHashBuffer(input: { input: Uint8Array; hashIndex: number }) {
    const hash = await this.native.pedersenHashBuffer(exactBytes(input.input), input.hashIndex);
    return { hash: hash.toBuffer() };
  }

  async aesEncrypt(input: { plaintext: Uint8Array; iv: Uint8Array; key: Uint8Array; length: number }) {
    const ciphertext = await this.native.aesEncryptBufferCbc(
      exactBytes(input.plaintext),
      exactBytes(input.iv),
      exactBytes(input.key),
      input.length,
    );
    return { ciphertext };
  }

  async aesDecrypt(input: { ciphertext: Uint8Array; iv: Uint8Array; key: Uint8Array; length: number }) {
    const plaintext = await this.native.aesDecryptBufferCbc(
      exactBytes(input.ciphertext),
      exactBytes(input.iv),
      exactBytes(input.key),
      input.length,
    );
    return { plaintext };
  }

  async grumpkinMul(input: { point: PointOutput; scalar: Uint8Array }) {
    const point = await this.native.eccGrumpkinMul(
      concatExact([input.point.x, input.point.y]),
      exactBytes(input.scalar),
    );
    return { point: pointFromBytes(point) };
  }

  async grumpkinAdd(input: { pointA: PointOutput; pointB: PointOutput }) {
    const point = await this.native.eccGrumpkinAdd(
      concatExact([input.pointA.x, input.pointA.y]),
      concatExact([input.pointB.x, input.pointB.y]),
    );
    return { point: pointFromBytes(point) };
  }

  async grumpkinBatchMul(input: { points: PointOutput[]; scalar: Uint8Array }) {
    const points = concatExact(input.points.flatMap(point => [point.x, point.y]));
    const output = await this.native.eccGrumpkinBatchMul(points, exactBytes(input.scalar), input.points.length);
    const parsed: PointOutput[] = [];
    for (let i = 0; i < output.length; i += 64) {
      parsed.push(pointFromBytes(output.slice(i, i + 64)));
    }
    return { points: parsed };
  }

  async grumpkinGetRandomFr(_input: { dummy: number }) {
    const value = await this.native.eccGrumpkinGetRandomScalarModCircuitModulus();
    return { value };
  }

  async grumpkinReduce512(input: { input: Uint8Array }) {
    const value = await this.native.eccGrumpkinReduce512BufferModCircuitModulus(exactBytes(input.input));
    return { value };
  }
}

class UnsupportedBackend {
  constructor(name: string) {
    throw new Error(
      `${name} is unavailable on the mobile @aztec/bb.js fork. Use the native mobile prover ` +
        'runtime for device proving or package the generation-pinned native backend first.',
    );
  }
}

// SRS init once per generation handle (mirrors noir-prover's getBB).
const honkApiByName = new Map<string, BarretenbergApiNative>();
const honkSrsReady = new Set<string>();
async function getHonkApi(): Promise<BarretenbergApiNative> {
  const name = getDefaultBBRNHybridObjectName();
  let api = honkApiByName.get(name);
  if (!api) {
    api = new BarretenbergApiNative(name);
    honkApiByName.set(name, api);
  }
  if (!honkSrsReady.has(name)) {
    await Crs.new(2 ** 20, undefined, api);
    honkSrsReady.add(name);
  }
  return api;
}

const base64ToBytes = (base64: string): Uint8Array => {
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
};

const toHex = (bytes: Uint8Array): string =>
  '0x' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

/**
 * Standalone-circuit UltraHonk prover over the native bb backend (upstream runs
 * WASM here). The witness is the flat binary from this fork's
 * `compressWitnessStack` (acvm_rn_js), NOT upstream's gzipped bincode stack.
 * EVM verifier targets need a native framework with `circuitProveFlavored`
 * (keccak oracle / no-zk); the poseidon2 default works on any framework.
 */
export class UltraHonkBackend {
  private readonly bytecode: Uint8Array;

  constructor(acirBytecodeBase64: string, _backend?: unknown, _options?: unknown) {
    this.bytecode = base64ToBytes(acirBytecodeBase64);
  }

  async generateProof(
    compressedWitness: Uint8Array,
    options?: { verifierTarget?: string; keccak?: boolean; keccakZK?: boolean },
  ): Promise<{ proof: Uint8Array; publicInputs: string[] }> {
    const target = options?.verifierTarget ?? (options?.keccak || options?.keccakZK ? 'evm' : undefined);
    const oracleHashType = target?.startsWith('evm') || options?.keccak || options?.keccakZK ? 'keccak' : 'poseidon2';
    const disableZk = target === 'evm-no-zk' || (options?.keccak === true && !options?.keccakZK);

    const api = await getHonkApi();
    let resultBinary: Uint8Array;
    if (oracleHashType === 'poseidon2' && !disableZk) {
      resultBinary = await api.circuitProve(this.bytecode, compressedWitness);
    } else if (api.hasCircuitProveFlavored()) {
      resultBinary = await api.circuitProveFlavored(this.bytecode, compressedWitness, oracleHashType, disableZk);
    } else {
      throw new Error(
        `UltraHonkBackend: the packaged native framework has no circuitProveFlavored — rebuild the ` +
          `bb native forks (pnpm build:native) to prove the ${oracleHashType}${disableZk ? '/no-zk' : ''} flavor.`,
      );
    }

    // msgpack CircuitProveResponse: positional [public_inputs, proof, vk] or named map.
    const decoded = unpack(resultBinary);
    const publicInputFields: Uint8Array[] = Array.isArray(decoded) ? decoded[0] : decoded.public_inputs;
    const proofFields: Uint8Array[] = Array.isArray(decoded) ? decoded[1] : decoded.proof;

    const proof = new Uint8Array(proofFields.reduce((n, f) => n + f.length, 0));
    let off = 0;
    for (const f of proofFields) {
      proof.set(f, off);
      off += f.length;
    }
    return { proof, publicInputs: publicInputFields.map(toHex) };
  }

  async destroy(): Promise<void> {}
}

export class UltraHonkVerifierBackend extends UnsupportedBackend {
  constructor() {
    super('UltraHonkVerifierBackend');
  }
}

export class AztecClientBackend extends UnsupportedBackend {
  constructor() {
    super('AztecClientBackend');
  }
}

import { BN254_FR_MODULUS, BN254_FQ_MODULUS, sqrtResponse } from './sync_sqrt.js';

// ponytail: BarretenbergSync shim — the mobile build has no sync WASM Barretenberg.
// v4 packages import @aztec/foundation/crypto/sync at module load, which calls
// initSingleton(). Field sqrt (bn254FrSqrt/bn254FqSqrt) is implemented in pure JS
// because upstream foundation's Fr/Fq.sqrt drive it synchronously during tagged-log
// sync; everything else remains unavailable on mobile.
// Upgrade path if a compressed proof ever must be decompressed on-device: add a
// synchronous native chonkDecompressProof binding (Rust-v5 crate + BBRN nitro spec)
// and route this through it.
export class BarretenbergSync {
  static async new(): Promise<BarretenbergSync> {
    return new BarretenbergSync();
  }

  static async initSingleton(): Promise<BarretenbergSync> {
    if (!barretenbergSyncSingletonPromise) {
      barretenbergSyncSingletonPromise = BarretenbergSync.new();
    }

    barretenbergSyncSingleton = await barretenbergSyncSingletonPromise;
    return barretenbergSyncSingleton;
  }

  static destroySingleton() {
    barretenbergSyncSingleton = undefined;
    barretenbergSyncSingletonPromise = undefined;
  }

  static getSingleton(): BarretenbergSync {
    if (!barretenbergSyncSingleton) {
      throw new Error('First call BarretenbergSync.initSingleton() on @aztec/bb.js module.');
    }
    return barretenbergSyncSingleton;
  }

  private unavailable(method: string): never {
    throw new Error(
      `${method} is unavailable on the mobile build: @aztec/bb.js native bindings are async. ` +
        'Use the mobile foundation async crypto paths or add a synchronous native binding.',
    );
  }

  poseidon2Hash(_input: unknown): never {
    return this.unavailable('BarretenbergSync.poseidon2Hash');
  }

  poseidon2Permutation(_input: unknown): never {
    return this.unavailable('BarretenbergSync.poseidon2Permutation');
  }

  pedersenCommit(_input: unknown): never {
    return this.unavailable('BarretenbergSync.pedersenCommit');
  }

  pedersenHash(_input: unknown): never {
    return this.unavailable('BarretenbergSync.pedersenHash');
  }

  pedersenHashBuffer(_input: unknown): never {
    return this.unavailable('BarretenbergSync.pedersenHashBuffer');
  }

  blake2s(_input: unknown): never {
    return this.unavailable('BarretenbergSync.blake2s');
  }

  blake2sToField(_input: unknown): never {
    return this.unavailable('BarretenbergSync.blake2sToField');
  }

  aesEncrypt(_input: unknown): never {
    return this.unavailable('BarretenbergSync.aesEncrypt');
  }

  aesDecrypt(_input: unknown): never {
    return this.unavailable('BarretenbergSync.aesDecrypt');
  }

  megaVkAsFields(_input: unknown): never {
    return this.unavailable('BarretenbergSync.megaVkAsFields');
  }

  grumpkinMul(_input: unknown): never {
    return this.unavailable('BarretenbergSync.grumpkinMul');
  }

  grumpkinAdd(_input: unknown): never {
    return this.unavailable('BarretenbergSync.grumpkinAdd');
  }

  grumpkinBatchMul(_input: unknown): never {
    return this.unavailable('BarretenbergSync.grumpkinBatchMul');
  }

  grumpkinGetRandomFr(_input: unknown): never {
    return this.unavailable('BarretenbergSync.grumpkinGetRandomFr');
  }

  grumpkinReduce512(_input: unknown): never {
    return this.unavailable('BarretenbergSync.grumpkinReduce512');
  }

  secp256k1Mul(_input: unknown): never {
    return this.unavailable('BarretenbergSync.secp256k1Mul');
  }

  secp256k1GetRandomFr(_input: unknown): never {
    return this.unavailable('BarretenbergSync.secp256k1GetRandomFr');
  }

  secp256k1Reduce512(_input: unknown): never {
    return this.unavailable('BarretenbergSync.secp256k1Reduce512');
  }

  bn254FrSqrt(input: { input: Uint8Array }): { isSquareRoot: boolean; value: Uint8Array } {
    return sqrtResponse(input.input, BN254_FR_MODULUS);
  }

  bn254FqSqrt(input: { input: Uint8Array }): { isSquareRoot: boolean; value: Uint8Array } {
    return sqrtResponse(input.input, BN254_FQ_MODULUS);
  }

  bn254G1Mul(_input: unknown): never {
    return this.unavailable('BarretenbergSync.bn254G1Mul');
  }

  bn254G2Mul(_input: unknown): never {
    return this.unavailable('BarretenbergSync.bn254G2Mul');
  }

  bn254G1IsOnCurve(_input: unknown): never {
    return this.unavailable('BarretenbergSync.bn254G1IsOnCurve');
  }

  bn254G1FromCompressed(_input: unknown): never {
    return this.unavailable('BarretenbergSync.bn254G1FromCompressed');
  }

  schnorrComputePublicKey(_input: unknown): never {
    return this.unavailable('BarretenbergSync.schnorrComputePublicKey');
  }

  schnorrConstructSignature(_input: unknown): never {
    return this.unavailable('BarretenbergSync.schnorrConstructSignature');
  }

  schnorrVerifySignature(_input: unknown): never {
    return this.unavailable('BarretenbergSync.schnorrVerifySignature');
  }

  ecdsaSecp256k1ComputePublicKey(_input: unknown): never {
    return this.unavailable('BarretenbergSync.ecdsaSecp256k1ComputePublicKey');
  }

  ecdsaSecp256r1ComputePublicKey(_input: unknown): never {
    return this.unavailable('BarretenbergSync.ecdsaSecp256r1ComputePublicKey');
  }

  ecdsaSecp256k1ConstructSignature(_input: unknown): never {
    return this.unavailable('BarretenbergSync.ecdsaSecp256k1ConstructSignature');
  }

  ecdsaSecp256r1ConstructSignature(_input: unknown): never {
    return this.unavailable('BarretenbergSync.ecdsaSecp256r1ConstructSignature');
  }

  ecdsaSecp256k1RecoverPublicKey(_input: unknown): never {
    return this.unavailable('BarretenbergSync.ecdsaSecp256k1RecoverPublicKey');
  }

  ecdsaSecp256r1RecoverPublicKey(_input: unknown): never {
    return this.unavailable('BarretenbergSync.ecdsaSecp256r1RecoverPublicKey');
  }

  ecdsaSecp256k1VerifySignature(_input: unknown): never {
    return this.unavailable('BarretenbergSync.ecdsaSecp256k1VerifySignature');
  }

  ecdsaSecp256r1VerifySignature(_input: unknown): never {
    return this.unavailable('BarretenbergSync.ecdsaSecp256r1VerifySignature');
  }

  chonkDecompressProof(_input: { compressedProof: Uint8Array }): { proof: ChonkProofFields } {
    throw new Error(
      'chonkDecompressProof is unavailable on the mobile build: compressed ChonkProof decompression ' +
        'needs sync WASM Barretenberg. Mobile proofs are produced uncompressed; add a native ' +
        'chonkDecompressProof binding if a compressed proof must be deserialized on-device.',
    );
  }
}

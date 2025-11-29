import { createLogger, type Logger } from '@aztec/foundation/log';
import type { CircuitSimulator } from '@aztec/simulator/client';
import type { PrivateExecutionStep } from '@aztec/stdlib/kernel';
import { Fr } from '@aztec/foundation/fields';
import { ClientIvcProofWithPublicInputs } from '@aztec/stdlib/proofs';
import { Encoder, Decoder } from 'msgpackr';
import { pack } from 'msgpackr';
import { ungzip } from 'pako';

import { BBPrivateKernelProver } from '../bb_private_kernel_prover.js';
import { BundleArtifactProvider } from '@aztec/noir-protocol-circuits-types/client/bundle';

// Import from bb-rn.js. We import direct source path to avoid ESM resolution pitfalls in workspace builds.
import { BarretenbergApiNative, Crs, GrumpkinCrs, type ProgressCallback } from '@aztec/bb.js';

// ============================================================================
// V1 API: Old path (kept for compatibility / fallback)
// ============================================================================

type RNExecutionStep = {
  functionName: string;
  bytecode: Uint8Array;
  witness: Uint8Array;
  vk: Uint8Array;
};

function packSteps(steps: RNExecutionStep[]): Uint8Array {
  return new Encoder({ useRecords: false }).pack(steps);
}

// ============================================================================
// V2 API: OPTIMIZED path (native witness processing!)
// ============================================================================

/**
 * Raw execution step for V2 API
 *
 * This format keeps data in its original form and lets Rust handle
 * all the expensive processing natively:
 * - bytecode stays gzipped (native ungzip is 10-30x faster)
 * - witness as binary (4 bytes index + 32 bytes field element per entry)
 *   This avoids slow MessagePack string encoding while keeping Rust fast
 */
type RawExecutionStep = {
  functionName: string;
  bytecodeGzipped: Uint8Array; // Keep compressed!
  witnessMapBinary: Uint8Array; // Binary: [u32 index, 32-byte field]* (fast to pack!)
  vk: Uint8Array;
};

/**
 * Convert WitnessMap to binary format for efficient MessagePack encoding
 *
 * Format: For each entry, write 4 bytes (index) + 32 bytes (field element)
 * This is fast to encode/decode and avoids MessagePack's string overhead
 *
 * @param witness - The witness map to convert (can contain Fr objects or hex strings)
 * @returns Binary buffer with all witness entries
 */
function witnessMapToBytes(witness: Map<number, string | Fr>): Uint8Array {
  const entries = Array.from(witness.entries());
  const buffer = new Uint8Array(entries.length * 36); // 4 bytes index + 32 bytes value
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  let offset = 0;
  for (const [index, value] of entries) {
    // Write index as big-endian u32
    view.setUint32(offset, index, false);
    offset += 4;

    // Convert value to 32 bytes
    let fieldBytes: Uint8Array;
    if (typeof value === 'string') {
      // Handle hex string (legacy path)
      const hex = value.startsWith('0x') ? value.slice(2) : value;
      const padded = hex.padStart(64, '0');
      fieldBytes = new Uint8Array(32);
      for (let i = 0; i < 32; i++) {
        fieldBytes[i] = parseInt(padded.substr(i * 2, 2), 16);
      }
    } else {
      // Handle Fr object (FAST PATH! - direct buffer access)
      fieldBytes = new Uint8Array(value.toBuffer());
    }

    // Write field bytes
    buffer.set(fieldBytes, offset);
    offset += 32;
  }

  return buffer;
}

/**
 * Prepare steps for V2 native API (minimal JS processing)
 *
 * This function does MINIMAL work in JS:
 * - Convert witness hex strings to binary (fast, ~200ms)
 * - Keep bytecode gzipped (Rust will ungzip)
 * - Pack as MessagePack for efficient transfer (~50ms for binary data)
 *
 * Heavy lifting (witness ACIR serialization, ungzip) happens in Rust!
 */
function prepareStepsForNativeV2(steps: PrivateExecutionStep[]): Uint8Array {
  const t0 = Date.now();
  const rawSteps: RawExecutionStep[] = steps.map(step => ({
    functionName: step.functionName,
    bytecodeGzipped: step.bytecode, // Keep compressed!
    witnessMapBinary: witnessMapToBytes(step.witness), // Convert to binary (fast!)
    vk: step.vk,
  }));
  // Fast for binary data!
  return pack(rawSteps);
}

function parseBigEndianU32Array(buffer: Uint8Array): number[] {
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = buffer.byteLength >>> 2;
  const out = new Array<number>(count);
  for (let i = 0, off = 0; i < count; i++, off += 4) out[i] = dv.getUint32(off, false);
  return out;
}

export class BBRNPrivateKernelProver extends BBPrivateKernelProver {
  private api = new BarretenbergApiNative();
  private crsInitialized = false;

  constructor(simulator: CircuitSimulator, log: Logger = createLogger('bb-prover:rn')) {
    super(new BundleArtifactProvider(), simulator, log);
  }

  /**
   * Ensures the CRS (Common Reference String) is initialized before proving.
   * The CRS is required by Barretenberg to generate zero-knowledge proofs.
   *
   * This downloads the CRS from Aztec's CDN and caches it locally on first use.
   * Subsequent calls will use the cached version.
   */
  private async ensureCRSInitialized(onProgress?: ProgressCallback): Promise<void> {
    if (this.crsInitialized) {
      return;
    }

    // console.log(`[BBRNPrivateKernelProver] 🔑 Initializing CRS...`)
    this.log.info('Initializing CRS for proving');

    try {
      // For ClientIVC (Aztec Client proving), we need both BN254 and Grumpkin CRS
      // The size 2^20 (1048576) is standard for Aztec circuits
      const srsSize = 2 ** 20; // ~2M points for BN254 (524 MB G1 data + 128 bytes G2)
      const grumpkinSize = 2 ** 16 + 1; // ~65537 points for Grumpkin (4 MB G1 data)

      // Pass this.api to enable bundle-first loading (eliminates 4.5s network download!)
      const crs = await Crs.new(srsSize, onProgress, this.api);

      // Only init from data if we didn't load from bundle (bundle loading handles init internally)
      if (crs.getG1Data().length > 0) {
        console.log(`[BBRNPrivateKernelProver] Initializing BN254 SRS in native library...`);
        await this.api.srsInitSrs(crs.getG1Data(), srsSize, crs.getG2Data());
      }

      const tGrLoadStart = Date.now();
      // Pass this.api to enable bundle-first loading
      const grumpkinCrs = await GrumpkinCrs.new(grumpkinSize, onProgress, this.api);

      // Only init from data if we didn't load from bundle
      if (grumpkinCrs.getG1Data().length > 0) {
        console.log(`[BBRNPrivateKernelProver] Initializing Grumpkin SRS in native library...`);
        await this.api.srsInitGrumpkinSrs(grumpkinCrs.getG1Data(), grumpkinSize);
      }

      this.crsInitialized = true;
      this.log.info('CRS initialization complete');
    } catch (error) {
      console.error(`[BBRNPrivateKernelProver] ❌ CRS initialization failed:`, error);
      this.log.error(`CRS initialization failed: ${error}`);
      throw new Error(`Failed to initialize CRS: ${error}`);
    }
  }

  /**
   * Generate Client IVC proof using OPTIMIZED V2 API
   *
   * This implementation uses native witness processing to eliminate ~4 seconds
   * of JavaScript overhead. All expensive operations (ungzip, hex parsing,
   * witness serialization) happen in Rust.
   */
  public override async createClientIvcProof(
    executionSteps: PrivateExecutionStep[],
  ): Promise<ClientIvcProofWithPublicInputs> {
    console.log('createClientIvcProof...');
    const t0 = Date.now();

    // Initialize CRS if not already done
    const tCrsStart = Date.now();
    await this.ensureCRSInitialized();
    const tCrsEnd = Date.now();
    console.log(`[Perf][Proof] CRS init ms=${tCrsEnd - tCrsStart} (cached=${this.crsInitialized})`);

    // this.log.info(`Generating Client IVC proof (V2 OPTIMIZED)`);
    // console.log(
    //   `[Perf][Proof] 🚀 Starting createClientIvcProof V2 with ${executionSteps.length} execution steps`,
    // )

    // PHASE 1: Prepare raw steps (minimal JS work - just extract data!)
    const tPrepareStart = Date.now();
    // console.log(
    //   `[Perf][Proof] 🚀 Preparing ${executionSteps.length} steps (MINIMAL JS, native will do the heavy lifting!)...`,
    // )

    const rawStepsMessagePack = prepareStepsForNativeV2(executionSteps);

    const tPrepareEnd = Date.now();
    // console.log(`[Perf][Proof] ✅ prepareStepsForNativeV2 ms=${tPrepareEnd - tPrepareStart} (vs ~4000ms in old path!)`);

    // PHASE 2: Native proving (ALL processing + proving happens in Rust!)
    const tProveStart = Date.now();
    // console.log(`[Perf][Proof] 🔥 Calling acirProveAztecClientV2 (EVERYTHING native!)...`)
    const [proofMsgpack] = await this.api.acirProveAztecClientV2(rawStepsMessagePack);
    const tProveEnd = Date.now();
    // console.log(
    //   `[Perf][Proof] ✅ acirProveAztecClientV2 (ALL native!) ms=${tProveEnd - tProveStart} (${((tProveEnd - tProveStart) / 1000).toFixed(1)}s)`,
    // )

    // PHASE 3: Decode msgpack proof structure
    const tDecodeStart = Date.now();
    const decoder = new Decoder({ useRecords: false });
    const proofData = decoder.decode(Buffer.from(proofMsgpack));

    // console.log('[createClientIvcProof] === MSGPACK STRUCTURE DEBUG ===');
    // console.log('[createClientIvcProof] proofData keys:', Object.keys(proofData));

    // C++ returns structure: { mega_proof: Fr[], goblin_proof: { merge_proof, eccvm_proof, translator_proof } }
    // Handle both camelCase and snake_case naming
    const megaProof = proofData.megaProof || proofData.mega_proof;
    const goblinProof = proofData.goblinProof || proofData.goblin_proof;

    if (!megaProof || !goblinProof) {
      console.error('[createClientIvcProof] proofData structure:', JSON.stringify(proofData, null, 2).slice(0, 500));
      throw new Error('[createClientIvcProof] Invalid proof structure: missing megaProof or goblinProof');
    }

    // console.log('[createClientIvcProof] megaProof length:', megaProof.length);
    // console.log('[createClientIvcProof] goblinProof keys:', Object.keys(goblinProof));

    // Extract goblin proof components
    const mergeProof = goblinProof.mergeProof || goblinProof.merge_proof;
    const eccvmProof = goblinProof.eccvmProof || goblinProof.eccvm_proof;
    const translatorProof = goblinProof.translatorProof || goblinProof.translator_proof;

    // console.log('[createClientIvcProof] mergeProof length:', mergeProof?.length);
    // console.log('[createClientIvcProof] eccvmProof keys:', Object.keys(eccvmProof || {}));

    const preIpaProof = eccvmProof.preIpaProof || eccvmProof.pre_ipa_proof;
    const ipaProof = eccvmProof.ipaProof || eccvmProof.ipa_proof;

    // console.log('[createClientIvcProof] eccvmProof.preIpaProof length:', preIpaProof?.length);
    // console.log('[createClientIvcProof] eccvmProof.ipaProof length:', ipaProof?.length);
    // console.log('[createClientIvcProof] translatorProof length:', translatorProof?.length);

    // Flatten all proof components into a single field array
    // This matches the barretenberg TypeScript API structure
    const proofFields = [...megaProof, ...mergeProof, ...preIpaProof, ...ipaProof, ...translatorProof];

    // console.log('[createClientIvcProof] Component breakdown:');
    // console.log(`  - megaProof: ${megaProof.length} fields`);
    // console.log(`  - mergeProof: ${mergeProof.length} fields`);
    // console.log(`  - preIpaProof: ${preIpaProof.length} fields`);
    // console.log(`  - ipaProof: ${ipaProof.length} fields`);
    // console.log(`  - translatorProof: ${translatorProof.length} fields`);
    // console.log(`  - TOTAL: ${proofFields.length} fields`);

    // console.log(
    //   `[Perf][Proof] Decoded msgpack: ${proofFields.length} field elements (${(proofMsgpack.length / 1024).toFixed(2)}KB msgpack)`,
    // );

    // Convert Uint8Array fields to Fr objects
    // Each field from msgpack is a Uint8Array of 32 bytes, we need Fr objects
    const frFields: Fr[] = [];
    for (let i = 0; i < proofFields.length; i++) {
      const field = proofFields[i];
      if (field instanceof Uint8Array) {
        if (field.length !== 32) {
          throw new Error(`[createClientIvcProof] Field ${i} has invalid length: ${field.length} (expected 32)`);
        }
        // Convert Uint8Array to Fr
        frFields.push(Fr.fromBuffer(Buffer.from(field)));
      } else {
        throw new Error(`[createClientIvcProof] Field ${i} has unexpected type: ${typeof field}`);
      }
    }

    // console.log(`[createClientIvcProof] Converted ${frFields.length} Uint8Array fields to Fr objects`);

    const tDecodeEnd = Date.now();
    //  console.log(`[Perf][Proof] ✅ Msgpack decode & flatten: ${tDecodeEnd - tDecodeStart}ms`);

    const tTotal = Date.now();
    console.log(
      `[Perf][Proof] ✅ TOTAL createClientIvcProof V2 ms=${tTotal - t0} (${((tTotal - t0) / 1000).toFixed(1)}s)`,
    );

    console.log(
      `[Perf][Proof] 🎉 V2 Breakdown: CRS=${tCrsEnd - tCrsStart}ms, Prepare=${
        tPrepareEnd - tPrepareStart
      }ms, ProveAll=${tProveEnd - tProveStart}ms, Decode=${tDecodeEnd - tDecodeStart}ms`,
    );

    // Construct ClientIvcProofWithPublicInputs directly with Fr array
    // The constructor takes fieldsWithPublicInputs: Fr[]
    // megaProof already contains public inputs at the beginning, so we pass all fields
    // console.log('[createClientIvcProof] Creating ClientIvcProofWithPublicInputs with Fr[] array...');
    // console.log(`[createClientIvcProof] Total fields: ${frFields.length}`);

    try {
      const result = new ClientIvcProofWithPublicInputs(frFields);
      // console.log('[createClientIvcProof] ✅ Successfully created ClientIvcProofWithPublicInputs');
      // console.log(`[createClientIvcProof] Public inputs count: ${result.getPublicInputs().length}`);
      return result;
    } catch (error) {
      console.error('[createClientIvcProof] ❌ ERROR in ClientIvcProofWithPublicInputs constructor:');
      console.error('[createClientIvcProof] Error message:', error instanceof Error ? error.message : error);
      console.error('[createClientIvcProof] Error stack:', error instanceof Error ? error.stack : 'no stack');
      console.error('[createClientIvcProof] Fields provided:', frFields.length);
      throw error;
    }
  }

  // ungzip is used here unlike prove method but its ok since its only for profile mode
  public override async computeGateCountForCircuit(bytecode: Buffer): Promise<number> {
    const step: RNExecutionStep = {
      functionName: 'gates',
      bytecode: ungzip(bytecode),
      witness: new Uint8Array(),
      vk: new Uint8Array(),
    };
    const countsBuf = await this.api.acirGatesAztecClient(packSteps([step]));
    const counts = parseBigEndianU32Array(countsBuf);
    return counts[0] ?? 0;
  }
}

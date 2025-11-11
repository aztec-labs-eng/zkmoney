import { createLogger, type Logger } from '@aztec/foundation/log';
import type { CircuitSimulator } from '@aztec/simulator/client';
import type { PrivateExecutionStep } from '@aztec/stdlib/kernel';
import type { Fr } from '@aztec/foundation/fields';
import { ClientIvcProof } from '@aztec/stdlib/proofs';
import { serializeWitness } from '@aztec/noir-noirc_abi';
import { Encoder } from 'msgpackr/pack';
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

// async function toRNExecutionStep(step: PrivateExecutionStep): Promise<RNExecutionStep> {
//   const t0 = Date.now()

//   // Decompress bytecode (fast - native zlib)
//   const bytecode = ungzip(step.bytecode)
//   const t1 = Date.now()

//   // Serialize witness using native library (FAST - single call, no JS overhead)
//   // This returns gzipped witness data, so we decompress it
//   const witness = ungzip(await serializeWitness(step.witness))
//   const t2 = Date.now()

//   // eslint-disable-next-line no-console
//   console.log(
//     `[Perf][Step] ${step.functionName}: ungzip=${t1 - t0}ms, serialize+ungzip=${t2 - t1}ms`,
//   )

//   return {
//     functionName: step.functionName,
//     bytecode,
//     witness,
//     vk: step.vk,
//   }
// }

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

// /**
//  * Convert WitnessMap to binary format for efficient MessagePack encoding
//  *
//  * Format: For each entry, write 4 bytes (index) + 32 bytes (field element)
//  * This is fast to encode/decode and avoids MessagePack's string overhead
//  *
//  * @param witness - The witness map to convert
//  * @returns Binary buffer with all witness entries
//  */
// function witnessMapToBytes(witness: Map<number, string>): Uint8Array {
//   const entries = Array.from(witness.entries())
//   const buffer = new Uint8Array(entries.length * 36) // 4 bytes index + 32 bytes value
//   const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)

//   let offset = 0
//   for (const [index, hexValue] of entries) {
//     // Write index as big-endian u32
//     view.setUint32(offset, index, false)
//     offset += 4

//     // Convert hex string to 32 bytes
//     const hex = hexValue.startsWith("0x") ? hexValue.slice(2) : hexValue
//     const padded = hex.padStart(64, "0")
//     for (let i = 0; i < 32; i++) {
//       buffer[offset++] = parseInt(padded.substr(i * 2, 2), 16)
//     }
//   }

//   return buffer
// }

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
  const t1 = Date.now();
  // eslint-disable-next-line no-console
  // console.log(`[Perf][Proof] prepareStepsForNativeV2 (hex→bytes) ms=${t1 - t0}`)

  const msgpack = pack(rawSteps); // Fast for binary data!
  const t2 = Date.now();
  // eslint-disable-next-line no-console
  // console.log(
  //   `[Perf][Proof] MessagePack encode ms=${t2 - t1} size=${(msgpack.length / 1024 / 1024).toFixed(2)}MB`,
  // )

  return msgpack;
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
      const tTotalStart = Date.now();
      // For ClientIVC (Aztec Client proving), we need both BN254 and Grumpkin CRS
      // The size 2^20 (1048576) is standard for Aztec circuits
      const srsSize = 2 ** 20; // ~2M points for BN254 (524 MB G1 data + 128 bytes G2)
      const grumpkinSize = 2 ** 16 + 1; // ~65537 points for Grumpkin (4 MB G1 data)

      // console.log(
      //   `[BBRNPrivateKernelProver] 📥 Loading BN254 CRS (${srsSize} points) - trying bundle first...`,
      // )
      const tBnLoadStart = Date.now();
      // Pass this.api to enable bundle-first loading (eliminates 4.5s network download!)
      const crs = await Crs.new(srsSize, onProgress, this.api);
      const tBnLoadEnd = Date.now();

      // Initialize timing variables
      let tBnInitStart = tBnLoadEnd;
      let tBnInitEnd = tBnLoadEnd;

      // Only init from data if we didn't load from bundle (bundle loading handles init internally)
      if (crs.getG1Data().length > 0) {
        console.log(`[BBRNPrivateKernelProver] Initializing BN254 SRS in native library...`);
        tBnInitStart = Date.now();
        await this.api.srsInitSrs(crs.getG1Data(), srsSize, crs.getG2Data());
        tBnInitEnd = Date.now();
        // console.log(
        //   `[BBRNPrivateKernelProver] ✅ BN254 SRS initialized from data (${tBnInitEnd - tBnInitStart}ms)`,
        // )
      } else {
        // console.log(`[BBRNPrivateKernelProver] ✅ BN254 SRS already initialized from bundle`)
      }

      // console.log(
      //   `[BBRNPrivateKernelProver] 📥 Loading Grumpkin CRS (${grumpkinSize} points) - trying bundle first...`,
      // )
      const tGrLoadStart = Date.now();
      // Pass this.api to enable bundle-first loading
      const grumpkinCrs = await GrumpkinCrs.new(grumpkinSize, onProgress, this.api);
      const tGrLoadEnd = Date.now();

      // Initialize timing variables
      let tGrInitStart = tGrLoadEnd;
      let tGrInitEnd = tGrLoadEnd;

      // Only init from data if we didn't load from bundle
      if (grumpkinCrs.getG1Data().length > 0) {
        console.log(`[BBRNPrivateKernelProver] Initializing Grumpkin SRS in native library...`);
        tGrInitStart = Date.now();
        await this.api.srsInitGrumpkinSrs(grumpkinCrs.getG1Data(), grumpkinSize);
        tGrInitEnd = Date.now();
        // console.log(
        //   `[BBRNPrivateKernelProver] ✅ Grumpkin SRS initialized from data (${tGrInitEnd - tGrInitStart}ms)`,
        // )
      } else {
        // console.log(`[BBRNPrivateKernelProver] ✅ Grumpkin SRS already initialized from bundle`)
      }

      this.crsInitialized = true;
      // console.log(`[BBRNPrivateKernelProver] ✅ CRS initialization complete`)
      this.log.info('CRS initialization complete');

      // Performance breakdown logs
      try {
        const g1Bytes = crs.getG1Data()?.length ?? 0;
        const g2Bytes = crs.getG2Data()?.length ?? 0;
        const grG1Bytes = grumpkinCrs.getG1Data()?.length ?? 0;
        const bnLoadMs = tBnLoadEnd - tBnLoadStart;
        const bnInitMs = tBnInitEnd - tBnInitStart;
        const grLoadMs = tGrLoadEnd - tGrLoadStart;
        const grInitMs = tGrInitEnd - tGrInitStart;
        const totalMs = Date.now() - tTotalStart;
        // // eslint-disable-next-line no-console
        // console.log(
        //   `[Perf][CRS] BN254 load ms=${bnLoadMs} sizeG1=${(g1Bytes / 1024 / 1024).toFixed(2)}MB sizeG2=${g2Bytes}B`,
        // )
        // // eslint-disable-next-line no-console
        // console.log(`[Perf][CRS] BN254 init ms=${bnInitMs}`)
        // // eslint-disable-next-line no-console
        // console.log(
        //   `[Perf][CRS] Grumpkin load ms=${grLoadMs} sizeG1=${(grG1Bytes / 1024 / 1024).toFixed(2)}MB`,
        // )
        // // eslint-disable-next-line no-console
        // console.log(`[Perf][CRS] Grumpkin init ms=${grInitMs}`)
        // // eslint-disable-next-line no-console
        // console.log(
        //   `[Perf][CRS] TOTAL ensureCRSInitialized ms=${totalMs} (BNload=${bnLoadMs}, BNinit=${bnInitMs}, GRload=${grLoadMs}, GRinit=${grInitMs})`,
        // )
      } catch (_) {
        // ignore metrics logging errors
      }
    } catch (error) {
      console.error(`[BBRNPrivateKernelProver] ❌ CRS initialization failed:`, error);
      this.log.error(`CRS initialization failed: ${error}`);
      throw new Error(`Failed to initialize CRS: ${error}`);
    }
  }

  // public override async createClientIvcProof(
  //   executionSteps: PrivateExecutionStep[],
  // ): Promise<ClientIvcProof> {
  //   console.log("calling createClientIvcProof")
  //   const steps = await Promise.all(executionSteps.map(toRNExecutionStep))
  //   const ivcInputs = packSteps(steps)
  //   console.log("calling acirProveAztecClient")
  //   const [proof] = await this.api.acirProveAztecClient(ivcInputs)
  //   console.log("returning ClientIvcProof")
  //   return new ClientIvcProof(Buffer.from(proof))
  // }
  /**
   * Generate Client IVC proof using OPTIMIZED V2 API
   *
   * This implementation uses native witness processing to eliminate ~4 seconds
   * of JavaScript overhead. All expensive operations (ungzip, hex parsing,
   * witness serialization) happen in Rust.
   */
  public override async createClientIvcProof(executionSteps: PrivateExecutionStep[]): Promise<ClientIvcProof> {
    const t0 = Date.now();

    // Initialize CRS if not already done
    const tCrsStart = Date.now();
    await this.ensureCRSInitialized();
    const tCrsEnd = Date.now();
    // eslint-disable-next-line no-console
    // console.log(`[Perf][Proof] CRS init ms=${tCrsEnd - tCrsStart} (cached=${this.crsInitialized})`)

    this.log.info(`Generating Client IVC proof (V2 OPTIMIZED)`);
    // eslint-disable-next-line no-console
    // console.log(
    //   `[Perf][Proof] 🚀 Starting createClientIvcProof V2 with ${executionSteps.length} execution steps`,
    // )

    // PHASE 1: Prepare raw steps (minimal JS work - just extract data!)
    const tPrepareStart = Date.now();
    // eslint-disable-next-line no-console
    // console.log(
    //   `[Perf][Proof] 🚀 Preparing ${executionSteps.length} steps (MINIMAL JS, native will do the heavy lifting!)...`,
    // )

    const rawStepsMessagePack = prepareStepsForNativeV2(executionSteps);

    const tPrepareEnd = Date.now();
    // // eslint-disable-next-line no-console
    // console.log(
    //   `[Perf][Proof] ✅ prepareStepsForNativeV2 ms=${tPrepareEnd - tPrepareStart} (vs ~4000ms in old path!)`,
    // )

    // PHASE 2: Native proving (ALL processing + proving happens in Rust!)
    const tProveStart = Date.now();
    // eslint-disable-next-line no-console
    // console.log(`[Perf][Proof] 🔥 Calling acirProveAztecClientV2 (EVERYTHING native!)...`)
    const [proof] = await this.api.acirProveAztecClientV2(rawStepsMessagePack);
    const tProveEnd = Date.now();
    // eslint-disable-next-line no-console
    // console.log(
    //   `[Perf][Proof] ✅ acirProveAztecClientV2 (ALL native!) ms=${tProveEnd - tProveStart} (${((tProveEnd - tProveStart) / 1000).toFixed(1)}s)`,
    // )

    const tTotal = Date.now();
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] ✅ TOTAL createClientIvcProof V2 ms=${tTotal - t0} (${((tTotal - t0) / 1000).toFixed(1)}s)`,
    );
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] 🎉 V2 Breakdown: CRS=${tCrsEnd - tCrsStart}ms, Prepare=${
        tPrepareEnd - tPrepareStart
      }ms, ProveAll=${tProveEnd - tProveStart}ms`,
    );
    // // eslint-disable-next-line no-console
    // console.log(`[Perf][Proof] 🎉 SAVINGS: ~4 seconds eliminated by native witness processing!`)
    // eslint-disable-next-line no-console
    // console.log(`[Perf][Proof] Proof size: ${(proof.length / 1024).toFixed(2)}KB`)

    return new ClientIvcProof(Buffer.from(proof));
  }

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

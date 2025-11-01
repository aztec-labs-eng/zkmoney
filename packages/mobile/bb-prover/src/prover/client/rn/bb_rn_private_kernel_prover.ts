import { createLogger, type Logger } from "@aztec/foundation/log"
import type { CircuitSimulator } from "@aztec/simulator/client"
import type { PrivateExecutionStep } from "@aztec/stdlib/kernel"
import { ClientIvcProof } from "@aztec/stdlib/proofs"
import { serializeWitness } from "@aztec/noir-noirc_abi"
import { Encoder } from "msgpackr/pack"
import { ungzip } from "pako"

import { BBPrivateKernelProver } from "../bb_private_kernel_prover.js"
import { BundleArtifactProvider } from "@aztec/noir-protocol-circuits-types/client/bundle"

// Import from bb-rn.js. We import direct source path to avoid ESM resolution pitfalls in workspace builds.
import { BarretenbergApiNative, Crs, GrumpkinCrs, type ProgressCallback } from "bb-rn.js"

type RNExecutionStep = {
  functionName: string
  bytecode: Uint8Array
  witness: Uint8Array
  vk: Uint8Array
}

// async function toRNExecutionStep(step: PrivateExecutionStep): Promise<RNExecutionStep> {
//   // console.log("calling toRNExecutionStep")
//   return {
//     functionName: step.functionName,
//     bytecode: ungzip(step.bytecode),
//     witness: ungzip(await serializeWitness(step.witness)),
//     vk: step.vk,
//   }
// }

// OPTIMIZED: Use the proven working code path with native witness serialization
// This avoids the MessagePack re-serialization bug in Rust that causes C++ panic
async function toRNExecutionStep(step: PrivateExecutionStep): Promise<RNExecutionStep> {
  const t0 = Date.now()

  // Decompress bytecode (fast - native zlib)
  const bytecode = ungzip(step.bytecode)
  const t1 = Date.now()

  // Serialize witness using native library (FAST - single call, no JS overhead)
  // This returns gzipped witness data, so we decompress it
  const witness = ungzip(await serializeWitness(step.witness))
  const t2 = Date.now()

  // eslint-disable-next-line no-console
  console.log(
    `[Perf][Step] ${step.functionName}: ungzip=${t1 - t0}ms, serialize+ungzip=${t2 - t1}ms`,
  )

  return {
    functionName: step.functionName,
    bytecode,
    witness,
    vk: step.vk,
  }
}

function packSteps(steps: RNExecutionStep[]): Uint8Array {
  return new Encoder({ useRecords: false }).pack(steps)
}

function parseBigEndianU32Array(buffer: Uint8Array): number[] {
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  const count = buffer.byteLength >>> 2
  const out = new Array<number>(count)
  for (let i = 0, off = 0; i < count; i++, off += 4) out[i] = dv.getUint32(off, false)
  return out
}

export class BBRNPrivateKernelProver extends BBPrivateKernelProver {
  private api = new BarretenbergApiNative()
  private crsInitialized = false

  constructor(simulator: CircuitSimulator, log: Logger = createLogger("bb-prover:rn")) {
    super(new BundleArtifactProvider(), simulator, log)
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
      return
    }

    console.log(`[BBRNPrivateKernelProver] 🔑 Initializing CRS...`)
    this.log.info("Initializing CRS for proving")

    try {
      const tTotalStart = Date.now()
      // For ClientIVC (Aztec Client proving), we need both BN254 and Grumpkin CRS
      // The size 2^20 (1048576) is standard for Aztec circuits
      const srsSize = 2 ** 20 // ~2M points for BN254 (524 MB G1 data + 128 bytes G2)
      const grumpkinSize = 2 ** 16 + 1 // ~65537 points for Grumpkin (4 MB G1 data)

      console.log(
        `[BBRNPrivateKernelProver] 📥 Downloading/loading BN254 CRS (${srsSize} points)...`,
      )
      const tBnLoadStart = Date.now()
      const crs = await Crs.new(srsSize, onProgress)
      const tBnLoadEnd = Date.now()

      console.log(`[BBRNPrivateKernelProver] Initializing BN254 SRS in native library...`)
      const tBnInitStart = Date.now()
      await this.api.srsInitSrs(crs.getG1Data(), srsSize, crs.getG2Data())
      const tBnInitEnd = Date.now()
      console.log(`[BBRNPrivateKernelProver] ✅ BN254 SRS initialized`)

      console.log(
        `[BBRNPrivateKernelProver] 📥 Downloading/loading Grumpkin CRS (${grumpkinSize} points)...`,
      )
      const tGrLoadStart = Date.now()
      const grumpkinCrs = await GrumpkinCrs.new(grumpkinSize, onProgress)
      const tGrLoadEnd = Date.now()

      console.log(`[BBRNPrivateKernelProver] Initializing Grumpkin SRS in native library...`)
      const tGrInitStart = Date.now()
      await this.api.srsInitGrumpkinSrs(grumpkinCrs.getG1Data(), grumpkinSize)
      const tGrInitEnd = Date.now()
      console.log(`[BBRNPrivateKernelProver] ✅ Grumpkin SRS initialized`)

      this.crsInitialized = true
      console.log(`[BBRNPrivateKernelProver] ✅ CRS initialization complete`)
      this.log.info("CRS initialization complete")

      // Performance breakdown logs
      try {
        const g1Bytes = crs.getG1Data()?.length ?? 0
        const g2Bytes = crs.getG2Data()?.length ?? 0
        const grG1Bytes = grumpkinCrs.getG1Data()?.length ?? 0
        const bnLoadMs = tBnLoadEnd - tBnLoadStart
        const bnInitMs = tBnInitEnd - tBnInitStart
        const grLoadMs = tGrLoadEnd - tGrLoadStart
        const grInitMs = tGrInitEnd - tGrInitStart
        const totalMs = Date.now() - tTotalStart
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][CRS] BN254 load ms=${bnLoadMs} sizeG1=${(g1Bytes / 1024 / 1024).toFixed(2)}MB sizeG2=${g2Bytes}B`,
        )
        // eslint-disable-next-line no-console
        console.log(`[Perf][CRS] BN254 init ms=${bnInitMs}`)
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][CRS] Grumpkin load ms=${grLoadMs} sizeG1=${(grG1Bytes / 1024 / 1024).toFixed(2)}MB`,
        )
        // eslint-disable-next-line no-console
        console.log(`[Perf][CRS] Grumpkin init ms=${grInitMs}`)
        // eslint-disable-next-line no-console
        console.log(
          `[Perf][CRS] TOTAL ensureCRSInitialized ms=${totalMs} (BNload=${bnLoadMs}, BNinit=${bnInitMs}, GRload=${grLoadMs}, GRinit=${grInitMs})`,
        )
      } catch (_) {
        // ignore metrics logging errors
      }
    } catch (error) {
      console.error(`[BBRNPrivateKernelProver] ❌ CRS initialization failed:`, error)
      this.log.error(`CRS initialization failed: ${error}`)
      throw new Error(`Failed to initialize CRS: ${error}`)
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
  // OPTIMIZED: Use proven working code path (avoids Rust MessagePack re-serialization bug)
  public override async createClientIvcProof(
    executionSteps: PrivateExecutionStep[],
  ): Promise<ClientIvcProof> {
    const t0 = Date.now()

    // Initialize CRS if not already done
    const tCrsStart = Date.now()
    await this.ensureCRSInitialized()
    const tCrsEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Proof] CRS init ms=${tCrsEnd - tCrsStart} (cached=${this.crsInitialized})`)

    this.log.info(`Generating Client IVC proof`)
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] 🔄 Starting createClientIvcProof with ${executionSteps.length} execution steps`,
    )

    // PHASE 1: Convert steps (decompressed, serialized) - OPTIMIZED with native serialization!
    const tConvertStart = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] 🚀 Converting ${executionSteps.length} steps (native witness serialization)...`,
    )

    const steps = await Promise.all(executionSteps.map(toRNExecutionStep))

    const tConvertEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] ✅ toRNExecutionStep (OPTIMIZED with native!) ms=${tConvertEnd - tConvertStart}`,
    )

    // PHASE 2: Pack with MessagePack (JavaScript encoding - proven to work with C++!)
    const tPackStart = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Proof] 🔍 MessagePack encoding ${steps.length} steps...`)
    const ivcInputs = packSteps(steps)
    const tPackEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] packSteps (msgpack) ms=${tPackEnd - tPackStart} size=${(ivcInputs.length / 1024 / 1024).toFixed(2)}MB`,
    )

    // PHASE 3: Native proving (C++ receives JavaScript MessagePack - compatible!)
    const tProveStart = Date.now()
    // eslint-disable-next-line no-console
    console.log(`[Perf][Proof] 🚀 Calling native acirProveAztecClient (proven working path)...`)
    const [proof] = await this.api.acirProveAztecClient(ivcInputs)
    const tProveEnd = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] ✅ acirProveAztecClient (native BB) ms=${tProveEnd - tProveStart} (${((tProveEnd - tProveStart) / 1000).toFixed(1)}s)`,
    )

    const tTotal = Date.now()
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] ✅ TOTAL createClientIvcProof ms=${tTotal - t0} (${((tTotal - t0) / 1000).toFixed(1)}s)`,
    )
    // eslint-disable-next-line no-console
    console.log(
      `[Perf][Proof] Breakdown: CRS=${tCrsEnd - tCrsStart}ms, Convert=${tConvertEnd - tConvertStart}ms, Pack=${tPackEnd - tPackStart}ms, Prove=${tProveEnd - tProveStart}ms`,
    )
    // eslint-disable-next-line no-console
    console.log(`[Perf][Proof] Proof size: ${(proof.length / 1024).toFixed(2)}KB`)

    return new ClientIvcProof(Buffer.from(proof))
  }

  public override async computeGateCountForCircuit(bytecode: Buffer): Promise<number> {
    const step: RNExecutionStep = {
      functionName: "gates",
      bytecode: ungzip(bytecode),
      witness: new Uint8Array(),
      vk: new Uint8Array(),
    }
    const countsBuf = await this.api.acirGatesAztecClient(packSteps([step]))
    const counts = parseBigEndianU32Array(countsBuf)
    return counts[0] ?? 0
  }
}

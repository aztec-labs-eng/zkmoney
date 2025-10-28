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

async function toRNExecutionStep(step: PrivateExecutionStep): Promise<RNExecutionStep> {
  // console.log("calling toRNExecutionStep")
  return {
    functionName: step.functionName,
    bytecode: ungzip(step.bytecode),
    witness: ungzip(await serializeWitness(step.witness)),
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
      // For ClientIVC (Aztec Client proving), we need both BN254 and Grumpkin CRS
      // The size 2^20 (1048576) is standard for Aztec circuits
      const srsSize = 2 ** 20 // ~2M points for BN254 (524 MB G1 data + 128 bytes G2)
      const grumpkinSize = 2 ** 16 + 1 // ~65537 points for Grumpkin (4 MB G1 data)

      console.log(
        `[BBRNPrivateKernelProver] 📥 Downloading/loading BN254 CRS (${srsSize} points)...`,
      )
      const crs = await Crs.new(srsSize, onProgress)

      console.log(`[BBRNPrivateKernelProver] Initializing BN254 SRS in native library...`)
      await this.api.srsInitSrs(crs.getG1Data(), srsSize, crs.getG2Data())
      console.log(`[BBRNPrivateKernelProver] ✅ BN254 SRS initialized`)

      console.log(
        `[BBRNPrivateKernelProver] 📥 Downloading/loading Grumpkin CRS (${grumpkinSize} points)...`,
      )
      const grumpkinCrs = await GrumpkinCrs.new(grumpkinSize, onProgress)

      console.log(`[BBRNPrivateKernelProver] Initializing Grumpkin SRS in native library...`)
      await this.api.srsInitGrumpkinSrs(grumpkinCrs.getG1Data(), grumpkinSize)
      console.log(`[BBRNPrivateKernelProver] ✅ Grumpkin SRS initialized`)

      this.crsInitialized = true
      console.log(`[BBRNPrivateKernelProver] ✅ CRS initialization complete`)
      this.log.info("CRS initialization complete")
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
  // packages/mobile/bb-prover/src/prover/client/rn/bb_rn_private_kernel_prover.ts
  public override async createClientIvcProof(
    executionSteps: PrivateExecutionStep[],
  ): Promise<ClientIvcProof> {
    // Initialize CRS if not already done
    await this.ensureCRSInitialized()

    this.log.info(`Generating Client IVC proof`)
    console.log(
      `[BBRNPrivateKernelProver] 🔄 Starting createClientIvcProof with ${executionSteps.length} execution steps`,
    )

    console.log(
      `[BBRNPrivateKernelProver] Converting ${executionSteps.length} steps to RN format...`,
    )
    const steps = await Promise.all(executionSteps.map(toRNExecutionStep))
    console.log(`[BBRNPrivateKernelProver] ✅ Converted all steps`)

    console.log(`[BBRNPrivateKernelProver] Packing steps...`)
    const ivcInputs = packSteps(steps)
    console.log(`[BBRNPrivateKernelProver] ✅ Packed ${ivcInputs.length} bytes`)

    console.log(
      `[BBRNPrivateKernelProver] 🚀 Calling native acirProveAztecClient (THIS MAY TAKE SEVERAL MINUTES)...`,
    )
    const startTime = Date.now()
    const [proof] = await this.api.acirProveAztecClient(ivcInputs)
    const duration = Date.now() - startTime
    console.log(
      `[BBRNPrivateKernelProver] ✅ Native proving completed in ${duration}ms (${(duration / 1000).toFixed(1)}s)`,
    )
    console.log(`[BBRNPrivateKernelProver] Proof size: ${proof.length} bytes`)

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

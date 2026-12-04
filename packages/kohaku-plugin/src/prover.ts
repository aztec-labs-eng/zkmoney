/**
 * The PXE's prover, with bb.js's reference string (CRS) loaded through the host's fetch.
 *
 * bb.js downloads the CRS with the global `fetch` on the first proof and caches it in IndexedDB,
 * outside the host. The PXE's prover takes bb.js's singleton instance, so this prover starts that
 * instance itself before its first proof, without the CRS, and then loads the points it fetched
 * through the host. The prover's own start then finds the instance and does not download again.
 */
import { Barretenberg } from "@aztec-foundation/bb.js"
import type { BBPrivateKernelProverOptions } from "@aztec-labs/bb-prover/client"
import { BBLazyPrivateKernelProver } from "@aztec-labs/bb-prover/client/lazy"
import { createLogger } from "@aztec-labs/foundation/log"
import type { CircuitSimulator } from "@aztec-labs/simulator/client"
import type { PrivateExecutionStep } from "@aztec-labs/stdlib/kernel"

const CRS_HOST = "https://crs.aztec-cdn.foundation"
const GRUMPKIN_POINTS = 2 ** 16

export class HostCrsProver extends BBLazyPrivateKernelProver {
  private loading?: Promise<void>

  constructor(
    simulator: CircuitSimulator,
    private readonly fetchFn: typeof fetch,
    options: BBPrivateKernelProverOptions = {},
  ) {
    super(simulator, { ...options, logger: options.logger ?? createLogger("pxe:bb:wasm:bundle") })
  }

  override async createChonkProof(steps: PrivateExecutionStep[]) {
    await this.crs()
    return super.createChonkProof(steps)
  }

  override async computeGateCountForCircuit(
    ...args: Parameters<BBLazyPrivateKernelProver["computeGateCountForCircuit"]>
  ) {
    await this.crs()
    return super.computeGateCountForCircuit(...args)
  }

  private crs(): Promise<void> {
    this.loading ??= this.loadCrs().catch((e) => {
      this.loading = undefined
      throw e
    })
    return this.loading
  }

  private async loadCrs(): Promise<void> {
    const { logger, ...backend } = this.options
    const bb = await Barretenberg.initSingleton({
      ...backend,
      logger: logger?.verbose,
      skipSrsInit: true,
    })
    const points = bb.getDefaultSrsSize()
    const [g1, g2, grumpkin] = await Promise.all([
      this.bytes("g1_compressed.dat", points * 32),
      this.bytes("g2.dat"),
      this.bytes("grumpkin_g1_v2.dat", GRUMPKIN_POINTS * 64),
    ])
    await bb.srsInitSrs({ pointsBuf: g1, numPoints: points, g2Point: g2 })
    await bb.srsInitGrumpkinSrs({ pointsBuf: grumpkin, numPoints: GRUMPKIN_POINTS })
  }

  private async bytes(file: string, length?: number): Promise<Uint8Array> {
    const response = await this.fetchFn(
      `${CRS_HOST}/${file}`,
      length === undefined ? {} : { headers: { Range: `bytes=0-${length - 1}` } },
    )
    if (!response.ok) throw new Error(`the CRS host returned HTTP ${response.status} for ${file}`)
    return new Uint8Array(await response.arrayBuffer())
  }
}

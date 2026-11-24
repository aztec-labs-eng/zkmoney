import type { PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deploymentScanRange } from "@obsidion/front-core"
export { l1MulticallClient, l1PublicClient, requireTupleField } from "@obsidion/front-core"
import type { OxideDeployment } from "@obsidion/core/oxide"
import type { PageChain } from "../session/pageChain"
import type { WebWalletConfig } from "./env"

/**
 * The first L1 block of the earliest deployment the manifest lists on `rollupVersion`: nothing a deployment on that
 * rollup sent is older, so a log scan about the rollup starts here. Undefined when the manifest cannot be read.
 * A deployment on the rollup that names no start block fails with `config.invalid`.
 */
export async function rollupScanFloor(
  reads: Pick<PageChain, "manifestDeployments">,
  publicClient: PublicClient,
  rollupVersion: string,
): Promise<bigint | undefined> {
  let read: [OxideDeployment[], bigint]
  try {
    read = await Promise.all([
      reads.manifestDeployments.read(),
      publicClient.getBlockNumber({ cacheTime: 0 }),
    ])
  } catch (error) {
    console.warn("[oxide] the rollup's first deployment block could not be read:", error)
    return undefined
  }
  const [deployments, head] = read
  const tuples = deployments
    .flatMap((deployment) => deployment.bridges.map((bridge) => bridge.tuple))
    .filter((tuple) => tuple.rollupVersion === rollupVersion)
  if (!tuples.length) return undefined
  const starts = await Promise.all(
    tuples.map(async (tuple) => (await deploymentScanRange(publicClient, tuple, head)).fromBlock),
  )
  return starts.reduce((low, start) => (start < low ? start : low))
}

/** The fleet a deployment's requests go to: the configured enclave override, else the manifest's router URL. */
export function fleetUrl(
  config: WebWalletConfig,
  tuple: Pick<OxideEnvTuple, "enclaveUrl">,
): string {
  return config.enclaveUrl ? `${config.enclaveUrl}/rpc` : tuple.enclaveUrl
}

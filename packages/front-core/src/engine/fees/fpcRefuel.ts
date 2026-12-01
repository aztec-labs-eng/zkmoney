import { FpcRefuelService, type ObsidionWallet } from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import { rollupScanFloor } from "../../oxide/deploymentScanRange"
import { service, type Service } from "../runtime/service"

/**
 * The page's refuel check over its wallet, with the L1 client the check reads and its threshold.
 * Its scans start at the rollup's first deployment block: no deposit to its FPCs is older.
 */
export const pageFpcRefuel = (
  wallet: Service<ObsidionWallet>,
  l1: { publicClient: () => ConstructorParameters<typeof FpcRefuelService>[2]; threshold: bigint },
  chain: Pick<ChainFacts, "manifestDeployments">,
): Service<FpcRefuelService> =>
  service("fpcRefuel", { from: [wallet], retry: "manual" }, async ([w]) => {
    const publicClient = l1.publicClient()
    return new FpcRefuelService(w, w.node, publicClient, {
      threshold: l1.threshold,
      scanFloor: async () => {
        const { rollupVersion } = await w.getNodeIdentity()
        return rollupScanFloor(chain, publicClient, String(rollupVersion))
      },
    })
  })

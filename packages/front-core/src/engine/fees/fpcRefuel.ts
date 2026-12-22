import { FpcRefuelService, type FpcRefuelTarget, type ObsidionWallet } from "@obsidion/sdk"
import type { PublicClient } from "viem"
import type { ChainFacts } from "../../oxide/chainFacts"
import { rollupScanFloor } from "../../oxide/deploymentScanRange"
import { logger } from "../../utils/logger"
import { service, type Service } from "../runtime/service"
import type { FpcRefuelCursor } from "./fpcRefuelCursors"
import { FpcRefuelDeposits } from "./fpcRefuelDeposits"

export interface FpcRefuel {
  refuel(fpc: FpcRefuelTarget, cursor?: FpcRefuelCursor): Promise<FpcRefuelCursor | undefined>
}

export const pageFpcRefuel = (
  wallet: Service<ObsidionWallet>,
  l1: { publicClient: () => PublicClient; threshold: bigint },
  chain: Pick<ChainFacts, "manifestDeployments">,
): Service<FpcRefuel> =>
  service("fpcRefuel", { from: [wallet], retry: "manual" }, async ([w]) => {
    const claims = new FpcRefuelService(w, w.node)
    const publicClient = l1.publicClient()
    const deposits = new FpcRefuelDeposits(publicClient, w.node, claims, {
      scanFloor: async () => {
        const { rollupVersion } = await w.getNodeIdentity()
        return rollupScanFloor(chain, publicClient, String(rollupVersion))
      },
    })
    return {
      async refuel(fpc, cursor) {
        const balance = await claims.feeJuiceBalance(fpc.address)
        if (balance >= l1.threshold) return undefined
        logger.info(
          `[fpc-refuel] ClaimFPC fee juice ${balance} below ${l1.threshold}, scanning for skim deposits`,
        )
        const scan = await deposits.scan(fpc, cursor)
        if (scan.deposit) await claims.refuel(fpc, scan.deposit)
        else logger.info("[fpc-refuel] no claimable skim deposit in flight")
        return scan.cursor
      },
    }
  })

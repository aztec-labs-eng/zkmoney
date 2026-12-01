import {
  claimFpcRefuelMaxFee,
  FpcRefuelService,
  type FpcRefuelTarget,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { PublicClient } from "viem"
import type { ChainFacts } from "../../oxide/chainFacts"
import { rollupScanFloor } from "../../oxide/deploymentScanRange"
import { logger } from "../../utils/logger"
import { service, type Service } from "../runtime/service"
import type { FpcRefuelCursor } from "./fpcRefuelCursors"
import { FpcRefuelDeposits } from "./fpcRefuelDeposits"

/** One refuel check of an FPC: its caller decides when, and how often, checks run. */
export interface FpcRefuel {
  /**
   * Below the threshold, scans from `cursor` and sends one claimable skim deposit's `refuel`,
   * without waiting for it. Returns the cursor the FPC's next check starts at, when it has one.
   */
  refuel(fpc: FpcRefuelTarget, cursor?: FpcRefuelCursor): Promise<FpcRefuelCursor | undefined>
}

/**
 * The page's refuel check over its wallet, with the L1 client the check reads and its threshold.
 * Its scans start at the rollup's first deployment block: no deposit to its FPCs is older.
 */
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
      minAmount: claimFpcRefuelMaxFee(),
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

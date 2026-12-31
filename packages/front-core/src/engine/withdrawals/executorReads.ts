import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  L1RecoveryEscrowReader,
  L1WithdrawalFinalizationReader,
  readRetiredExecutor,
  type RetiredExecutor,
} from "@obsidion/sdk"
import { findBlockAtTime } from "../../oxide/deploymentScanRange"
import { resolveWithdrawalWiring } from "../../core/services/bridge/withdrawalWiring"
import type { QueryFactory } from "../runtime/query"
import type { TrackerRails } from "./withdrawalTracker"
import type { Address, Hex, PublicClient } from "viem"

/**
 * The tracker's L1 readers over `tuple`, and the page's bridge-out providers; null when the tuple
 * lacks the oxide-rails coordinates, where withdrawals are unavailable.
 */
export function trackerRails(
  client: PublicClient,
  tuple: OxideEnvTuple,
  bridgeOut: TrackerRails["bridgeOut"],
): TrackerRails | null {
  const wiring = resolveWithdrawalWiring(tuple)
  const publicClient = client as unknown as ConstructorParameters<
    typeof L1WithdrawalFinalizationReader
  >[0]
  const readerFor = (d: { portal: Hex }) =>
    new L1WithdrawalFinalizationReader(publicClient, { portal: d.portal })
  return (
    wiring && {
      finalizationReader: readerFor(wiring),
      deployment: { portal: wiring.portal, l2Token: wiring.l2Token },
      // A burn on a since-retired deployment finalizes on ITS portal, not the live one.
      readerForDeployment: readerFor,
      recoveryEscrowReader: new L1RecoveryEscrowReader(publicClient),
      bridgeOut,
      l1BlockAt: async (ms) =>
        findBlockAtTime(publicClient, Math.floor(ms / 1000), await publicClient.getBlockNumber()),
    }
  )
}

/** The page's reads of retired executors, each read once. */
export function withdrawalReads(client: () => PublicClient, query: QueryFactory) {
  return {
    retiredExecutorAt: query<[Address], RetiredExecutor>("retiredExecutor", {
      load: (address) => readRetiredExecutor(client(), address),
    }),
  }
}

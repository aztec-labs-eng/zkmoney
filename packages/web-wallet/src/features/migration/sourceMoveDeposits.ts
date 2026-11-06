/**
 * The deposits the account's holding moves made into a retired portal and never claimed, found from
 * the burns' recovery events alone: a move in deposits into the holding's portal, a move out into
 * its base's. Another Aztec generation's deployments hold no holdings.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deploymentScanRange, refundableMoveDeposits } from "@obsidion/front-core"
import type { FieldLike } from "@obsidion/front-core"
import { recoverMoveBurns, TokenService } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { portalContract } from "../token/oxideToken"
import type { SourceChain } from "./historicTokenContext"

export async function sourceMoveDeposits(o: {
  chain: SourceChain
  tuple: OxideEnvTuple
  /** The retired bridges whose burns may be moves. */
  sourceTuples: readonly OxideEnvTuple[]
  publicClient: PublicClient
  masterSecret: FieldLike
  scanHead: bigint
}) {
  const { chain } = o
  // A move into the portal burns on another bridge of its rollup.
  const bridges = o.sourceTuples.filter(
    (b) =>
      b.rollupVersion === o.tuple.rollupVersion &&
      b.portal.toLowerCase() !== o.tuple.portal.toLowerCase(),
  )
  if (chain.kind !== "pxe" || bridges.length === 0) return []
  const owner = chain.account.getAddress()
  const burns = []
  for (const bridge of bridges) {
    // Reading the token's events syncs it, which needs its immutables in this PXE.
    const token = AztecAddress.fromStringUnsafe(bridge.l2Token)
    await (await TokenService.create(chain.wallet, chain.account, token)).getTokenContract()
    const portal = await portalContract(o.publicClient, bridge.portal as Address).getPortalDomain()
    burns.push(...(await recoverMoveBurns({ wallet: chain.wallet, portal, owner })))
  }
  const range = await deploymentScanRange(o.publicClient, o.tuple, o.scanHead)
  return refundableMoveDeposits({
    publicClient: o.publicClient,
    portal: o.tuple.portal as Address,
    recipient: owner.toString(),
    masterSecret: o.masterSecret,
    burns,
    fromBlock: range.fromBlock,
    head: range.toBlock,
  })
}

import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError } from "@obsidion/core/errors"
import { deploymentMultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  deploymentScanRange,
  refundableSavingsDeposits,
  type FieldLike,
  type Page,
  type RefundableSavingsMove,
  type SourceChain,
} from "@obsidion/front-core/headless"
import { recoverVaultMoveBurns, TokenService } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"

type PxeChain = Extract<SourceChain, { kind: "pxe" }>
type SavingsPage = { chain: Pick<Page["chain"], "manifestBridges" | "portalDomain"> }

type MoveBurnsScan = Parameters<typeof recoverVaultMoveBurns>[0]

/** Reads the account's move burns of the token at `l2Token` off the source's PXE. */
export type ReadMoveBurns = (
  chain: PxeChain,
  token: Pick<MoveBurnsScan, "portal" | "executors"> & { l2Token: string },
) => ReturnType<typeof recoverVaultMoveBurns>

const sdkMoveBurns: ReadMoveBurns = async ({ wallet, account }, { l2Token, ...scan }) => {
  const token = await TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(l2Token))
  return recoverVaultMoveBurns({ wallet, token, owner: account.getAddress(), ...scan })
}

/**
 * Recover the deposits Savings moves made into the retired portal of `tuple`. A deposit no
 * transaction has spent is in no L2 state, so only the burn of its move leads to it.
 */
export async function sourceSavingsDeposits(o: {
  page: SavingsPage
  chain: SourceChain
  tuple: OxideEnvTuple
  /** The retired deployments, whose burns another Aztec generation's session reads. */
  sourceTuples: readonly OxideEnvTuple[]
  publicClient: PublicClient
  masterSecret: FieldLike
  scanHead: bigint
  onUnverified?: (move: RefundableSavingsMove) => void
  /** The sdk's own unless the caller passes one. */
  moveBurns?: ReadMoveBurns
}) {
  const { chain } = o
  const moves: RefundableSavingsMove[] = []
  let recipient: string
  if (chain.kind === "generation") {
    recipient = chain.session.address
    for (const tuple of o.sourceTuples) {
      if (tuple.rollupVersion !== o.tuple.rollupVersion) continue
      moves.push(...(await chain.session.savingsMoves({ tuple })))
    }
  } else {
    recipient = chain.account.getAddress().toString()
    moves.push(...(await rollupMoves({ ...o, chain })))
  }
  const range = await deploymentScanRange(o.publicClient, o.tuple, o.scanHead)
  return refundableSavingsDeposits({
    publicClient: o.publicClient,
    portal: o.tuple.portal as Address,
    recipient,
    masterSecret: o.masterSecret,
    moves,
    fromBlock: range.fromBlock,
    head: range.toBlock,
    onUnverified: o.onUnverified,
  })
}

/**
 * The account's Savings moves on the rollup of `tuple`. A move burns the token of the bridge it
 * leaves, which may still be live, so every bridge the page lists on the rollup is read.
 */
async function rollupMoves(o: {
  page: SavingsPage
  chain: PxeChain
  tuple: OxideEnvTuple
  moveBurns?: ReadMoveBurns
}): Promise<RefundableSavingsMove[]> {
  const { page, chain, moveBurns = sdkMoveBurns } = o
  const listed = await page.chain.manifestBridges.read()
  const bridges = listed.filter((bridge) => bridge.rollupVersion === o.tuple.rollupVersion)
  const listedExecutors = bridges.flatMap(({ features }) => {
    const executor = deploymentMultiStepExecutor(features ?? [])
    return executor ? [executor.address as Address] : []
  })
  const executors = [...new Set(listedExecutors)]
  const moves: RefundableSavingsMove[] = []
  for (const { portal, l2Token } of bridges) {
    const domain = await page.chain.portalDomain(portal as Address).read()
    const { burns, unread } = await moveBurns(chain, { l2Token, portal: domain, executors })
    if (unread.length) throw new WalletError("scan.incomplete", "a move's burn is not indexed yet")
    moves.push(...burns)
  }
  return moves
}

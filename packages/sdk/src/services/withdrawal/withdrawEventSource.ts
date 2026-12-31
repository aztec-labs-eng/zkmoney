/**
 * Chain-native source of the wallet's own withdrawals: the recovery events the oxide token delivers to the account,
 * one group per burn, each verified against its tx, its route read off its payload.
 * `ObsidionWallet.getPrivateEvents` syncs PXE first, so a fresh device sees its whole history once the sync reaches
 * it. Consumed by front-core's `rebuildWithdrawals`.
 */

import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { createLogger } from "@aztec-labs/foundation/log"
import { recoverWithdrawals } from "@oxide/oxide-client/withdrawal_recovery.js"
import type { WithdrawalRecoveryResult } from "@oxide/oxide-client/withdrawal_recovery.js"
import { computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { OxideTokenContract } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import {
  decodeExecutorPayout,
  decodeSwappedExecutorPayout,
  type SwappedExecutorPayoutRoute,
} from "../../oxide/withdrawal/executorPayout.js"
import {
  decodeExecutorUnwrap,
  type ExecutorUnwrapRoute,
} from "../../oxide/withdrawal/executorUnwrap.js"
import {
  decodeExecutorBridgeOut,
  type ExecutorBridgeOutRoute,
} from "../../oxide/withdrawal/executorBridgeOut.js"
import { decodeExecutorSwap, type ExecutorSwapRoute } from "../../oxide/withdrawal/executorSwap.js"
import { encodeFinalizationRequest } from "../tee/teeOperation.js"
import {
  decodeRetiredPayload,
  type RetiredExecutor,
  type RetiredPayout,
} from "../../oxide/withdrawal/retiredExecutor.js"
import { blockTimestampMs } from "../../utils/blockTimestamp.js"
import { decodeWithdrawalMemo } from "./withdrawalMemo.js"

const log = createLogger("wallet-sdk:withdraw-events")

/** One recovered withdrawal of the scanned account, through one of its portal's withdrawal executors. */
export interface ScannedWithdrawEvent {
  txHash: string
  blockNumber: number
  /** What the portal keys the withdrawal's release on. */
  withdrawalId: Hex
  /** The burn's finalization request, which builds its release without the owner's wallet. */
  finalizationRequest: Hex
  /** The executor the burn pays. */
  executor: Address
  /** What that executor takes from the withdrawal. */
  withdrawalFee: bigint
  /** The L1 address the payload names. */
  l1Recipient: Address
  /** Raw base-unit amount the burn removed. */
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  /** An unwrap to ETH the deployment's `MultiStepExecutor` runs, read off its route, with its memo's nonce. */
  executorUnwrap?: ExecutorUnwrapRoute & { nonce: Hex }
  /** What a retired executor swapped the withdrawal into. */
  retiredPayout?: RetiredPayout
  /** `l1Recipient` is an L1 escrow of an older build, not a wallet. */
  toEscrow?: true
  /** A bridge-out the deployment's `MultiStepExecutor` runs, read off its route, with its memo's nonce. */
  executorBridge?: ExecutorBridgeOutRoute & { nonce: Hex }
  /** A withdrawal as ETH on the `MultiStepExecutor`, read off its payload. */
  executorSwap?: ExecutorSwapRoute & { nonce: Hex }
  /** A swapped payout on the `MultiStepExecutor`, read off its payload; `l1Recipient` is who it pays. */
  executorSwappedPayout?: SwappedExecutorPayoutRoute & { nonce: Hex }
}

/**
 * A scan's withdrawals, and the L2 txs of those it could not read: the node has not indexed the tx,
 * or the executor's terms did not read. A later scan reads them.
 */
export interface WithdrawScan {
  withdrawals: ScannedWithdrawEvent[]
  unread: string[]
}

export interface WithdrawEventSource {
  headBlock(): Promise<number>
  /** Withdrawals in `[fromBlock, toBlockExclusive)` scoped to the account. */
  listWithdrawals(fromBlock: number, toBlockExclusive: number): Promise<ScannedWithdrawEvent[]>
  /** `listWithdrawals`, with the burns a later scan reads once the node indexes their tx. */
  scanWithdrawals(fromBlock: number, toBlockExclusive: number): Promise<WithdrawScan>
  /** Block timestamp (ms); `undefined` when the block cannot be read. */
  blockTimestampMs(blockNumber: number): Promise<number | undefined>
}

/**
 * The failed burns a later scan reads: those whose tx the node has not indexed. One it has indexed
 * will never verify, so it is logged.
 */
export async function unindexedFailures(
  failures: WithdrawalRecoveryResult["failures"],
  node: Pick<ObsidionWallet["node"], "getTxEffect">,
): Promise<string[]> {
  const unread: string[] = []
  for (const { txHash, reason } of failures)
    if (!(await node.getTxEffect(txHash))) unread.push(txHash.toString())
    else log.warn(`burn ${txHash.toString()} does not verify: ${reason}`)
  return unread
}

/**
 * The scan of what `recoverWithdrawals` returned: each burn through an executor of `portal`, and the
 * txs a later scan reads.
 */
export async function readRecoveredWithdrawals(
  recovered: Awaited<ReturnType<typeof recoverWithdrawals>>,
  deps: {
    node: Pick<ObsidionWallet["node"], "getTxEffect" | "getTxReceipt">
    portal: Address
    readExecutor(address: Address): Promise<RetiredExecutor>
    /** The deployment's `MultiStepExecutor`: the only executor whose routes the scan reads. */
    multiStepExecutor?: Address
    /** The deployment's fee jar: the only address an executor route's protocol fee pays. */
    feeJar?: Address
    /** The factory of the escrows a bridge-out's deposit refunds. */
    recoveryEscrowFactory?: Address
    /**
     * Told of each burn the moves engine may own: one whose memo names a vault move, which the scan
     * leaves out, and one the scan could not read. It changes nothing the scan returns.
     */
    onSighted?: (txHash: string) => void
  },
): Promise<WithdrawScan> {
  const { node, portal } = deps
  const unread = await unindexedFailures(recovered.failures, node)
  const executors = new Map<Address, Promise<RetiredExecutor | "unread">>()
  const scanned: ScannedWithdrawEvent[] = []
  for (const { txHash, messageHash, finalizationData, memo } of recovered.withdrawals) {
    const decoded = decodeWithdrawalMemo(memo)
    // The moves engine reads a vault move's burn.
    if (decoded.vaultMove) {
      deps.onSighted?.(txHash.toString())
      continue
    }
    const address = getAddress(finalizationData.executor.toString())
    const { multiStepExecutor } = deps
    const onMultiStep = !!multiStepExecutor && isAddressEqual(address, multiStepExecutor)
    const named =
      decoded.executorBridge ??
      decoded.executorSwap ??
      decoded.executorUnwrap ??
      decoded.executorPayout
    if (named || onMultiStep) {
      if (!onMultiStep) continue
      const payload = decodeMultiStepPayload(finalizationData.userPayload)
      const executorBridge =
        decoded.executorBridge &&
        withNonce(
          decodeExecutorBridgeOut(payload, deps.feeJar, deps.recoveryEscrowFactory),
          decoded.executorBridge,
        )
      const executorSwap =
        decoded.executorSwap && withNonce(decodeExecutorSwap(payload), decoded.executorSwap)
      const executorUnwrap =
        decoded.executorUnwrap &&
        withNonce(decodeExecutorUnwrap(payload, deps.feeJar), decoded.executorUnwrap)
      const executorSwappedPayout =
        decoded.executorPayout &&
        withNonce(
          decodeSwappedExecutorPayout(
            payload,
            deps.feeJar,
            finalizationData.amount - finalizationData.proverTip,
          ),
          decoded.executorPayout,
        )
      // A plain payout's memo is empty: its payload names everything.
      const executorPayout =
        memo.length === 0 ? decodeExecutorPayout(payload, deps.feeJar) : undefined
      const payout = executorPayout ?? executorSwappedPayout
      const route = executorBridge ?? executorSwap ?? executorUnwrap ?? payout
      if (!route) {
        log.warn(`burn ${txHash.toString()} runs a route the scan does not read`)
        continue
      }
      const { blockNumber } = await node.getTxReceipt(txHash)
      if (blockNumber === undefined) {
        unread.push(txHash.toString())
        continue
      }
      scanned.push({
        txHash: txHash.toString(),
        blockNumber: Number(blockNumber),
        withdrawalId: computeWithdrawalId(txHash, messageHash).toString() as Hex,
        finalizationRequest: encodeFinalizationRequest(finalizationData),
        executor: address,
        withdrawalFee: route.fee,
        l1Recipient: payout?.recipient ?? address,
        amount: finalizationData.amount,
        proverTip: finalizationData.proverTip,
        relayerTip: payload.relayerTip,
        ...(executorBridge && { executorBridge }),
        ...(executorSwap && { executorSwap }),
        ...(executorUnwrap && { executorUnwrap }),
        ...(executorSwappedPayout && { executorSwappedPayout }),
      })
      continue
    }
    let read = executors.get(address)
    if (!read) {
      read = deps.readExecutor(address).catch((error: unknown) => {
        log.warn(`executor ${address} unread: ${String(error)}`)
        return "unread" as const
      })
      executors.set(address, read)
    }
    const executor = await read
    if (executor === "unread") {
      unread.push(txHash.toString())
      continue
    }
    if (!isAddressEqual(executor.portal, portal)) continue
    const { blockNumber } = await node.getTxReceipt(txHash)
    if (blockNumber === undefined) {
      unread.push(txHash.toString())
      continue
    }
    const { recipient, relayerTip, payout, toEscrow } = decodeRetiredPayload(
      finalizationData.userPayload,
      memo,
    )
    scanned.push({
      txHash: txHash.toString(),
      blockNumber: Number(blockNumber),
      withdrawalId: computeWithdrawalId(txHash, messageHash).toString() as Hex,
      finalizationRequest: encodeFinalizationRequest(finalizationData),
      executor: executor.address,
      withdrawalFee: executor.fee,
      l1Recipient: recipient,
      amount: finalizationData.amount,
      proverTip: finalizationData.proverTip,
      relayerTip,
      ...(payout && { retiredPayout: payout }),
      ...(toEscrow && { toEscrow }),
    })
  }
  for (const txHash of unread) deps.onSighted?.(txHash)
  return { withdrawals: scanned, unread }
}

export function createWithdrawEventSource(deps: {
  wallet: ObsidionWallet
  portal: PortalDomain
  accountAddress: string
  /** The terms of a retired executor a burn names. A burn through one of another portal is skipped. */
  readExecutor(address: Address): Promise<RetiredExecutor>
  /** The deployment's `MultiStepExecutor`, whose routes the scan reads. */
  multiStepExecutor?: Address
  /** The deployment's fee jar, which an executor route's protocol fee pays. */
  feeJar?: Address
  /** The factory of the escrows a bridge-out's deposit refunds. */
  recoveryEscrowFactory?: Address
  onSighted?: (txHash: string) => void
}): WithdrawEventSource {
  const owner = AztecAddress.fromStringUnsafe(deps.accountAddress)
  const node = deps.wallet.node
  const portal = getAddress(deps.portal.l1Portal.toString())
  const scanWithdrawals = async (
    fromBlock: number,
    toBlockExclusive: number,
  ): Promise<WithdrawScan> =>
    readRecoveredWithdrawals(
      await recoverWithdrawals({
        wallet: deps.wallet,
        chain: node,
        portal: deps.portal,
        owner,
        recoveryEventMetadata: OxideTokenContract.events.WithdrawalRecoveryChunk,
        filter: { fromBlock: BlockNumber(fromBlock), toBlock: BlockNumber(toBlockExclusive) },
      }),
      {
        node,
        portal,
        readExecutor: deps.readExecutor,
        multiStepExecutor: deps.multiStepExecutor,
        feeJar: deps.feeJar,
        recoveryEscrowFactory: deps.recoveryEscrowFactory,
        onSighted: deps.onSighted,
      },
    )
  return {
    headBlock: async () => Number(await node.getBlockNumber()),
    scanWithdrawals,
    listWithdrawals: async (fromBlock, toBlockExclusive) =>
      (await scanWithdrawals(fromBlock, toBlockExclusive)).withdrawals,
    blockTimestampMs: (blockNumber) => blockTimestampMs(node, blockNumber),
  }
}

/** A route read off a payload, with the nonce its memo carries. */
function withNonce<R>(
  route: R | undefined,
  memo: { nonce: Hex },
): (R & { nonce: Hex }) | undefined {
  return route && { ...route, nonce: memo.nonce }
}

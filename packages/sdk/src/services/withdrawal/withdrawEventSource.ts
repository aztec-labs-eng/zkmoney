/**
 * Chain-native source of the wallet's own withdrawals: the recovery events the oxide token delivers to the account,
 * one group per burn, each verified against its tx, with any escrow's args decoded off its memo.
 * `ObsidionWallet.getPrivateEvents` syncs PXE first, so a fresh device sees its whole history once the sync reaches
 * it. Consumed by front-core's `rebuildWithdrawals`.
 */

import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { createLogger } from "@aztec-labs/foundation/log"
import { recoverWithdrawals } from "@oxide/oxide-client/withdrawal_recovery.js"
import type { WithdrawalRecoveryResult } from "@oxide/oxide-client/withdrawal_recovery.js"
import { computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import { StablecoinWithdrawalRoute } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { getAddress, isAddressEqual, type Address, type Hex } from "viem"
import { OxideTokenContract } from "@obsidion/contracts"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import {
  decodeExecutorAcrossOut,
  type ExecutorAcrossOutRoute,
} from "../../oxide/withdrawal/executorAcrossOut.js"
import {
  decodeExecutorPayout,
  decodeSwappedExecutorPayout,
  type SwappedExecutorPayoutRoute,
} from "../../oxide/withdrawal/executorPayout.js"
import {
  decodeExecutorUnwrap,
  type ExecutorUnwrapRoute,
} from "../../oxide/withdrawal/executorUnwrap.js"
import { decodeWalletWithdrawalPayload } from "../../oxide/withdrawal/plainWithdrawal.js"
import {
  decodeExecutorBridgeOut,
  type ExecutorBridgeOutRoute,
} from "../../oxide/withdrawal/executorBridgeOut.js"
import { decodeExecutorSwap, type ExecutorSwapRoute } from "../../oxide/withdrawal/executorSwap.js"
import type { WithdrawalExecutor } from "../../oxide/withdrawal/withdrawalExecutor.js"
import {
  decodeWithdrawalMemo,
  memoDerivesEscrow,
  type BridgeWithdrawalMemo,
  type SkyWithdrawalMemo,
  type SwapWithdrawalMemo,
  type WithdrawalMemo,
} from "./withdrawalMemo.js"

const log = createLogger("wallet-sdk:withdraw-events")

/** One recovered withdrawal of the scanned account, through one of its portal's withdrawal executors. */
export interface ScannedWithdrawEvent {
  txHash: string
  blockNumber: number
  /** What the portal keys the withdrawal's release on. */
  withdrawalId: Hex
  /** The executor the burn pays. */
  executor: Address
  /** What that executor takes from the withdrawal. */
  withdrawalFee: bigint
  /** The L1 address the executor pays: the recipient, or the escrow of a swap, a Sky move or a bridge-out. */
  l1Recipient: Address
  /** Raw base-unit amount the burn removed. */
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  /** The swap the burn funds. Present only when the memo's escrow args derive `l1Recipient`. */
  swap?: SwapWithdrawalMemo
  /** The Sky savings move the burn funds, on the same condition. */
  sky?: SkyWithdrawalMemo
  /** The bridge-out the burn funds, on the same condition. */
  bridge?: BridgeWithdrawalMemo
  /** An unwrap to ETH the deployment's `MultiStepExecutor` runs, read off its route, with its memo's nonce. */
  executorUnwrap?: ExecutorUnwrapRoute & { nonce: Hex }
  /** A payout the stablecoin withdrawal executor swaps at release, with the nonce its memo names. */
  stablecoin?: { output: "DAI" | "USDC" | "USDT"; minOut: bigint; daiForGas: bigint; nonce: Hex }
  /** A bridge-out the deployment's `MultiStepExecutor` runs, read off its route, with its memo's nonce. */
  executorBridge?: ExecutorBridgeOutRoute & { nonce: Hex }
  /**
   * A withdrawal to another chain the `MultiStepExecutor` runs that is no DAI-to-stablecoin
   * bridge-out: of WETH to any token, or of DAI to ETH. Read off its route.
   */
  executorAcrossOut?: ExecutorAcrossOutRoute & { nonce: Hex }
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

/** `memo` when its escrow's args derive `escrow` from its factory, else no escrow. */
export function memoForEscrow(
  memo: WithdrawalMemo,
  escrow: Address,
): Pick<WithdrawalMemo, "swap" | "sky" | "bridge"> {
  const { swap, sky, bridge } = memo
  const named = swap ? { swap } : sky ? { sky } : bridge ? { bridge } : undefined
  return named && memoDerivesEscrow(named, escrow) ? named : {}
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

const PAYOUT_OUTPUTS: Record<StablecoinWithdrawalRoute, "DAI" | "USDC" | "USDT"> = {
  [StablecoinWithdrawalRoute.DAI]: "DAI",
  [StablecoinWithdrawalRoute.USDC]: "USDC",
  [StablecoinWithdrawalRoute.USDT]: "USDT",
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
    readExecutor(address: Address): Promise<WithdrawalExecutor>
    /** The deployment's `MultiStepExecutor`: the only executor whose routes the scan reads. */
    multiStepExecutor?: Address
    /** The deployment's fee jar: the only address an executor route's protocol fee pays. */
    feeJar?: Address
    /**
     * Told of each burn the moves engine may own: one whose memo names a vault move, which the scan
     * leaves out, and one the scan could not read. It changes nothing the scan returns.
     */
    onSighted?: (txHash: string) => void
  },
): Promise<WithdrawScan> {
  const { node, portal } = deps
  const unread = await unindexedFailures(recovered.failures, node)
  const executors = new Map<Address, Promise<WithdrawalExecutor | "unread">>()
  const scanned: ScannedWithdrawEvent[] = []
  for (const { txHash, messageHash, finalizationData, memo } of recovered.withdrawals) {
    const decoded = decodeWithdrawalMemo(memo)
    // A vault move's burn pays an executor with no plain terms; the moves engine reads it.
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
        withNonce(decodeExecutorBridgeOut(payload, deps.feeJar), decoded.executorBridge)
      // Every other withdrawal to another chain carries the bridge-out's memo, with a route of its own.
      const executorAcrossOut =
        decoded.executorBridge &&
        !executorBridge &&
        withNonce(decodeExecutorAcrossOut(payload, deps.feeJar), decoded.executorBridge)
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
      const route = executorBridge ?? executorAcrossOut ?? executorSwap ?? executorUnwrap ?? payout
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
        executor: address,
        withdrawalFee: route.fee,
        l1Recipient: payout?.recipient ?? address,
        amount: finalizationData.amount,
        proverTip: finalizationData.proverTip,
        relayerTip: payload.relayerTip,
        ...(executorBridge && { executorBridge }),
        ...(executorAcrossOut && { executorAcrossOut }),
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
    const { recipient, relayerTip, stablecoin } = decodeWalletWithdrawalPayload(
      finalizationData.userPayload,
    )
    const l1Recipient = getAddress(recipient.toString())
    // Only a payout with a swap carries a nonce: a DAI one without a gas share needs no recovery.
    const nonce = decoded.stablecoin?.nonce
    scanned.push({
      txHash: txHash.toString(),
      blockNumber: Number(blockNumber),
      withdrawalId: computeWithdrawalId(txHash, messageHash).toString() as Hex,
      executor: executor.address,
      withdrawalFee: executor.fee,
      l1Recipient,
      amount: finalizationData.amount,
      proverTip: finalizationData.proverTip,
      relayerTip,
      ...memoForEscrow(decoded, l1Recipient),
      ...(stablecoin && nonce
        ? {
            stablecoin: {
              output: PAYOUT_OUTPUTS[stablecoin.route],
              minOut: stablecoin.minOut,
              daiForGas: stablecoin.daiForGas,
              nonce,
            },
          }
        : {}),
    })
  }
  for (const txHash of unread) deps.onSighted?.(txHash)
  return { withdrawals: scanned, unread }
}

export function createWithdrawEventSource(deps: {
  wallet: ObsidionWallet
  portal: PortalDomain
  accountAddress: string
  /** The terms of an executor a burn names. A burn through an executor of another portal is skipped. */
  readExecutor(address: Address): Promise<WithdrawalExecutor>
  /** The deployment's `MultiStepExecutor`, whose routes the scan reads. */
  multiStepExecutor?: Address
  /** The deployment's fee jar, which an executor route's protocol fee pays. */
  feeJar?: Address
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
        onSighted: deps.onSighted,
      },
    )
  return {
    headBlock: async () => Number(await node.getBlockNumber()),
    scanWithdrawals,
    listWithdrawals: async (fromBlock, toBlockExclusive) =>
      (await scanWithdrawals(fromBlock, toBlockExclusive)).withdrawals,
    async blockTimestampMs(blockNumber) {
      try {
        const block = await node.getBlockData(BlockNumber(blockNumber))
        const ts = block?.header.globalVariables.timestamp
        return ts === undefined ? undefined : Number(ts) * 1000
      } catch {
        return undefined
      }
    },
  }
}

/** A route read off a payload, with the nonce its memo carries. */
function withNonce<R>(
  route: R | undefined,
  memo: { nonce: Hex },
): (R & { nonce: Hex }) | undefined {
  return route && { ...route, nonce: memo.nonce }
}

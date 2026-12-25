/**
 * Chain-native source of the wallet's own withdrawals: the recovery events the oxide token delivers to the account,
 * one group per burn, each verified against its tx, with any escrow's args decoded off its memo.
 * `ObsidionWallet.getPrivateEvents` syncs PXE first, so a fresh device sees its whole history once the sync reaches
 * it. Consumed by front-core's `rebuildWithdrawals`.
 */

import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { createLogger } from "@aztec-labs/foundation/log"
import type { WithdrawalRecoveryResult } from "@oxide/oxide-client/withdrawal_recovery.js"
import { StablecoinWithdrawalRoute } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { getAddress, isAddressEqual, type Address, type Hex } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { decodeWalletWithdrawalPayload } from "../../oxide/withdrawal/plainWithdrawal.js"
import type { WithdrawalExecutor } from "../../oxide/withdrawal/withdrawalExecutor.js"
import {
  recoverBurns,
  type BurnRecoveryFailure,
  type RecoveredBurns,
} from "../../oxide/withdrawal/burnWithdrawals.js"
import {
  signedWithdrawal,
  withdrawalIdentity,
  type WithdrawalIdentity,
} from "../../oxide/withdrawal/withdrawalIdentity.js"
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
  /** A payout the stablecoin withdrawal executor swaps at release, with the nonce its memo names. */
  stablecoin?: { output: "DAI" | "USDC" | "USDT"; minOut: bigint; daiForGas: bigint; nonce: Hex }
}

/**
 * A scan's withdrawals, and the L2 txs of those it could not read: the node has not indexed the tx,
 * its recovery events did not yet verify, or its receipt or the executor's terms did not read. A
 * later scan reads them.
 */
export interface WithdrawScan {
  withdrawals: ScannedWithdrawEvent[]
  unread: string[]
  /** Those of `unread` that failed though the node has indexed them. A move replay waits for none. */
  unverified?: string[]
  /** What the node threw for a burn's effect or its receipt. A move replay fails with it. */
  nodeError?: unknown
}

/** A scanned withdrawal, named as its send reported it. */
export type ScannedWithdrawal = ScannedWithdrawEvent &
  WithdrawalIdentity & {
    /** The executor its payload is for, where it pays `l1Recipient` the burned token and no gas share. */
    direct?: "plain" | "stablecoin"
  }

/** A scan that says what each burn holds. `isWholeBurn` tells whether it found all of one. */
export interface BurnScan extends WithdrawScan {
  withdrawals: ScannedWithdrawal[]
  unverified: string[]
  /** The L2 txs of failed burns that attest no withdrawal, so no later scan reads one. */
  unreadable: string[]
  /** The ID of every withdrawal each recovered burn attests, by its `txHash`. */
  attested: RecoveredBurns["attested"]
}

export interface WithdrawEventSource {
  headBlock(): Promise<number>
  /**
   * Withdrawals in `[fromBlock, toBlockExclusive)` scoped to the account. A list cannot name a burn it
   * leaves out, so it rejects when the node fails to answer for one.
   */
  listWithdrawals(fromBlock: number, toBlockExclusive: number): Promise<ScannedWithdrawEvent[]>
  /** The withdrawals of the same range, with the burns the scan could not read. */
  scanWithdrawals(fromBlock: number, toBlockExclusive: number): Promise<WithdrawScan>
  /** Block timestamp (ms); `undefined` when the block cannot be read. */
  blockTimestampMs(blockNumber: number): Promise<number | undefined>
}

/** The source {@link createWithdrawEventSource} makes. */
export interface BurnEventSource extends WithdrawEventSource {
  scanWithdrawals(fromBlock: number, toBlockExclusive: number): Promise<BurnScan>
  /** The same scan of the burns of `txHashes` alone. One the PXE has no event of is in no list of it. */
  scanBurns(txHashes: readonly string[]): Promise<BurnScan>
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
 * The failed burns a vault move replay waits for: those whose tx the node has not indexed. It drops
 * one the node has indexed, and logs it.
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

const failedBurns = (
  { failures }: Pick<RecoveredBurns, "failures">,
  kind: (failure: BurnRecoveryFailure) => boolean,
): string[] => failures.filter(kind).map(({ txHash }) => txHash.toString())

const nodeErrorIn = ({ failures }: Pick<RecoveredBurns, "failures">): unknown =>
  failures.find(({ nodeError }) => nodeError !== undefined)?.nodeError

const PAYOUT_OUTPUTS: Record<StablecoinWithdrawalRoute, "DAI" | "USDC" | "USDT"> = {
  [StablecoinWithdrawalRoute.DAI]: "DAI",
  [StablecoinWithdrawalRoute.USDC]: "USDC",
  [StablecoinWithdrawalRoute.USDT]: "USDT",
}

/** The one reading of a signed payload as a direct payout. A Sky executor redeems what it takes. */
const directPayout = (
  { kind }: WithdrawalExecutor,
  { stablecoin }: ReturnType<typeof decodeWalletWithdrawalPayload>,
): ScannedWithdrawal["direct"] => {
  if (kind === "sky") return undefined
  if (!stablecoin) return "plain"
  const { route, daiForGas } = stablecoin
  return route === StablecoinWithdrawalRoute.DAI && daiForGas === 0n ? "stablecoin" : undefined
}

/**
 * The scan of what `recoverBurns` returned: each burn through an executor of `portal`, and the
 * txs a later scan reads. A failed burn the node has indexed is in neither.
 */
export async function readRecoveredWithdrawals(
  recovered: Pick<RecoveredBurns, "withdrawals" | "failures">,
  deps: {
    node: Pick<ObsidionWallet["node"], "getTxReceipt">
    portal: Address
    readExecutor(address: Address): Promise<WithdrawalExecutor>
    /**
     * Told of each burn the moves engine may own: one whose memo names a vault move, which the scan
     * leaves out, and one the scan could not read. It changes nothing the scan returns.
     */
    onSighted?: (txHash: string) => void
    /** Told what a receipt read threw, whose burn is then unread. Absent, the read rejects with it. */
    onReceiptError?: (error: unknown) => void
  },
): Promise<Pick<BurnScan, "withdrawals" | "unread">> {
  const { node, portal } = deps
  const blockOf = async (txHash: TxHash) => {
    try {
      return (await node.getTxReceipt(txHash)).blockNumber
    } catch (error) {
      if (!deps.onReceiptError) throw error
      deps.onReceiptError(error)
      return undefined
    }
  }
  const unread = failedBurns(recovered, (f) => !f.indexed)
  const executors = new Map<Address, Promise<WithdrawalExecutor | "unread">>()
  const scanned: ScannedWithdrawal[] = []
  for (const { txHash, messageHash, finalizationData, memo } of recovered.withdrawals) {
    const decoded = decodeWithdrawalMemo(memo)
    // A vault move's burn pays an executor with no plain terms; the moves engine reads it.
    if (decoded.vaultMove) {
      deps.onSighted?.(txHash.toString())
      continue
    }
    const address = getAddress(finalizationData.executor.toString())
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
    const blockNumber = await blockOf(txHash)
    if (blockNumber === undefined) {
      unread.push(txHash.toString())
      continue
    }
    const payload = decodeWalletWithdrawalPayload(finalizationData.userPayload)
    const { recipient, relayerTip, stablecoin } = payload
    const l1Recipient = getAddress(recipient.toString())
    // Only a payout with a swap carries a nonce: a DAI one without a gas share needs no recovery.
    const nonce = decoded.stablecoin?.nonce
    scanned.push({
      ...withdrawalIdentity(txHash, signedWithdrawal(messageHash, finalizationData)),
      txHash: txHash.toString(),
      blockNumber: Number(blockNumber),
      executor: executor.address,
      withdrawalFee: executor.fee,
      l1Recipient,
      proverTip: finalizationData.proverTip,
      relayerTip,
      direct: directPayout(executor, payload),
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
  const unreadBurns = [...new Set(unread)]
  for (const txHash of unreadBurns) deps.onSighted?.(txHash)
  return { withdrawals: scanned, unread: unreadBurns }
}

export function createWithdrawEventSource(deps: {
  wallet: ObsidionWallet
  portal: PortalDomain
  accountAddress: string
  /** The terms of an executor a burn names. A burn through an executor of another portal is skipped. */
  readExecutor(address: Address): Promise<WithdrawalExecutor>
  onSighted?: (txHash: string) => void
}): BurnEventSource {
  const owner = AztecAddress.fromStringUnsafe(deps.accountAddress)
  const node = deps.wallet.node
  const portal = getAddress(deps.portal.l1Portal.toString())
  const recover = (filter: Parameters<typeof recoverBurns>[0]["filter"]) =>
    recoverBurns({ wallet: deps.wallet, node, portal: deps.portal, owner, filter })
  const range = (fromBlock: number, toBlockExclusive: number) => ({
    fromBlock: BlockNumber(fromBlock),
    toBlock: BlockNumber(toBlockExclusive),
  })
  const scanOf = async (recovered: RecoveredBurns): Promise<BurnScan> => {
    let nodeError = nodeErrorIn(recovered)
    const onReceiptError = (error: unknown) => void (nodeError ??= error)
    const scan = await readRecoveredWithdrawals(recovered, {
      ...deps,
      node,
      portal,
      onReceiptError,
    })
    const unverified = failedBurns(recovered, (f) => f.indexed && !f.permanent)
    const unreadable = failedBurns(recovered, (f) => f.permanent)
    const unread = [...scan.unread, ...unverified]
    return { ...scan, unread, unverified, unreadable, nodeError, attested: recovered.attested }
  }
  return {
    headBlock: async () => Number(await node.getBlockNumber()),
    scanWithdrawals: async (fromBlock, toBlockExclusive) =>
      scanOf(await recover(range(fromBlock, toBlockExclusive))),
    async scanBurns(txHashes) {
      const read = txHashes.map((txHash) => recover({ txHash: TxHash.fromString(txHash) }))
      const burns = await Promise.all(read)
      return scanOf({
        withdrawals: burns.flatMap(({ withdrawals }) => withdrawals),
        failures: burns.flatMap(({ failures }) => failures),
        attested: new Map(burns.flatMap(({ attested }) => [...attested])),
      })
    },
    async listWithdrawals(fromBlock, toBlockExclusive) {
      const recovered = await recover(range(fromBlock, toBlockExclusive))
      const nodeError = nodeErrorIn(recovered)
      if (nodeError !== undefined) throw nodeError
      return (await readRecoveredWithdrawals(recovered, { ...deps, node, portal })).withdrawals
    },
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

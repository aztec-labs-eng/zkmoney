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

export interface ScannedWithdrawEvent {
  txHash: string
  blockNumber: number
  withdrawalId: Hex
  executor: Address
  withdrawalFee: bigint
  l1Recipient: Address
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  swap?: SwapWithdrawalMemo
  sky?: SkyWithdrawalMemo
  bridge?: BridgeWithdrawalMemo
  executorUnwrap?: ExecutorUnwrapRoute & { nonce: Hex }
  stablecoin?: { output: "DAI" | "USDC" | "USDT"; minOut: bigint; daiForGas: bigint; nonce: Hex }
  executorBridge?: ExecutorBridgeOutRoute & { nonce: Hex }
  executorSwap?: ExecutorSwapRoute & { nonce: Hex }
}

export interface WithdrawScan {
  withdrawals: ScannedWithdrawEvent[]
  unread: string[]
}

export interface WithdrawEventSource {
  headBlock(): Promise<number>
  listWithdrawals(fromBlock: number, toBlockExclusive: number): Promise<ScannedWithdrawEvent[]>
  scanWithdrawals(fromBlock: number, toBlockExclusive: number): Promise<WithdrawScan>
  blockTimestampMs(blockNumber: number): Promise<number | undefined>
}

export function memoForEscrow(
  memo: WithdrawalMemo,
  escrow: Address,
): Pick<WithdrawalMemo, "swap" | "sky" | "bridge"> {
  const { swap, sky, bridge } = memo
  const named = swap ? { swap } : sky ? { sky } : bridge ? { bridge } : undefined
  return named && memoDerivesEscrow(named, escrow) ? named : {}
}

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

export async function readRecoveredWithdrawals(
  recovered: Awaited<ReturnType<typeof recoverWithdrawals>>,
  deps: {
    node: Pick<ObsidionWallet["node"], "getTxEffect" | "getTxReceipt">
    portal: Address
    readExecutor(address: Address): Promise<WithdrawalExecutor>
    multiStepExecutor?: Address
    feeJar?: Address
    onSighted?: (txHash: string) => void
  },
): Promise<WithdrawScan> {
  const { node, portal } = deps
  const unread = await unindexedFailures(recovered.failures, node)
  const executors = new Map<Address, Promise<WithdrawalExecutor | "unread">>()
  const scanned: ScannedWithdrawEvent[] = []
  for (const { txHash, messageHash, finalizationData, memo } of recovered.withdrawals) {
    const decoded = decodeWithdrawalMemo(memo)
    if (decoded.vaultMove) {
      deps.onSighted?.(txHash.toString())
      continue
    }
    const address = getAddress(finalizationData.executor.toString())
    if (decoded.executorBridge || decoded.executorSwap || decoded.executorUnwrap) {
      const { multiStepExecutor } = deps
      if (!multiStepExecutor || !isAddressEqual(address, multiStepExecutor)) continue
      const payload = decodeMultiStepPayload(finalizationData.userPayload)
      const executorBridge =
        decoded.executorBridge &&
        withNonce(decodeExecutorBridgeOut(payload, deps.feeJar), decoded.executorBridge)
      const executorSwap =
        decoded.executorSwap && withNonce(decodeExecutorSwap(payload), decoded.executorSwap)
      const executorUnwrap =
        decoded.executorUnwrap &&
        withNonce(decodeExecutorUnwrap(payload, deps.feeJar), decoded.executorUnwrap)
      const route = executorBridge ?? executorSwap ?? executorUnwrap
      if (!route) {
        log.warn(`burn ${txHash.toString()} names a route its payload does not run`)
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
        l1Recipient: address,
        amount: finalizationData.amount,
        proverTip: finalizationData.proverTip,
        relayerTip: payload.relayerTip,
        ...(executorBridge && { executorBridge }),
        ...(executorSwap && { executorSwap }),
        ...(executorUnwrap && { executorUnwrap }),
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
  readExecutor(address: Address): Promise<WithdrawalExecutor>
  multiStepExecutor?: Address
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

function withNonce<R>(
  route: R | undefined,
  memo: { nonce: Hex },
): (R & { nonce: Hex }) | undefined {
  return route && { ...route, nonce: memo.nonce }
}

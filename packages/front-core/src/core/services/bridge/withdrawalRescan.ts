import { formatUnits, type Hash, type Hex } from "viem"
import type { Holding } from "@obsidion/core/oxide"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import {
  acrossBridgeRoute,
  type ScannedWithdrawEvent,
  type WithdrawEventSource,
} from "@obsidion/sdk"
import { syncCatchUp } from "../../../engine/store/catchUp"
import { newWithdrawalLocalId, type Withdrawals } from "../../../engine/withdrawals/withdrawals"
import type { OnNetwork } from "../../../types/networkStamp"
import type { WithdrawalDeployment, WithdrawalRecord } from "./types"

export const isMoveBurn = (
  burn: Pick<
    ScannedWithdrawEvent,
    "sky" | "executor" | "executorBridge" | "executorSwap" | "executorUnwrap"
  >,
  holdings: readonly Holding[],
): boolean =>
  burn.sky !== undefined ||
  (burn.executorBridge === undefined &&
    burn.executorSwap === undefined &&
    burn.executorUnwrap === undefined &&
    holdings.some(
      (holding) =>
        holding.rail === "executor" &&
        holding.executor.address.toLowerCase() === burn.executor.toLowerCase(),
    ))

export interface WithdrawalRescanDeps {
  source: WithdrawEventSource
  store: Pick<Withdrawals, "ready" | "byHash" | "adopt" | "migrateExecutors">
  tokenSymbol: string
  tokenDecimals: number
  networkId: string
  deployment?: Omit<WithdrawalDeployment, "executor">
  fromBlock?: number
  keep?: (event: ScannedWithdrawEvent) => boolean
  now: () => number
  chainName?: (chainId: number) => string | undefined
  report?: (summary: WithdrawalRescanSummary) => void
}

export interface WithdrawalRescanSummary {
  tokenSymbol: string
  events: number
  unknown: number
  created: WithdrawalRecord[]
  savingsMoves: number
}

export async function rebuildWithdrawals(deps: WithdrawalRescanDeps): Promise<WithdrawalRecord[]> {
  await deps.store.ready
  const head = await deps.source.headBlock()
  const events = await deps.source.listWithdrawals(deps.fromBlock ?? 1, head + 1)
  const byTxHash = new Map(events.map((event) => [event.txHash.toLowerCase(), event]))
  await deps.store.migrateExecutors((record) => {
    const event = record.l2TxHash && byTxHash.get(record.l2TxHash.toLowerCase())
    return event
      ? { executor: event.executor as Hex, withdrawalFee: event.withdrawalFee }
      : undefined
  })
  const held = await Promise.all(events.map((event) => deps.store.byHash(event.txHash)))
  const missing = events
    .filter((event, i) => !held[i] && (deps.keep?.(event) ?? true))
    .sort((a, b) => a.blockNumber - b.blockNumber)
  const end = missing.length && syncCatchUp.status.get() ? syncCatchUp.begin() : undefined
  const created: WithdrawalRecord[] = []
  try {
    for (const event of missing) {
      const blockTime = await deps.source.blockTimestampMs(event.blockNumber)
      const startTime = blockTime ?? deps.now()
      const rebuilt = rebuiltRecord(event, startTime, deps, blockTime === undefined)
      const { record, adopted } = await deps.store.adopt(rebuilt)
      if (adopted) created.push(record)
    }
  } finally {
    end?.()
  }
  deps.report?.({
    tokenSymbol: deps.tokenSymbol,
    events: events.length,
    unknown: missing.length,
    created,
    savingsMoves: created.filter((record) => record.skyMove).length,
  })
  return created
}

function rebuiltRecord(
  event: ScannedWithdrawEvent,
  startTime: number,
  deps: WithdrawalRescanDeps,
  startTimeEstimated: boolean,
): OnNetwork<WithdrawalRecord> {
  const { swap, sky, bridge, stablecoin, executorBridge, executorSwap, executorUnwrap } = event
  return {
    localId: newWithdrawalLocalId(deps.now()),
    networkId: deps.networkId,
    l2TxHash: event.txHash as Hash,
    blockNumber: event.blockNumber,
    recipient:
      swap?.recipient ??
      bridge?.recipient ??
      executorBridge?.recipient ??
      executorSwap?.recipient ??
      executorUnwrap?.recipient ??
      event.l1Recipient,
    recipientProvenance: "saved-recipient",
    amount: formatUnits(event.amount, deps.tokenDecimals),
    rawAmount: event.amount.toString(),
    relayerTip: event.relayerTip.toString(),
    ...(event.withdrawalFee > 0n ? { withdrawalFee: event.withdrawalFee.toString() } : {}),
    ...(event.proverTip > 0n ? { proverTip: event.proverTip.toString() } : {}),
    tokenSymbol: deps.tokenSymbol,
    tokenDecimals: deps.tokenDecimals,
    phase: "l2_mined",
    startTime,
    ...(deps.deployment
      ? { deployment: { ...deps.deployment, executor: event.executor as Hex } }
      : {}),
    rebuilt: true,
    ...(startTimeEstimated ? { startTimeEstimated: true } : {}),
    ...(swap
      ? {
          swapOutput: swap.output,
          swapEscrow: event.l1Recipient,
          swapEscrowFactory: swap.factory,
          swapEscrowLayout: "v2",
          swapNonce: swap.nonce,
          swapRecoveryCommitment: swap.recoveryCommitment,
          swapRelayerTip: swap.relayerTip.toString(),
          ...(swap.daiForGas > 0n ? { swapDaiForGas: swap.daiForGas.toString() } : {}),
          ...(swap.minEthForGas > 0n ? { swapMinEthForGas: swap.minEthForGas.toString() } : {}),
        }
      : {}),
    ...(bridge
      ? {
          swapOutput: bridge.token,
          swapOutputDecimals: acrossBridgeRoute(bridge.token, bridge.chainId)
            ?.acrossOutputTokenDecimals,
          swapEscrow: event.l1Recipient,
          swapEscrowFactory: bridge.factory,
          bridgeOut: {
            provider: bridge.provider,
            chainId: bridge.chainId,
            chainName: deps.chainName?.(bridge.chainId) ?? String(bridge.chainId),
            minReceived: bridge.minReceived.toString(),
            acrossFee: bridge.fee.toString(),
            nonce: bridge.nonce,
            recoveryCommitment: bridge.recoveryCommitment,
            relayerTip: bridge.relayerTip.toString(),
          },
        }
      : {}),
    ...(executorBridge
      ? {
          swapOutput: executorBridge.token,
          swapOutputDecimals: acrossBridgeRoute(executorBridge.token, executorBridge.chainId)
            ?.acrossOutputTokenDecimals,
          bridgeOut: {
            provider: "across",
            chainId: executorBridge.chainId,
            chainName: deps.chainName?.(executorBridge.chainId) ?? String(executorBridge.chainId),
            minReceived: executorBridge.minReceived.toString(),
            acrossFee: executorBridge.acrossFee.toString(),
            nonce: executorBridge.nonce,
            relayerTip: event.relayerTip.toString(),
            executor: event.executor,
            refundTo: executorBridge.refundTo,
          },
          relayerTip: "0",
        }
      : {}),
    ...(executorSwap
      ? {
          swapOutput: "ETH",
          swapOutputDecimals: 18,
          swapRelayerTip: event.relayerTip.toString(),
          executorSwap: {
            executor: event.executor,
            nonce: executorSwap.nonce,
            minOut: executorSwap.minOut.toString(),
            wethAdapter: executorSwap.wethAdapter,
          },
          relayerTip: "0",
        }
      : {}),
    ...(executorUnwrap
      ? { executorUnwrap: { executor: event.executor, nonce: executorUnwrap.nonce } }
      : {}),
    ...(stablecoin
      ? {
          stablecoinPayout: {
            output: stablecoin.output,
            minOut: stablecoin.minOut.toString(),
            ...(stablecoin.daiForGas > 0n ? { daiForGas: stablecoin.daiForGas.toString() } : {}),
            nonce: stablecoin.nonce,
          },
        }
      : {}),
    ...(sky
      ? {
          skyMove: {
            direction: sky.route === SkyRoute.Stake ? "in" : "out",
            factory: sky.factory,
            recipientCommitment: sky.recipientCommitment,
            recoveryCommitment: sky.recoveryCommitment,
            relayerTip: sky.relayerTip.toString(),
            nonce: sky.nonce,
          },
        }
      : {}),
  }
}

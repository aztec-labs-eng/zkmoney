/**
 * Rebuild the withdrawal records a store lost from the account's own recovery events. Every burn
 * the account made delivered its finalization data to it, which names the executor and the L1
 * address the burn pays, the amount and the relayer tip. A swap's, a Sky move's or an escrow
 * bridge-out's memo also carries the escrow args, and an executor route's memo carries the nonce
 * its recovery derives from, so a fresh device gets its history back — and with it a stuck
 * escrow's exits — from chain alone.
 * Records the store already holds (by burn tx hash) keep their state, and one written before
 * executor stamps gets its burn's executor; the rest are created at `l2_mined` for the tracker to
 * walk forward like any mined burn. Pure over injected collaborators.
 */

import { formatUnits, type Hash, type Hex } from "viem"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import {
  acrossBridgeRoute,
  acrossOutRoute,
  type ScannedWithdrawEvent,
  type WithdrawEventSource,
} from "@obsidion/sdk"
import { syncCatchUp } from "../../../engine/store/catchUp"
import { newWithdrawalLocalId, type Withdrawals } from "../../../engine/withdrawals/withdrawals"
import type { OnNetwork } from "../../../types/networkStamp"
import type { WithdrawalDeployment, WithdrawalRecord } from "./types"

/** Whether a scanned burn funds a Savings move: a Sky one, since the scan leaves vault moves out. */
export const isMoveBurn = (burn: Pick<ScannedWithdrawEvent, "sky">): boolean =>
  burn.sky !== undefined

export interface WithdrawalRescanDeps {
  source: WithdrawEventSource
  store: Pick<Withdrawals, "ready" | "byHash" | "adopt" | "migrateExecutors">
  tokenSymbol: string
  tokenDecimals: number
  /** The network the events were read on. */
  networkId: string
  /** The events' deployment, stamped on each rebuilt record with its burn's executor. */
  deployment?: Omit<WithdrawalDeployment, "executor">
  /** First block to scan. Default 1, the lowest PXE accepts. */
  fromBlock?: number
  /** The burns to rebuild; every one when absent. */
  keep?: (event: ScannedWithdrawEvent) => boolean
  /** The page's wall time, ms epoch: it stands in for a burn whose block time cannot be read. */
  now: () => number
  /** The name a bridge-out's destination chain shows under; its chain id where the profile has none. */
  chainName?: (chainId: number) => string | undefined
  /** Told what the scan found, for the console of a device whose history is being rebuilt. */
  report?: (summary: WithdrawalRescanSummary) => void
}

export interface WithdrawalRescanSummary {
  tokenSymbol: string
  /** Withdrawals the account's PXE recovers for the token. */
  events: number
  /** Events no stored record covers. */
  unknown: number
  created: WithdrawalRecord[]
  /** Created records that fund a Savings move. */
  savingsMoves: number
}

/** The records created, oldest burn first. */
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
  // Rebuilt rows join an in-progress chain catch-up so they land behind the activity skeleton.
  const end = missing.length && syncCatchUp.status.get() ? syncCatchUp.begin() : undefined
  const created: WithdrawalRecord[] = []
  try {
    for (const event of missing) {
      const blockTime = await deps.source.blockTimestampMs(event.blockNumber)
      const startTime = blockTime ?? deps.now()
      const rebuilt = rebuiltRecord(event, startTime, deps, blockTime === undefined)
      // A record the flow saved meanwhile holds the hash and wins.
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
  const acrossOut = event.executorAcrossOut
  const { executorSwappedPayout } = event
  return {
    localId: newWithdrawalLocalId(deps.now()),
    networkId: deps.networkId,
    l2TxHash: event.txHash as Hash,
    blockNumber: event.blockNumber,
    recipient:
      swap?.recipient ??
      bridge?.recipient ??
      executorBridge?.recipient ??
      acrossOut?.recipient ??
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
    ...(acrossOut ? acrossOutFields(event, acrossOut, deps) : {}),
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
    ...(executorSwappedPayout
      ? {
          swapRelayerTip: event.relayerTip.toString(),
          stablecoinPayout: {
            executor: event.executor,
            output: executorSwappedPayout.output,
            minOut: executorSwappedPayout.minOut.toString(),
            ...(executorSwappedPayout.gas && {
              daiForGas: executorSwappedPayout.gas.dai.toString(),
              minGasOut: executorSwappedPayout.gas.minOut.toString(),
              wethAdapter: executorSwappedPayout.gas.wethAdapter,
            }),
            nonce: executorSwappedPayout.nonce,
          },
          relayerTip: "0",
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

/**
 * A withdrawal to another chain on the executor. WETH deposited as is pays out as an unwrap does,
 * with the release's tip the record's own and Across's cut in the burned token. A route that
 * converts first reads as a bridge-out of its output, with Across's cut in the burned token at the
 * conversion's floor.
 */
function acrossOutFields(
  event: ScannedWithdrawEvent,
  route: NonNullable<ScannedWithdrawEvent["executorAcrossOut"]>,
  deps: WithdrawalRescanDeps,
): Partial<WithdrawalRecord> {
  const routed = event.amount - event.proverTip - event.relayerTip - event.withdrawalFee
  const bridgeOut = {
    provider: "across" as const,
    chainId: route.chainId,
    chainName: deps.chainName?.(route.chainId) ?? String(route.chainId),
    acrossFee: route.acrossFee.toString(),
    nonce: route.nonce,
    relayerTip: event.relayerTip.toString(),
    executor: event.executor,
    refundTo: route.refundTo,
  }
  if (route.conversionMinOut === undefined) {
    const left = routed - route.acrossFee
    return {
      executorUnwrap: { executor: event.executor, nonce: route.nonce },
      bridgeOut: { ...bridgeOut, minReceived: (left > 0n ? left : 0n).toString() },
    }
  }
  const floor = route.conversionMinOut
  return {
    swapOutput: route.token,
    swapOutputDecimals: acrossOutRoute(route.token, route.chainId)?.outputDecimals,
    bridgeOut: {
      ...bridgeOut,
      minReceived: (route.minReceived ?? 0n).toString(),
      acrossFeeSource: (floor > 0n ? (route.acrossFee * routed) / floor : 0n).toString(),
    },
    relayerTip: "0",
  }
}

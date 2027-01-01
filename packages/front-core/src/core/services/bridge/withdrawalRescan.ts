/**
 * Rebuild the withdrawal records a store lost from the account's own recovery events. Every burn
 * the account made delivered its finalization data to it, which names the executor and the L1
 * address the burn pays, the amount and the fee. An executor route's memo also carries the
 * nonce its recovery derives from, so a fresh device gets its history back — and with it a stuck
 * withdrawal's exits — from chain alone. A link's escrow is such an account: whoever holds the link
 * rebuilds its cash-out the same way.
 * Records the store already holds (by burn tx hash) keep their state, and one written before
 * executor stamps gets its burn's executor; the rest are created at `l2_mined` for the tracker to
 * walk forward like any mined burn. Pure over injected collaborators.
 */

import { formatUnits, type Hash, type Hex } from "viem"
import {
  acrossBridgeRoute,
  type ScannedWithdrawEvent,
  type WithdrawEventSource,
} from "@obsidion/sdk"
import { syncCatchUp } from "../../../engine/store/catchUp"
import { newWithdrawalLocalId, type Withdrawals } from "../../../engine/withdrawals/withdrawals"
import type { OnNetwork } from "../../../types/networkStamp"
import type { WithdrawalDeployment, WithdrawalRecord } from "./types"

export interface WithdrawalRescanDeps {
  source: WithdrawEventSource
  /** The account whose events `source` reads. */
  owner: string
  store: Pick<Withdrawals, "ready" | "byHash" | "adopt" | "migrateExecutors">
  tokenSymbol: string
  tokenDecimals: number
  /** The network the events were read on. */
  networkId: string
  /** The events' deployment, stamped on each rebuilt record with its burn's executor. */
  deployment?: Omit<WithdrawalDeployment, "executor">
  /** First block to scan. Default 1, the lowest PXE accepts. */
  fromBlock?: number
  /**
   * The link whose escrow made the burns, with its note's amount. Its cash-out burns the whole note
   * and keeps its release's request. A signup the link paid burns part of the note, and is no cash-out.
   */
  paylink?: { id: string; noteAmount: bigint }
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
  const cashOut = (event: ScannedWithdrawEvent) =>
    !deps.paylink || event.amount === deps.paylink.noteAmount
  const missing = events
    .filter((event, i) => !held[i] && cashOut(event))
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
  })
  return created
}

function rebuiltRecord(
  event: ScannedWithdrawEvent,
  startTime: number,
  deps: WithdrawalRescanDeps,
  startTimeEstimated: boolean,
): OnNetwork<WithdrawalRecord> {
  const { executorBridge, executorSwap, executorUnwrap, executorSwappedPayout } = event
  const { retiredPayout } = event
  // Only a burn that offered its relayer a tip names one. A route's release paid it.
  const tip = event.relayerTip > 0n ? event.relayerTip.toString() : undefined
  const routed = executorBridge ?? executorSwap ?? executorSwappedPayout
  return {
    localId: newWithdrawalLocalId(deps.now()),
    networkId: deps.networkId,
    l2TxHash: event.txHash as Hash,
    blockNumber: event.blockNumber,
    recipient:
      executorBridge?.recipient ??
      executorSwap?.recipient ??
      executorUnwrap?.recipient ??
      event.l1Recipient,
    ...(event.toEscrow ? { toEscrow: true } : {}),
    recipientProvenance: "saved-recipient",
    amount: formatUnits(event.amount, deps.tokenDecimals),
    rawAmount: event.amount.toString(),
    ...(tip && !routed ? { relayerTip: tip } : {}),
    withdrawalFee: event.withdrawalFee.toString(),
    ...(event.proverTip > 0n ? { proverTip: event.proverTip.toString() } : {}),
    tokenSymbol: deps.tokenSymbol,
    tokenDecimals: deps.tokenDecimals,
    phase: "l2_mined",
    startTime,
    ...(deps.deployment
      ? { deployment: { ...deps.deployment, executor: event.executor as Hex } }
      : {}),
    rebuilt: true,
    owner: deps.owner,
    ...(startTimeEstimated ? { startTimeEstimated: true } : {}),
    ...(deps.paylink
      ? {
          source: "paylink",
          paylinkId: deps.paylink.id,
          finalizationRequest: event.finalizationRequest,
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
            ...(tip ? { relayerTip: tip } : {}),
            executor: event.executor,
            refundTo: executorBridge.refundTo,
            ...(executorBridge.refundEscrow && { refundEscrow: executorBridge.refundEscrow }),
          },
        }
      : {}),
    ...(executorSwap
      ? {
          swapOutput: "ETH",
          swapOutputDecimals: 18,
          ...(tip ? { swapRelayerTip: tip } : {}),
          executorSwap: {
            executor: event.executor,
            nonce: executorSwap.nonce,
            minOut: executorSwap.minOut.toString(),
            wethAdapter: executorSwap.wethAdapter,
          },
        }
      : {}),
    ...(executorUnwrap
      ? { executorUnwrap: { executor: event.executor, nonce: executorUnwrap.nonce } }
      : {}),
    ...(retiredPayout
      ? {
          stablecoinPayout: {
            output: retiredPayout.output,
            minOut: retiredPayout.minOut.toString(),
            ...(retiredPayout.daiForGas > 0n
              ? { daiForGas: retiredPayout.daiForGas.toString() }
              : {}),
          },
        }
      : {}),
    ...(executorSwappedPayout
      ? {
          ...(tip ? { swapRelayerTip: tip } : {}),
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
        }
      : {}),
  }
}

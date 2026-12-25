/**
 * Rebuild the withdrawal records a store lost from the account's own recovery events. Every burn
 * the account made delivered its finalization data to it, which names the executor and the L1
 * address the burn pays, the amount and the relayer tip, and a swap's, a Sky move's or a
 * bridge-out's memo also carries the escrow args, so a fresh device gets its history back — and with it a stuck escrow's
 * exits — from chain alone.
 * Records the store already holds (by burn tx hash) keep their state. One written before executor
 * stamps gets its burn's executor, and one that never learned its messages takes them. The rest are
 * created at `l2_mined` for the tracker to walk forward like any mined burn. Either takes a burn's
 * messages only all at once, so no withdrawal comes back as part of itself. Pure over injected
 * collaborators.
 */

import { formatUnits, isAddressEqual, type Address, type Hash, type Hex } from "viem"
import type { Holding } from "@obsidion/core/oxide"
import { SkyRoute } from "@obsidion/app-client/sky/sky_savings.js"
import {
  acrossBridgeRoute,
  isWholeBurn,
  requestedPayout,
  type BurnEventSource,
  type ScannedWithdrawal,
  type ScannedWithdrawEvent,
} from "@obsidion/sdk"
import { bestEffort, bestEffortSync } from "../../../engine/errors"
import { syncCatchUp } from "../../../engine/store/catchUp"
import { newWithdrawalLocalId, type Withdrawals } from "../../../engine/withdrawals/withdrawals"
import { withdrawalMessages } from "../../../engine/withdrawals/withdrawalMessage"
import {
  burnSeen,
  sameHash,
  type MessageIdentity,
} from "../../../engine/withdrawals/withdrawalMessageEvents"
import { boundWithdrawalRecord } from "../../../engine/withdrawals/withdrawalRecord"
import type { OnNetwork } from "../../../types/networkStamp"
import { logger } from "../../../utils/logger"
import type { WithdrawalDeployment, WithdrawalRecord } from "./types"
import { withdrawalAmounts } from "./withdrawalAmounts"
import { isEscrowBurn, isTerminalPhase } from "./withdrawalPhases"
import { withdrawalRecipients } from "./withdrawalRecipients"

/**
 * Whether a burn funds a Savings move: a Sky burn's memo names it, and a vault burn pays the move
 * executor of one of the deployment's `holdings`.
 */
export const isMoveBurn = (
  burn: Pick<ScannedWithdrawEvent, "sky" | "executor">,
  holdings: readonly Holding[],
): boolean =>
  burn.sky !== undefined ||
  holdings.some(
    (holding) =>
      holding.rail === "executor" &&
      holding.executor.address.toLowerCase() === burn.executor.toLowerCase(),
  )

export interface WithdrawalRescanDeps {
  source: Pick<BurnEventSource, "headBlock" | "scanWithdrawals" | "blockTimestampMs">
  /**
   * The ID of every withdrawal the burn attests, from its tx alone. It rejects while the node has
   * not indexed the burn.
   */
  attestedIds: (l2TxHash: string) => Promise<readonly Hex[]>
  store: Pick<Withdrawals, "ready" | "all" | "byHash" | "adopt" | "apply" | "migrateExecutors">
  /** The L1 token the burns take, which a direct withdrawal pays out. */
  asset: Address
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
  /** Burns the account's PXE recovers for the token. */
  burns: number
  /** Whole burns no stored record covers. */
  unknown: number
  created: WithdrawalRecord[]
  /** Created records that fund a Savings move. */
  savingsMoves: number
}

export interface WithdrawalRescanResult {
  /** The records created, oldest burn first. */
  created: WithdrawalRecord[]
  /** The stored records that took their burn's messages. */
  reconciled: WithdrawalRecord[]
  /** The burns a later pass must read, by L2 tx hash. */
  unread: string[]
  /** What the node threw for one of `unread`. */
  nodeError?: unknown
}

/** Withdrawals of one burn. */
type Burn = readonly [ScannedWithdrawal, ...ScannedWithdrawal[]]

export async function rebuildWithdrawals(
  deps: WithdrawalRescanDeps,
): Promise<WithdrawalRescanResult> {
  const { source, store } = deps
  await store.ready
  const head = await source.headBlock()
  const scan = await source.scanWithdrawals(deps.fromBlock ?? 1, head + 1)
  const burns = burnsOf(scan.withdrawals)
  await store.migrateExecutors((record) => {
    const [event] = (record.l2TxHash && burns.get(record.l2TxHash.toLowerCase())) || []
    return event && { executor: event.executor, withdrawalFee: event.withdrawalFee }
  })

  const short: string[] = []
  const missing: Burn[] = []
  const reconciled: WithdrawalRecord[] = []
  for (const [l2TxHash, burn] of burns) {
    const record = await store.byHash(l2TxHash)
    if (record ? !lacksMessages(record) : !burn.every((event) => deps.keep?.(event) ?? true))
      continue
    const whole = wholeBurn(burn, scan.attested.get(burn[0].txHash))
    if (!whole) short.push(l2TxHash)
    else if (!isOneWithdrawal(whole, deps.asset) || (record && !isBurnOf(record, whole)))
      // Another read says the same, so no later pass is owed one.
      logger.warn(`[withdrawalRescan] burn ${l2TxHash} is no withdrawal the wallet made`)
    else if (!record) missing.push(whole)
    else {
      const identities = whole.map(identityOf)
      const event = { type: "reconciled", identities, ...burnSeen(record) } as const
      const taken = await store.apply(record.localId, event)
      if (taken) reconciled.push(taken)
    }
  }
  missing.sort(([a], [b]) => a.blockNumber - b.blockNumber)

  const unread: string[] = []
  for (const l2TxHash of new Set([...scan.unread, ...short])) {
    const record = await store.byHash(l2TxHash)
    if (!record || lacksMessages(record)) unread.push(l2TxHash)
  }
  const reported = new Set([...burns.keys(), ...scan.unread, ...scan.unreadable])
  unread.push(...(await unreported(deps, reported)))

  // Rebuilt rows join an in-progress chain catch-up so they land behind the activity skeleton.
  const end = missing.length && syncCatchUp.status.get() ? syncCatchUp.begin() : undefined
  const created: WithdrawalRecord[] = []
  try {
    for (const burn of missing) {
      const blockTime = await source.blockTimestampMs(burn[0].blockNumber)
      const startTime = blockTime ?? deps.now()
      const rebuilt = rebuiltRecord(burn, startTime, deps, blockTime === undefined)
      // A record the flow saved meanwhile holds the hash and wins.
      const { record, adopted } = await store.adopt(rebuilt)
      if (adopted) created.push(record)
    }
  } finally {
    end?.()
  }
  deps.report?.({
    tokenSymbol: deps.tokenSymbol,
    burns: burns.size,
    unknown: missing.length,
    created,
    savingsMoves: created.filter((record) => record.skyMove).length,
  })
  return { created, reconciled, unread, nodeError: scan.nodeError }
}

/** The scan's withdrawals by their burn's hash. One scan reads one deployment's. */
function burnsOf(withdrawals: readonly ScannedWithdrawal[]): Map<string, Burn> {
  const burns = new Map<string, Burn>()
  for (const event of withdrawals) {
    const l2TxHash = event.txHash.toLowerCase()
    const others = burns.get(l2TxHash)
    burns.set(l2TxHash, others ? [...others, event] : [event])
  }
  return burns
}

/** `burn` in the order its tx attests it, where it has every withdrawal of `attested`. */
function wholeBurn(burn: Burn, attested: readonly Hex[] = []): Burn | undefined {
  if (!isWholeBurn(burn, attested)) return undefined
  const [first, ...others] = attested.map(
    (id) => burn.find((event) => event.withdrawalId === id) as ScannedWithdrawal,
  )
  return [first, ...others]
}

/**
 * Whether the user made the burn as one withdrawal. One of several pays the burned token straight
 * to one recipient, each message through the same executor for the same tip: a record says these
 * once.
 */
function isOneWithdrawal(burn: Burn, asset: Address): boolean {
  const [first] = burn
  const isDirect = ({ finalizationRequest }: ScannedWithdrawal) => {
    const read = () => isAddressEqual(requestedPayout(finalizationRequest, asset).token, asset)
    return bestEffortSync("unknown", read, false)
  }
  return (
    burn.length === 1 ||
    burn.every(
      (event) =>
        // An escrow, and a payout with a gas share, is paid the burned token too.
        !(event.swap || event.sky || event.bridge || event.stablecoin) &&
        isAddressEqual(event.executor, first.executor) &&
        isAddressEqual(event.l1Recipient, first.l1Recipient) &&
        event.relayerTip === first.relayerTip &&
        isDirect(event),
    )
  )
}

/** Whether the tracker still follows the record, and some of its messages have no ID. */
const lacksMessages = (record: WithdrawalRecord): boolean =>
  !isTerminalPhase(record.phase) && withdrawalMessages(record).some((m) => !m.withdrawalId)

/** Whether the record says what `burn` does: how much it takes, whom it pays and through what. */
const isBurnOf = (record: WithdrawalRecord, burn: Burn): boolean =>
  withdrawalAmounts(record).grossAtomic === sumOf(burn, "amount") &&
  sameHash(withdrawalRecipients(record).release, burn[0].l1Recipient) &&
  sameHash(record.deployment?.executor, burn[0].executor)

/**
 * The stored burns of this deployment that lack messages and that the scan did not report, but
 * whose own tx, read by its hash, still has messages for a later pass. The tracker names the
 * message of a burn of one itself. A link's burn has its events on the link's account.
 */
async function unreported(
  { store, deployment, attestedIds }: WithdrawalRescanDeps,
  reported: ReadonlySet<string>,
): Promise<string[]> {
  const unread: string[] = []
  for (const record of await store.all()) {
    const l2TxHash = record.l2TxHash?.toLowerCase()
    const ours = sameHash(record.deployment?.l2Token, deployment?.l2Token)
    if (!l2TxHash || !ours || reported.has(l2TxHash)) continue
    if (!lacksMessages(record) || isEscrowBurn(record)) continue
    const ids = await bestEffort("unknown", attestedIds(l2TxHash))
    const several = withdrawalMessages(record).length > 1 || (ids?.length ?? 0) > 1
    if (several && ids?.length !== 0) unread.push(l2TxHash)
  }
  return unread
}

const sumOf = (burn: Burn, field: "amount" | "relayerTip" | "withdrawalFee" | "proverTip") =>
  burn.reduce((sum, event) => sum + event[field], 0n)

const identityOf = (event: ScannedWithdrawal): MessageIdentity => ({
  withdrawalId: event.withdrawalId,
  amount: event.amount.toString(),
  finalizationRequest: event.finalizationRequest,
  messageHash: event.messageHash,
})

function rebuiltRecord(
  burn: Burn,
  startTime: number,
  deps: WithdrawalRescanDeps,
  startTimeEstimated: boolean,
): OnNetwork<WithdrawalRecord> {
  const [event] = burn
  const { swap, sky, bridge, stablecoin } = event
  const amount = sumOf(burn, "amount")
  const withdrawalFee = sumOf(burn, "withdrawalFee")
  const proverTip = sumOf(burn, "proverTip")
  const fields: Parameters<typeof boundWithdrawalRecord>[0] = {
    localId: newWithdrawalLocalId(deps.now()),
    networkId: deps.networkId,
    l2TxHash: event.txHash as Hash,
    blockNumber: event.blockNumber,
    recipient: swap?.recipient ?? bridge?.recipient ?? event.l1Recipient,
    recipientProvenance: "saved-recipient",
    amount: formatUnits(amount, deps.tokenDecimals),
    rawAmount: amount.toString(),
    relayerTip: sumOf(burn, "relayerTip").toString(),
    ...(withdrawalFee > 0n ? { withdrawalFee: withdrawalFee.toString() } : {}),
    ...(proverTip > 0n ? { proverTip: proverTip.toString() } : {}),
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
  return boundWithdrawalRecord(fields, burn.map(identityOf))
}

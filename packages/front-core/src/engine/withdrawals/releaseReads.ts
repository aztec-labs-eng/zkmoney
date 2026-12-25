/**
 * What L1 says of the releases of a burn: the tx that ran each, what it paid, and which ran last.
 * The tracker settles a record on it, and a feature's Task reads it again for a record that settled
 * without an answer.
 */
import {
  directPayout,
  gasShareIn,
  loggedBefore,
  readReleaseOutcome,
  releaseLoggedIn,
  requestedPayout,
  type L1LogPosition,
  type PayoutTerms,
  type WithdrawalFinalizationReader,
  type WithdrawalRelease,
} from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import { isTerminalPhase } from "../../core/services/bridge/withdrawalPhases"
import { withdrawalRecipients } from "../../core/services/bridge/withdrawalRecipients"
import { bestEffort, bestEffortSync, WalletError } from "../errors"
import {
  withdrawalMessages,
  type MessageOutcome,
  type WithdrawalMessage,
} from "./withdrawalMessage"
import type { SpentMessage } from "./withdrawalMessageEvents"
import type { TrackerRails } from "./withdrawalTracker"

/** The portal `record` burned on, with its reader and L2 token; the live one when unstamped. */
export function bindingsFor(
  { finalizationReader, deployment, readerForDeployment }: TrackerRails,
  { deployment: stamped }: WithdrawalRecord,
) {
  if (
    !stamped ||
    !readerForDeployment ||
    stamped.portal.toLowerCase() === deployment.portal.toLowerCase()
  )
    return { reader: finalizationReader, portal: deployment.portal, l2Token: deployment.l2Token }
  return {
    reader: readerForDeployment(stamped),
    portal: stamped.portal,
    l2Token: stamped.l2Token,
  }
}

/** A release log's place as the record keeps it. */
export const keptRelease = (at: L1LogPosition) => ({
  blockNumber: at.blockNumber.toString(),
  logIndex: at.logIndex,
})

/**
 * What `message`'s payout is, and the executor that runs it: as its request says, else as its record
 * does, which says all of it for a burn of one. Undefined where neither does. An executor whose
 * payload {@link requestedPayout} does not read gets its terms here.
 */
function payoutTerms(
  record: WithdrawalRecord,
  { finalizationRequest }: WithdrawalMessage,
  asset: Address,
  dai: Address | undefined,
): PayoutTerms | undefined {
  const { skyMove, vaultMove, stablecoinPayout } = record
  const recipient = record.recipient as Address
  const relayerTip = BigInt(record.relayerTip ?? 0)
  if (vaultMove) return { executor: "multiStep", recipient, token: asset, relayerTip }
  const known = record.relayerTip !== undefined && withdrawalMessages(record).length === 1
  // A Sky move out burns the savings token, and its executor pays DAI.
  if (skyMove?.direction === "out")
    return known && dai ? { executor: "plain", recipient, token: dai, relayerTip } : undefined
  if (finalizationRequest) return requestedPayout(finalizationRequest, asset)
  return known
    ? directPayout({ recipient, relayerTip, output: stablecoinPayout?.output }, asset)
    : undefined
}

type Receipt = Awaited<ReturnType<NonNullable<WithdrawalFinalizationReader["receiptOf"]>>>

/** A release and, where one says what it paid, the receipt that holds it. */
interface FoundRelease {
  readonly release: WithdrawalRelease
  readonly receipt?: Receipt
}

export interface ReleasesRead {
  /** Each message read, and what was found of its release. */
  readonly spent: readonly SpentMessage[]
  /** The last of the releases to run. Undefined unless L1 showed every one. */
  readonly last?: WithdrawalRelease
  /** The ETH the release of a stablecoin payout bought for its gas share, wei. */
  readonly gasDelivered?: bigint
}

/**
 * Reads the releases of `messages`, which L1 shows spent. An outcome says where the funds went only
 * as the release's own receipt does. It carries the release's place once that receipt was read, so
 * an `unknown` one with a place has no more to say, and one without can be read again. An escrow's
 * release only funds its leg, so its place is all that is read of it.
 *
 * A tx an earlier read named is looked at first, then one search finds the releases no such tx still
 * holds. It starts at the time of a burn that has yet to settle, unless a rebuild stamped its own
 * clock there: a release before that would be missed. For one that settled the reader's own look-back
 * stands, however old the burn.
 *
 * What a release paid tells a recovered payout from a paid one, so a burn through an executor settles
 * on nothing less: a failed read rejects, and so does a receipt that does not hold the release the
 * search found. Any other read keeps what it learned and leaves the rest `unknown`.
 */
export async function readReleases(
  rails: TrackerRails,
  record: WithdrawalRecord,
  messages: readonly WithdrawalMessage[] = withdrawalMessages(record),
): Promise<ReleasesRead> {
  const { reader, portal } = bindingsFor(rails, record)
  const executor = record.deployment?.executor
  const settled = isTerminalPhase(record.phase)
  const strict = !!executor && !settled
  const { viaEscrow } = withdrawalRecipients(record)
  const read = <T>(work: () => Promise<T>): Promise<T | undefined> =>
    strict ? work() : bestEffort("unknown", work())

  const receipts = new Map<string, Promise<Receipt>>()
  const receiptOf = (txHash: Hex): Promise<Receipt> => {
    const key = txHash.toLowerCase()
    const receipt = receipts.get(key) ?? read(async () => reader.receiptOf?.(txHash))
    receipts.set(key, receipt)
    return receipt
  }
  /** The release of `withdrawalId` as the receipt of `txHash` has it. */
  const releaseIn = async (txHash: Hex, withdrawalId: Hex): Promise<FoundRelease | undefined> => {
    const receipt = await receiptOf(txHash)
    const at = receipt && releaseLoggedIn(receipt, portal, withdrawalId)
    return at && { release: { txHash, ...at }, receipt }
  }
  const search = async (withdrawalIds: readonly Hex[]) => {
    const fromBlock =
      settled || record.startTimeEstimated || !rails.l1BlockAt
        ? undefined
        : await bestEffort("unknown", rails.l1BlockAt(record.startTime))
    return fromBlock === undefined
      ? reader.releasesOf(withdrawalIds)
      : reader.releasesOf(withdrawalIds, { fromBlock })
  }

  const named = await Promise.all(
    messages.map(async ({ withdrawalId, outcome }) =>
      outcome?.l1TxHash ? releaseIn(outcome.l1TxHash, withdrawalId!) : undefined,
    ),
  )
  const left = messages.flatMap((m, i) => (named[i] ? [] : m.withdrawalId!))
  const searched = left.length ? await read(() => search(left)) : undefined
  const found = await Promise.all(
    messages.map(async (m, i): Promise<FoundRelease | undefined> => {
      const release = searched?.[left.indexOf(m.withdrawalId!)]
      if (named[i] || !release) return named[i]
      if (viaEscrow || !reader.receiptOf) return { release }
      const held = await releaseIn(release.txHash, m.withdrawalId!)
      if (held) return held
      if (strict) throw new WalletError("withdraw.releaseUnread", release.txHash)
      // An unread receipt says nothing against the release; one that lacks it does.
      return (await receiptOf(release.txHash)) ? undefined : { release }
    }),
  )
  const asset =
    !viaEscrow && found.some((f) => f?.receipt)
      ? await read(async () => reader.asset?.())
      : undefined

  const outcomeOf = async (
    message: WithdrawalMessage,
    held: FoundRelease | undefined,
  ): Promise<MessageOutcome> => {
    if (!held) return { kind: "unknown" }
    const { release, receipt } = held
    const { txHash: l1TxHash } = release
    const placed = { l1TxHash, releasedIn: keptRelease(release) }
    if (viaEscrow) return { kind: "unknown", ...placed }
    if (!receipt || !asset) return { kind: "unknown", l1TxHash }
    const terms = bestEffortSync(
      "unknown",
      () => payoutTerms(record, message, asset, rails.dai),
      undefined,
    )
    if (!terms) return { kind: "unknown", ...placed }
    const key = { withdrawalId: message.withdrawalId!, portal, asset }
    let outcome = readReleaseOutcome(receipt, key, terms)
    // A plain executor's subsidy pays whoever gets the tip, which can be the recipient too.
    if (outcome.kind === "unknown" && terms.executor === "plain" && executor) {
      const subsidy = await bestEffort("unknown", (async () => rails.executorSubsidy?.(executor))())
      if (!subsidy) return { kind: "unknown", l1TxHash }
      outcome = readReleaseOutcome(receipt, key, { ...terms, subsidy })
    }
    // A vault move's release pays nobody but its recovery account: the funds stay in its route.
    const elsewhere = outcome.kind === "paid" && record.vaultMove
    if (outcome.kind === "unknown" || elsewhere) return { kind: "unknown", ...placed }
    return {
      kind: outcome.kind,
      beneficiary: outcome.kind === "recovered" ? outcome.beneficiary : terms.recipient,
      payout: outcome.amount.toString(),
      ...placed,
    }
  }
  const spent = await Promise.all(
    messages.map(async (message, i) => ({
      withdrawalId: message.withdrawalId!,
      outcome: await outcomeOf(message, found[i]),
    })),
  )

  // The share is one release's: a record of several does not say whose.
  const [receipt] = withdrawalMessages(record).length === 1 ? found.map((f) => f?.receipt) : []
  const bought =
    executor && record.stablecoinPayout?.daiForGas && spent[0].outcome.kind !== "recovered"
  const releases = found.flatMap((f) => f?.release ?? [])
  return {
    spent,
    ...(releases.length === found.length
      ? { last: releases.reduce((a, b) => (loggedBefore(a, b) ? b : a)) }
      : {}),
    ...(receipt && bought ? { gasDelivered: gasShareIn(receipt, executor) } : {}),
  }
}

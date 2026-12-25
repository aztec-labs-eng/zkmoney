/**
 * What L1 says of the releases of a burn: the tx that ran each, what it paid, and which ran last.
 * The tracker settles a record on it, and `withdrawalOutcomes` reads it again for a record that
 * settled without an answer.
 */
import {
  directPayout,
  gasShareIn,
  loggedBefore,
  readReleaseOutcome,
  requestedPayout,
  type L1LogPosition,
  type PayoutTerms,
  type WithdrawalFinalizationReader,
  type WithdrawalRelease,
} from "@obsidion/sdk"
import type { Address } from "viem"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import { withdrawalRecipients } from "../../core/services/bridge/withdrawalRecipients"
import { bestEffort, bestEffortSync } from "../errors"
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

/**
 * Where L1 logged the release of each of `messages`: in the tx an earlier read named, while L1 still
 * holds it there, else by one search for all the others. The search starts at the burn's time,
 * unless a rebuild stamped its own clock there: a release before that would be missed, so the
 * reader's own look-back stands.
 */
async function findReleases(
  { l1BlockAt }: TrackerRails,
  reader: WithdrawalFinalizationReader,
  record: WithdrawalRecord,
  messages: readonly WithdrawalMessage[],
): Promise<readonly (WithdrawalRelease | undefined)[]> {
  const named = await Promise.all(
    messages.map(async ({ withdrawalId, outcome }) => {
      const txHash = outcome?.l1TxHash
      const at = txHash && (await reader.releaseIn?.(txHash, withdrawalId!))
      return at && { txHash, ...at }
    }),
  )
  const left = messages.flatMap((m, i) => (named[i] ? [] : m.withdrawalId!))
  if (!left.length) return named
  const fromBlock =
    record.startTimeEstimated || !l1BlockAt
      ? undefined
      : await bestEffort("unknown", l1BlockAt(record.startTime))
  const found =
    fromBlock === undefined
      ? await reader.releasesOf(left)
      : await reader.releasesOf(left, { fromBlock })
  return messages.map((m, i) => named[i] ?? found[left.indexOf(m.withdrawalId!)])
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
 * Through an executor a failed read rejects, to be tried again: what a release paid tells a
 * recovered payout from a paid one. Without one it leaves the outcome `unknown`.
 */
export async function readReleases(
  rails: TrackerRails,
  record: WithdrawalRecord,
  messages: readonly WithdrawalMessage[] = withdrawalMessages(record),
): Promise<ReleasesRead> {
  const { reader, portal } = bindingsFor(rails, record)
  const executor = record.deployment?.executor
  const read = <T>(work: () => Promise<T>): Promise<T | undefined> =>
    executor ? work() : bestEffort("unknown", work())

  const releases =
    (await read(() => findReleases(rails, reader, record, messages))) ??
    messages.map(() => undefined)
  const { viaEscrow } = withdrawalRecipients(record)
  const txs = viaEscrow ? [] : [...new Set(releases.flatMap((release) => release?.txHash ?? []))]
  const [asset, ...receipts] = await Promise.all([
    txs.length ? read(async () => reader.asset?.()) : undefined,
    ...txs.map((tx) => read(async () => reader.receiptOf?.(tx))),
  ])
  const receiptOf = (release: WithdrawalRelease | undefined) =>
    release && receipts[txs.indexOf(release.txHash)]

  const outcomeOf = async (
    message: WithdrawalMessage,
    release: WithdrawalRelease | undefined,
  ): Promise<MessageOutcome> => {
    if (!release) return { kind: "unknown" }
    const { txHash: l1TxHash } = release
    const placed = { l1TxHash, releasedIn: keptRelease(release) }
    if (viaEscrow) return { kind: "unknown", ...placed }
    const receipt = receiptOf(release)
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
      outcome: await outcomeOf(message, releases[i]),
    })),
  )

  const receipt = spent.length === 1 ? receiptOf(releases[0]) : undefined
  const bought =
    executor && record.stablecoinPayout?.daiForGas && spent[0].outcome.kind !== "recovered"
  const found = releases.flatMap((release) => release ?? [])
  return {
    spent,
    ...(found.length === releases.length
      ? { last: found.reduce((a, b) => (loggedBefore(a, b) ? b : a)) }
      : {}),
    ...(receipt && bought ? { gasDelivered: gasShareIn(receipt, executor) } : {}),
  }
}

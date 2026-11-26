/**
 * The exit from a deployment whose portal is frozen: refund every source fund to the user's own L1
 * account, one capped batch per transaction, each sent from that account. Nothing is broadcast on L2
 * and no relayer takes part, so the refund carries no tip.
 */
import {
  nextFrozenSelfRefund,
  type FrozenMigrationRuntime,
  type RefundedDeposit,
} from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import type { L1ExitChannel, RefundedMoves } from "@obsidion/front-core/headless"

export type FrozenExitRuntime = Pick<FrozenMigrationRuntime, "candidates" | "build">

export type FrozenExitRead = Awaited<ReturnType<FrozenExitRuntime["candidates"]>>

/** Why a run is refused while another is in flight. */
export const FROZEN_EXIT_RUNNING = "A withdrawal is already running. Wait for it to finish."

/** Why a run stops at a batch whose refund it already sent, until the portal stops listing it. */
export const FROZEN_REFUND_FAILED = "The refund didn't go through, so nothing moved. Try again."

export const FROZEN_EXIT_UNCONFIRMED =
  "A refund already sent is still unconfirmed. Wait a minute and try again."

/** What the frozen portal refunds now, the part of it in payment links, and what waits. */
export function frozenExitSummary({ candidates, waiting, maxBatchAmount }: FrozenExitRead) {
  let refundable = 0n
  let links = 0n
  // A note above the portal's cap fits no refund.
  let overCap = 0n
  for (const c of candidates) {
    if (BigInt(c.amount) > maxBatchAmount) overCap += BigInt(c.amount)
    else {
      refundable += BigInt(c.amount)
      if (c.kind === "escrow-note") links += BigInt(c.amount)
    }
  }
  return { refundable, links, waiting: (waiting ?? 0n) + overCap }
}

export interface FrozenExitProgress {
  /** Refunded so far in this run. */
  refunded: bigint
  hashes: Hex[]
}

export type FrozenExitSent = { refunded: bigint; hashes: Hex[] }
export type FrozenExitDone = FrozenExitSent & { left: bigint; to: Address }

export interface FrozenSourceFunds {
  /** Refundable now, in the portal's token units. */
  refundable: bigint
  /** The part of `refundable` held in payment links. */
  links: bigint
  /** Not refundable yet. */
  waiting: bigint
}

export interface FrozenFunds {
  main: FrozenSourceFunds
  /** Absent where Savings is not frozen. */
  savings?: FrozenSourceFunds
  /** The Savings scan failed; Main's still stands. */
  savingsFailed?: boolean
  /** What this browser's open payment links hold, which Main's `links` should match. */
  openLinks: bigint
}

// Outlives the screen: a second run would resend the first one's unconfirmed batch.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let running = false
// A sent refund whose receipt never came. The next run waits for it, so it never sends it twice.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let pending: { hash: Hex; deposits: RefundedDeposit[]; to: Address } | undefined

/**
 * Refunds batches to `recipient`, by default the submitter, until none is left. A batch that
 * reverts or comes back after its own refund stops the run. Resolves to what moved and what is left.
 */
export async function runFrozenExit(
  moves: RefundedMoves,
  runtime: FrozenExitRuntime,
  channel: L1ExitChannel,
  onBatch?: (progress: FrozenExitProgress) => void,
  recipient: Address = channel.target,
) {
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (running) throw new Error(FROZEN_EXIT_RUNNING)
  running = true
  try {
    if (pending) {
      const { hash, deposits, to } = pending
      const ran = await channel.waitForReceipt(hash)
      pending = undefined
      if (ran) await moves.note(deposits, to, hash)
    }
    return await refundAll(moves, runtime, channel, recipient, onBatch)
  } finally {
    running = false
  }
}

async function refundAll(
  moves: RefundedMoves,
  runtime: FrozenExitRuntime,
  channel: L1ExitChannel,
  recipient: Address,
  onBatch?: (progress: FrozenExitProgress) => void,
) {
  const progress: FrozenExitProgress = { refunded: 0n, hashes: [] }
  const sent = new Set<string>()
  for (let fresh = true; ; fresh = false) {
    const next = await nextFrozenSelfRefund(runtime, recipient, { fresh })
    if (!next.refund) return { ...progress, stranded: next.remaining, waiting: next.waiting }
    const { ids, amount, to, data } = next.refund
    if (ids.some((id) => sent.has(id)))
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      throw new Error(FROZEN_EXIT_UNCONFIRMED)
    const hash = await channel.sendTransaction(to, data)
    pending = { hash, deposits: next.refund.deposits, to: recipient }
    const ok = await channel.waitForReceipt(hash)
    pending = undefined
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    if (!ok) throw new Error(FROZEN_REFUND_FAILED) // debt-check-ignore: copy sweep AZT-354 reworded an existing message
    ids.forEach((id) => sent.add(id))
    progress.refunded += amount
    progress.hashes.push(hash)
    await moves.note(next.refund.deposits, recipient, hash)
    onBatch?.({ ...progress, hashes: [...progress.hashes] })
  }
}

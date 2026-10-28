/**
 * Whether a pot call fits one tx: the kernel's limits for each PaylinkSplit frame it runs and for
 * the whole tx, and on the ClaimFPC rail the batch DA cap and call count. The composer runs this before anyone
 * signs, and the executor uses it to size the credits and payout pushes around a close. A burn of a
 * pot that saves carries two broadcasts, and a tx carries at most one burn: the hosted relayer
 * settles one withdrawal per tx.
 */
import { CLAIM_FPC_MAX_BATCH_DA_GAS } from "@obsidion/core/constants"
import { MAX_SPONSORED_CALLS } from "../../../feePaymentMethod/claimFpc/sponsoredCall.js"
import { MAX_SPLIT_MEMBERS } from "../create/processors/SplitPaylinkProcessor.js"
import type { PotProposal } from "./potSigning.js"
import { POT_CREDIT_BATCH } from "./potArrivals.js"

/** Kernel limits per private call frame (v5.2.0). */
export const POT_FRAME_LIMITS = { nullifiers: 16, noteHashes: 16, logs: 16, calls: 8 } as const

/** Kernel limits per tx (v5.2.0). */
export const POT_TX_LIMITS = { nullifiers: 64, noteHashes: 64, logs: 64 } as const

type TxEffects = Record<keyof typeof POT_TX_LIMITS, number>

// Measured from the tx effects of 10-member closes and pushes on the sandbox.
/** One token transfer or burn out of the pot, in its own frames: notes, events and spent inputs. */
const LEG_EFFECTS: TxEffects = { nullifiers: 3, noteHashes: 2, logs: 6 }
/** What a TEE-attested send adds once. */
const TEE_EFFECTS: TxEffects = { nullifiers: 1, noteHashes: 1, logs: 4 }

/** Slots one `settle_slots` frame rewrites. */
export const POT_SLOT_FRAME = 5

// DA per component. The push and handshake figures are measured by the sponsored sandbox case's
// 10-member close (pushes of 1 and 2 slots, with and without a handshake); it fails if a batch costs
// more than this model says.
const DA_FPC_ENTRYPOINT = 1_900
const DA_AUTHORIZE_INTENTS = 608
/** What an attested burn publishes. Not measured; an attested transfer adds none. */
const DA_PUBLISH = 1_200
/** A rewritten note: its hash, log and the old note's nullifier. */
const DA_NOTE = 608
const DA_NULLIFIER = 32
/** One token transfer out of the pot. */
const DA_LEG = 2_370
/** First payment to a recipient: the tag handshake. Every payout push is priced as one. */
const DA_HANDSHAKE = 1_086
/** One burn out of the pot: the withdraw, its change note and logs. */
const DA_BURN = DA_LEG
/** One L1 broadcast riding a burn. Not measured. */
const DA_BROADCAST = 1_000
/** A burn of a pot that saves broadcasts its release on the Sky broadcaster and its escrow run on
 * Main's. */
const BURN_BROADCASTS = 2
/** One credited arrival's contribution note. */
const DA_CONTRIBUTION = 600
/** Headroom against the cap. */
const DA_MARGIN = 1.1

export interface PotFrameEffects {
  fn: string
  nullifiers: number
  noteHashes: number
  logs: number
  calls: number
}

export interface PotBatchEstimate {
  daGas: number
  frames: PotFrameEffects[]
  /** Calls the ClaimFPC dispatches; 0 when self-paid. */
  calls: number
  fits: boolean
  problem?: string
}

export interface PotBatchContext {
  memberCount: number
  /** On the ClaimFPC rail: adds its entrypoint and the authwit nullifier, and for a signed call the
   * account's `authorize_intents`. */
  sponsored: boolean
  /** Slots `close` or `sweep` pays out in the same tx. */
  pushes?: number
  /** Legs to recipients the pot has never paid. */
  newRecipients?: number
  /** A close that also pushes one slot out on its owner's payout ticket. */
  inlinePushOut?: boolean
  /** Arrivals one `credit` call ahead of the signed call counts, and the slots they reach. */
  credits?: { arrivals: number; slots: number }
}

/** Why one frame breaks the kernel limits, or null. */
export function potFrameProblem(frame: PotFrameEffects): string | null {
  for (const key of ["nullifiers", "noteHashes", "logs", "calls"] as const) {
    if (frame[key] > POT_FRAME_LIMITS[key]) {
      return `${frame.fn} needs ${frame[key]} ${key}; a call allows ${POT_FRAME_LIMITS[key]}`
    }
  }
  return null
}

/** The `settle_slots` frames for slots `touched` of which `pushed` pay out. */
function slotFrames(touched: boolean[], pushed: boolean[]): PotFrameEffects[] {
  const frames: PotFrameEffects[] = []
  for (let start = 0; start < MAX_SPLIT_MEMBERS; start += POT_SLOT_FRAME) {
    const range = Array.from({ length: POT_SLOT_FRAME }, (_, j) => start + j)
    const rewrites = range.filter((i) => touched[i]).length
    if (rewrites === 0) continue
    const pushes = range.filter((i) => pushed[i]).length
    frames.push({
      fn: "settle_slots",
      nullifiers: rewrites,
      noteHashes: rewrites,
      logs: rewrites,
      calls: pushes,
    })
  }
  return frames
}

/** Which slots a close, sweep or push touches, and which it pays out, `pushes` at most. */
function slotPlan(
  memberCount: number,
  credited: boolean[],
  rewriteAll: boolean,
  pushes: number,
): { touched: boolean[]; pushed: boolean[] } {
  const pushed = Array.from({ length: MAX_SPLIT_MEMBERS }, () => false)
  let left = pushes
  for (let i = 0; i < memberCount && left > 0; i++) {
    if (credited[i]) {
      pushed[i] = true
      left--
    }
  }
  const touched = Array.from(
    { length: MAX_SPLIT_MEMBERS },
    (_, i) => i < memberCount && (rewriteAll || credited[i] === true || pushed[i] === true),
  )
  return { touched, pushed }
}

/** Why the whole tx breaks the kernel's per-tx limits, or null. */
function potTxProblem(frames: PotFrameEffects[], transfers: number, tee: boolean): string | null {
  for (const key of ["nullifiers", "noteHashes", "logs"] as const) {
    const total =
      frames.reduce((sum, frame) => sum + frame[key], 0) +
      transfers * LEG_EFFECTS[key] +
      (tee ? TEE_EFFECTS[key] : 0) +
      (key === "nullifiers" ? 1 : 0)
    if (total > POT_TX_LIMITS[key]) {
      return `needs ${total} ${key}; a tx allows ${POT_TX_LIMITS[key]}`
    }
  }
  return null
}

/** The `credit` frame over `arrivals` arrivals reaching `slots` slots, and its DA. */
function creditFrame(arrivals: number, slots: number): { frame: PotFrameEffects; da: number } {
  const effects = arrivals + slots
  return {
    frame: { fn: "credit", nullifiers: effects, noteHashes: effects, logs: effects, calls: 0 },
    da: DA_NOTE * slots + (DA_CONTRIBUTION + DA_NULLIFIER) * arrivals,
  }
}

function finish(
  frames: PotFrameEffects[],
  ctx: Pick<PotBatchContext, "sponsored" | "newRecipients">,
  body: {
    da: number
    legs: number
    tee: boolean
    burns?: number
    handshakes?: number
    /** Calls the account authorizes: a signed call. Credits and pushes are signed by no one. */
    authorizes: boolean
    /** Pot calls in the batch. */
    ops?: number
  },
): PotBatchEstimate {
  const burns = body.burns ?? 0
  const handshakes = (ctx.newRecipients ?? 0) + (body.handshakes ?? 0)
  let daGas =
    body.da +
    body.legs * DA_LEG +
    handshakes * DA_HANDSHAKE +
    burns * (DA_BURN + BURN_BROADCASTS * DA_BROADCAST)
  let calls = 0
  if (ctx.sponsored) {
    daGas +=
      DA_FPC_ENTRYPOINT +
      (body.authorizes ? DA_AUTHORIZE_INTENTS : 0) +
      DA_NULLIFIER +
      (burns > 0 ? DA_PUBLISH : 0)
    calls =
      (body.authorizes ? 1 : 0) + (body.ops ?? 1) + burns * BURN_BROADCASTS + (body.tee ? 1 : 0)
  }
  daGas = Math.ceil(daGas)
  for (const frame of frames) {
    const problem = potFrameProblem(frame)
    if (problem) return { daGas, frames, calls, fits: false, problem }
  }
  const txProblem = potTxProblem(frames, body.legs + burns, body.tee)
  if (txProblem) return { daGas, frames, calls, fits: false, problem: txProblem }
  if (ctx.sponsored && calls > MAX_SPONSORED_CALLS) {
    const problem = `needs ${calls} sponsored calls; the FPC runs at most ${MAX_SPONSORED_CALLS}`
    return { daGas, frames, calls, fits: false, problem }
  }
  if (ctx.sponsored && daGas * DA_MARGIN > CLAIM_FPC_MAX_BATCH_DA_GAS) {
    const problem = `needs about ${daGas} DA gas; a sponsored batch allows ${CLAIM_FPC_MAX_BATCH_DA_GAS}`
    return { daGas, frames, calls, fits: false, problem }
  }
  return { daGas, frames, calls, fits: true }
}

/**
 * The effects of running `proposal`. CLOSE/REFUND rewrite every roster slot; a REFUND's credits
 * are unknown here, so `ctx.pushes` counts its inline pushes against every slot.
 */
export function estimatePotBatch(proposal: PotProposal, ctx: PotBatchContext): PotBatchEstimate {
  const { arrivals = 0, slots = 0 } = ctx.credits ?? {}
  if (arrivals === 0) return estimateSignedPotCall(proposal, ctx)
  const estimate = estimateSignedPotCall(proposal, ctx, creditFrame(arrivals, slots))
  if (arrivals > POT_CREDIT_BATCH || slots < 1 || slots > arrivals) {
    return { ...estimate, fits: false, problem: `a credit takes 1 to ${POT_CREDIT_BATCH} arrivals` }
  }
  return estimate
}

function estimateSignedPotCall(
  proposal: PotProposal,
  ctx: PotBatchContext,
  credit?: { frame: PotFrameEffects; da: number },
): PotBatchEstimate {
  const authorizes = ctx.sponsored
  const ops = credit ? 2 : 1
  const pre = credit ? [credit.frame] : []
  const creditDa = credit?.da ?? 0
  const authwit = ctx.sponsored ? 1 : 0
  const supersedes = proposal.supersedes && !proposal.supersedes.isZero() ? 1 : 0
  const legs = proposal.legs.length
  const head = authwit + 1 + supersedes
  switch (proposal.action) {
    case "pay": {
      const debits = proposal.debits.filter((d) => d > 0n).length
      const burns = proposal.out ? 1 : 0
      const frame = {
        fn: "pay",
        nullifiers: head + 1 + debits,
        noteHashes: 1 + debits,
        logs: 1 + debits,
        calls: legs + burns,
      }
      return finish([...pre, frame], ctx, {
        da: creditDa + DA_NOTE * (1 + debits) + DA_NULLIFIER * (1 + supersedes),
        legs,
        tee: legs + burns > 0,
        burns,
        authorizes,
        ops,
      })
    }
    case "close":
    case "refund":
    case "sweep": {
      const close = proposal.action !== "sweep"
      const credited = Array.from(
        { length: MAX_SPLIT_MEMBERS },
        (_, i) =>
          i < ctx.memberCount && (proposal.action === "refund" || (proposal.shares[i] ?? 0n) > 0n),
      )
      // Close, refund and sweep rewrite every roster slot: each checks the slot sum.
      const { touched, pushed } = slotPlan(ctx.memberCount, credited, true, ctx.pushes ?? 0)
      const frames = slotFrames(touched, pushed)
      const pushes = pushed.filter(Boolean).length
      const rewrites = touched.filter(Boolean).length
      const inline = close && ctx.inlinePushOut ? 1 : 0
      if (inline && proposal.out) {
        return {
          daGas: 0,
          frames: [],
          calls: 0,
          fits: false,
          problem: "one burn per close: an out leg or an inline push, not both",
        }
      }
      const burns = (proposal.out ? 1 : 0) + inline
      const outer = {
        fn: proposal.action === "sweep" ? "sweep" : "close",
        nullifiers: head + (close ? 2 : 0) + inline,
        noteHashes: (close ? 1 : 0) + inline,
        logs: (close ? 1 : 0) + inline,
        calls: frames.length + legs + burns,
      }
      return finish([...pre, outer, ...frames], ctx, {
        da:
          creditDa +
          DA_NOTE * (rewrites + (close ? 1 : 0) + inline) +
          DA_NULLIFIER * (1 + supersedes + (close ? 1 : 0)),
        legs: legs + pushes,
        tee: legs + pushes + burns > 0,
        burns,
        handshakes: pushes,
        authorizes,
        ops,
      })
    }
    case "cancel":
      return finish([{ fn: "cancel", nullifiers: head, noteHashes: 0, logs: 0, calls: 0 }], ctx, {
        da: DA_NULLIFIER * (1 + supersedes),
        legs: 0,
        tee: false,
        authorizes,
      })
  }
}

/** The effects of one `credit` over `arrivals` (each names its member's slot). Note-only. */
export function estimatePotCredit(
  arrivals: { memberIndex: number }[],
  ctx: Pick<PotBatchContext, "memberCount" | "sponsored">,
): PotBatchEstimate {
  const n = arrivals.length
  const { frame, da } = creditFrame(n, new Set(arrivals.map((a) => a.memberIndex)).size)
  const estimate = finish([frame], ctx, { da, legs: 0, tee: false, authorizes: false })
  if (n === 0 || n > POT_CREDIT_BATCH) {
    return { ...estimate, fits: false, problem: `a credit takes 1 to ${POT_CREDIT_BATCH} arrivals` }
  }
  return estimate
}

/** How many arrivals, each to its own slot, one `credit` tx can take. */
export function maxPotCredits(ctx: Pick<PotBatchContext, "memberCount" | "sponsored">): number {
  let n = 0
  while (
    n < POT_CREDIT_BATCH &&
    estimatePotCredit(
      Array.from({ length: n + 1 }, (_, i) => ({ memberIndex: i })),
      ctx,
    ).fits
  )
    n++
  return n
}

/** The effects of one `push_out`: a slot rewrite and one burn with its two broadcasts. */
export function estimatePotPushOut(
  ctx: Pick<PotBatchContext, "memberCount" | "sponsored">,
): PotBatchEstimate {
  const frame = { fn: "push_out", nullifiers: 1, noteHashes: 1, logs: 1, calls: 1 }
  return finish([frame], ctx, { da: DA_NOTE, legs: 0, tee: true, burns: 1, authorizes: false })
}

/** The effects of one `push` over `slots` (roster indices). */
export function estimatePotPush(
  slots: number[],
  ctx: Omit<PotBatchContext, "pushes">,
): PotBatchEstimate {
  const marked = Array.from({ length: MAX_SPLIT_MEMBERS }, (_, i) => slots.includes(i))
  const frames = slotFrames(marked, marked)
  const outer = { fn: "push", nullifiers: 0, noteHashes: 0, logs: 0, calls: frames.length }
  return finish([outer, ...frames], ctx, {
    da: DA_NOTE * slots.length,
    legs: slots.length,
    tee: slots.length > 0,
    handshakes: slots.length,
    authorizes: false,
  })
}

/** How many slots one push tx can pay out. A pot that saves pushes one slot per `push_out` tx. */
export function maxPotPushes(ctx: Omit<PotBatchContext, "pushes"> & { saves?: boolean }): number {
  if (ctx.saves) return estimatePotPushOut(ctx).fits ? 1 : 0
  let n = 0
  while (n < ctx.memberCount && estimatePotPush(range(n + 1), ctx).fits) n++
  return n
}

/** How many credited slots a close or sweep can pay out in its own tx. */
export function maxInlinePotPushes(
  proposal: PotProposal,
  ctx: Omit<PotBatchContext, "pushes">,
): number {
  if (!estimatePotBatch(proposal, { ...ctx, pushes: 0 }).fits) return 0
  let n = 0
  while (n < ctx.memberCount && estimatePotBatch(proposal, { ...ctx, pushes: n + 1 }).fits) n++
  return n
}

/** Splits the credited slots into push txs of at most `batchSize` slots each. */
export function planPotPushBatches(credits: bigint[], batchSize: number): number[][] {
  if (batchSize < 1) throw new Error("a push batch holds at least one slot")
  const credited = credits.flatMap((credit, i) => (credit > 0n ? [i] : []))
  const batches: number[][] = []
  for (let i = 0; i < credited.length; i += batchSize)
    batches.push(credited.slice(i, i + batchSize))
  return batches
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i)
}

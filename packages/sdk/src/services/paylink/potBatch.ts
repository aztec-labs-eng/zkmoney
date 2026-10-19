/**
 * Whether a pot call fits one tx: the kernel's per-frame limits for each PaylinkSplit frame it runs,
 * and on the ClaimFPC rail the batch DA cap and call count. The composer runs this before anyone
 * signs, and the executor uses it to size the payout pushes that follow a close.
 */
import { CLAIM_FPC_MAX_BATCH_DA_GAS } from "@obsidion/core/constants"
import { MAX_SPONSORED_CALLS } from "../../feePaymentMethod/sponsoredCall.js"
import { MAX_SPLIT_MEMBERS } from "./processors/SplitPaylinkProcessor.js"
import type { PotProposal } from "./potSigning.js"

/** Kernel limits per private call frame (v5.2.0). */
export const POT_FRAME_LIMITS = { nullifiers: 16, noteHashes: 16, logs: 16, calls: 8 } as const

/** Slots one `settle_slots` frame rewrites. */
export const POT_SLOT_FRAME = 5

// DA per component, from the spec table. Pin with CLAIMFPC_GAS_REPORT=1 on the sponsored sandbox case.
const DA_FPC_ENTRYPOINT = 640
const DA_AUTHORIZE_INTENTS = 608
const DA_PUBLISH = 1_200
/** A rewritten note: its hash, log and the old note's nullifier. */
const DA_NOTE = 608
const DA_NULLIFIER = 32
/** One token transfer out of the pot. */
const DA_LEG = 2_370
/** First payment to a recipient: the tag handshake. */
const DA_HANDSHAKE = 1_150
/** One L1 broadcast riding a savings move. Not measured. */
const DA_BROADCAST = 1_000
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
  /** On the ClaimFPC rail: adds its entrypoint, `authorize_intents` and the authwit nullifier. */
  sponsored: boolean
  /** Slots `close` or `sweep` pays out in the same tx. */
  pushes?: number
  /** Legs to recipients the pot has never paid. */
  newRecipients?: number
  /** L1 broadcasts riding a savings move. */
  broadcasts?: number
  /** A post-close SAVINGS_OUT: no state note. */
  closed?: boolean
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

function finish(
  frames: PotFrameEffects[],
  ctx: PotBatchContext,
  body: { da: number; legs: number; tee: boolean; extraCalls?: number },
): PotBatchEstimate {
  let daGas = body.da + body.legs * DA_LEG + (ctx.newRecipients ?? 0) * DA_HANDSHAKE
  let calls = 0
  if (ctx.sponsored) {
    daGas += DA_FPC_ENTRYPOINT + DA_AUTHORIZE_INTENTS + DA_NULLIFIER + (body.tee ? DA_PUBLISH : 0)
    calls = 2 + (body.extraCalls ?? 0) + (body.tee ? 1 : 0)
  }
  daGas = Math.ceil(daGas)
  for (const frame of frames) {
    const problem = potFrameProblem(frame)
    if (problem) return { daGas, frames, calls, fits: false, problem }
  }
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
  const authwit = ctx.sponsored ? 1 : 0
  const supersedes = proposal.supersedes && !proposal.supersedes.isZero() ? 1 : 0
  const legs = proposal.legs.length
  const head = authwit + 1 + supersedes
  switch (proposal.action) {
    case "pay": {
      const debits = proposal.debits.filter((d) => d > 0n).length
      const frame = {
        fn: "pay",
        nullifiers: head + 1 + debits,
        noteHashes: 1 + debits,
        logs: 1 + debits,
        calls: legs,
      }
      return finish([frame], ctx, {
        da: DA_NOTE * (1 + debits) + DA_NULLIFIER * (1 + supersedes),
        legs,
        tee: legs > 0,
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
      const { touched, pushed } = slotPlan(ctx.memberCount, credited, close, ctx.pushes ?? 0)
      const frames = slotFrames(touched, pushed)
      const pushes = pushed.filter(Boolean).length
      const rewrites = touched.filter(Boolean).length
      const outer = {
        fn: proposal.action === "sweep" ? "sweep" : "close",
        nullifiers: head + (close ? 2 : 0),
        noteHashes: close ? 1 : 0,
        logs: close ? 1 : 0,
        calls: frames.length + legs,
      }
      return finish([outer, ...frames], ctx, {
        da:
          DA_NOTE * (rewrites + (close ? 1 : 0)) +
          DA_NULLIFIER * (1 + supersedes + (close ? 1 : 0)),
        legs: legs + pushes,
        tee: legs + pushes > 0,
      })
    }
    case "savings-in":
    case "savings-out": {
      const state = ctx.closed ? 0 : 1
      const frame = {
        fn: "move_savings",
        nullifiers: head + state,
        noteHashes: state,
        logs: state,
        calls: 1,
      }
      const broadcasts = ctx.broadcasts ?? 0
      return finish([frame], ctx, {
        da: DA_NOTE * state + DA_NULLIFIER * (1 + supersedes) + DA_LEG + broadcasts * DA_BROADCAST,
        legs: 0,
        tee: true,
        extraCalls: broadcasts,
      })
    }
    case "cancel":
      return finish([{ fn: "cancel", nullifiers: head, noteHashes: 0, logs: 0, calls: 0 }], ctx, {
        da: DA_NULLIFIER * (1 + supersedes),
        legs: 0,
        tee: false,
      })
    case "savings-setting":
      return {
        daGas: 0,
        frames: [],
        calls: 0,
        fits: false,
        problem: "a savings setting never runs on chain",
      }
  }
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
  })
}

/** How many slots one push tx can pay out. */
export function maxPotPushes(ctx: Omit<PotBatchContext, "pushes">): number {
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

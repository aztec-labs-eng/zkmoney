/** What the red envelope screens read off an envelope; every clock is an argument. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  REFUND_GRACE,
  roundPublishedAt,
  SETTLE_BATCH,
  type RedEnvelopeConfig,
  type RedEnvelopeView,
} from "@obsidion/sdk"
import { usdAtomicFloor } from "../../ui/format"

/** `$3.27`: an envelope amount, in the wallet's stablecoin units. Every share is a whole number of cents. */
export function envelopeAmount(atomic: bigint): string {
  return usdAtomicFloor(atomic, DEFAULT_DECIMALS)
}

/** One cent in base units: the smallest share. */
export const CENT = 10n ** BigInt(DEFAULT_DECIMALS - 2)

/** `0:07` under an hour, `23:59:12` above. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`
}

/** When drand publishes `round`, ms. */
export function roundAt(config: Pick<RedEnvelopeConfig, "drandGenesis">, round: bigint): number {
  return Number(roundPublishedAt(config.drandGenesis, round)) * 1000
}

/** When claims stop, ms. */
export const expiresAt = (config: Pick<RedEnvelopeConfig, "expiresAt">): number =>
  Number(config.expiresAt) * 1000

/** When anyone may send the unclaimed rest back, ms: the deadline and its grace. */
export const refundAt = (config: Pick<RedEnvelopeConfig, "expiresAt">): number =>
  Number(config.expiresAt + REFUND_GRACE) * 1000

/** How many shares are open: taken by a settled claim. */
export const openedCount = (view: Pick<RedEnvelopeView, "config" | "state">): number =>
  view.config.shares - view.state.sharesLeft

/**
 * The drand round that decides this wallet's waiting claim: the next settle's when the claim is among the claims that
 * settle takes, else its own. Undefined with no claim waiting, or until its block is found.
 */
export function claimRound(view: Pick<RedEnvelopeView, "mine" | "pending" | "nextRound">): bigint | undefined {
  const { mine, pending, nextRound } = view
  if (mine?.status !== "pending") return undefined
  const place = pending.findIndex((claim) => claim.mine)
  if (nextRound !== undefined && place >= 0 && place < SETTLE_BATCH) return nextRound
  return mine.targetRound
}

/** What the envelope screen shows at `now`, ms, before anything this screen did. */
export type EnvelopeScene =
  /** Shares are left: an account opens one. */
  | { kind: "closed" }
  /** Shares are left, and nobody is signed in: signing up opens one. */
  | { kind: "visitor" }
  /** The sender's own envelope, still open: its link to share, and its progress. */
  | { kind: "sender" }
  /** This wallet's claim waits for its drand round, `at` ms, once its block is found. */
  | { kind: "opening"; round?: bigint; at?: number }
  /** This wallet's share; `best` when it is the biggest so far. */
  | { kind: "opened"; amount: bigint; best: boolean }
  /** Every share was taken, before this wallet's claim or without one. */
  | { kind: "tooLate" }
  /** The deadline passed with shares unopened: the rest goes back from `refundAt` ms. */
  | { kind: "expired"; refundAt: number }
  /** The unclaimed rest went back to the sender. */
  | { kind: "refunded"; amount: bigint }

export function envelopeScene(view: RedEnvelopeView, account: boolean, now: number): EnvelopeScene {
  const { config, state, mine } = view
  if (mine?.status === "opened")
    return mine.amount > 0n
      ? { kind: "opened", amount: mine.amount, best: mine.amount === state.best }
      : { kind: "tooLate" }
  if (mine?.status === "pending") {
    const round = claimRound(view)
    return round === undefined
      ? { kind: "opening" }
      : { kind: "opening", round, at: roundAt(config, round) }
  }
  if (state.refunded > 0n) return { kind: "refunded", amount: state.refunded }
  if (now >= expiresAt(config) && state.remaining > 0n)
    return { kind: "expired", refundAt: refundAt(config) }
  if (view.fromMe) return { kind: "sender" }
  if (state.sharesLeft === 0) return { kind: "tooLate" }
  return account ? { kind: "closed" } : { kind: "visitor" }
}

/** One opened share in the group list. */
export interface GroupShare {
  seq: number
  amount: bigint
  mine: boolean
  /** The biggest share so far: the first of them, in settle order. */
  best: boolean
}

/** The shares opened so far, in settle order; a claim that came after the last share went holds none. */
export function groupShares(view: Pick<RedEnvelopeView, "opened">): GroupShare[] {
  const shares = view.opened.filter((share) => share.amount > 0n)
  const best = shares.reduce((max, share) => (share.amount > max ? share.amount : max), 0n)
  const first = shares.findIndex((share) => share.amount === best)
  return shares.map(({ seq, amount, mine }, i) => ({ seq, amount, mine, best: i === first }))
}

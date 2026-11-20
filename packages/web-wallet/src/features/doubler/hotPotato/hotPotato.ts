/** What the hot potato screens read off a game's state; every clock is an argument. */
import { encodeLinkFragment, holderPayout, LinkKind, type HotPotatoState } from "@obsidion/sdk"
import { shortDoublerUrl } from "../../shortLinks"

/**
 * Under this much time left, a grab may not land before the deadline: it still has to prove and reach a block stamped
 * before it, so the screen warns.
 */
export const LAST_SECONDS_MS = 60_000

export type HotPotatoScene =
  /** Nobody has grabbed it: the clock starts at the first grab, and the opener may cancel. */
  | { kind: "cold" }
  /** The last grab is not on the node yet, so its deadline is unknown. */
  | { kind: "landing"; mine: boolean }
  | { kind: "ticking"; endsAt: number; mine: boolean }
  /** The timer ran out: the holder wins once anyone settles. */
  | { kind: "ranOut"; mine: boolean }
  /** Settled: the holder's one-time account was paid. */
  | { kind: "settled"; mine: boolean; winnings: bigint }
  /** The opener ended it before anyone grabbed. */
  | { kind: "cancelled" }

/**
 * The clock a game screen measures its deadline against, ms: wall time, or the chain's latest block timestamp when
 * the chain is ahead (a warped sandbox, or a slow device clock).
 */
export function hotPotatoClock(state: Pick<HotPotatoState, "chainTime">, now: number): number {
  return state.chainTime !== undefined ? Math.max(now, Number(state.chainTime) * 1000) : now
}

/** What the game screen shows at `now`, ms. */
export function hotPotatoScene(state: HotPotatoState, now: number): HotPotatoScene {
  const { game, mine } = state
  if (game.over)
    return game.grabs === 0n
      ? { kind: "cancelled" }
      : { kind: "settled", mine, winnings: state.winnings }
  if (game.grabs === 0n) return { kind: "cold" }
  if (state.deadline === undefined) return { kind: "landing", mine }
  const endsAt = Number(state.deadline) * 1000
  return hotPotatoClock(state, now) >= endsAt
    ? { kind: "ranOut", mine }
    : { kind: "ticking", endsAt, mine }
}

/** Whether a grab can be tried in `scene`. */
export function grabbable(scene: HotPotatoScene): boolean {
  return scene.kind === "cold" || scene.kind === "ticking"
}

/** What the holder takes when the timer runs out on the pot as it stands. */
export function holderTakes({ game, config }: Pick<HotPotatoState, "game" | "config">): bigint {
  return holderPayout(game.pot, config)
}

/** `12.5%` from basis points. */
export function percentOf(bps: bigint): string {
  return `${Number(bps) / 100}%`
}

/** `10 min`, `1 h 30 min`, `45 s`. */
export function timerLabel(seconds: bigint): string {
  const s = Number(seconds)
  if (s < 60) return `${s} s`
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rest = s % 60
  return [h && `${h} h`, m && `${m} min`, rest && `${rest} s`].filter(Boolean).join(" ")
}

/** The URL to pass a hot potato game on: its short link when the link carries a seed. */
export function hotPotatoShareUrl(seed: Uint8Array | undefined, fragment: string): string {
  return shortDoublerUrl(seed ? encodeLinkFragment(LinkKind.HotPotato, seed) : fragment)
}

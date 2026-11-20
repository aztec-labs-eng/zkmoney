/** The Long shot screen's state machine: pure, so its tests drive it with events. */
import type { ErrorCode } from "@obsidion/front-core"
import { multipleOf } from "@obsidion/sdk"
import type { PlacedShot, RevealedShot, ShotOutcome } from "../longShot"

/** The bet the sheet stakes: a play matches exactly this pot, stake, and target prize. */
export interface OfferedShot {
  pot: bigint
  stake: bigint
  prize: bigint
  /** The odds the player picked: a moved pot keeps the stake and clamps the target prize to fit. */
  multiple: number
}

/** The Long shot screen's own state; the game's comes from its Query. */
export interface LongShotFlowState {
  view: "pot" | "shot" | "result"
  sheet: boolean
  offered?: OfferedShot
  /** The pot moved under the sheet to this: offer the bet against the moved pot instead. */
  moved?: bigint
  /** The passkey prompt is up; the dial spins once it approves. */
  paying: boolean
  /** This account's claim of its win still runs: a bet waits for it, as its batch would settle the same bet. */
  collecting: boolean
  error?: ErrorCode
  /** The bet this wallet placed that the screen shows. */
  shot?: PlacedShot
  outcome?: ShotOutcome
  /** The pending bet's draw, once its round is out, whoever placed it. */
  revealed?: RevealedShot
  /**
   * This wallet's bet whose result was shown and closed. The chain still shows it pending until its settle lands, and
   * it is never spun or judged again: reopening it shows the same result.
   */
  finished?: { shot: PlacedShot; outcome: ShotOutcome }
}

export type LongShotEvent =
  | { type: "open"; offered: OfferedShot }
  | { type: "close" }
  /** The player takes the shot on the moved pot. */
  | { type: "accept"; offered: OfferedShot }
  | { type: "paying" }
  | { type: "collecting"; collecting: boolean }
  | { type: "played"; shot: PlacedShot }
  /** The bet's tx is sent: the dial spins, and its round is predicted from this moment's slot. */
  | { type: "sent"; bet: bigint; predictedAt?: number }
  | { type: "cancelled" }
  | { type: "moved"; pot: bigint }
  | { type: "playFailed"; code: ErrorCode }
  | { type: "betFailed"; bet: bigint; code: ErrorCode }
  | { type: "resume"; shot: PlacedShot }
  /** The player tapped their pending shot on the pot screen: closed results reopen too. */
  | { type: "reopen"; shot: PlacedShot }
  | { type: "outcome"; bet: bigint; outcome: ShotOutcome }
  | { type: "revealed"; revealed: RevealedShot }
  | { type: "landed" }
  | { type: "showPot" }

export const INITIAL_LONG_SHOT: LongShotFlowState = {
  view: "pot",
  sheet: false,
  paying: false,
  collecting: false,
}

export function longShotTransition(s: LongShotFlowState, e: LongShotEvent): LongShotFlowState {
  switch (e.type) {
    case "open":
      return s.paying
        ? s
        : {
            ...s,
            sheet: true,
            offered: e.offered,
            moved: undefined,
            paying: false,
            error: undefined,
          }
    case "close":
      return s.paying ? s : { ...s, sheet: false, moved: undefined, error: undefined }
    case "accept":
      return s.moved !== e.offered.pot
        ? s
        : { ...s, offered: e.offered, moved: undefined, error: undefined }
    case "paying":
      return { ...s, paying: true, error: undefined }
    case "collecting":
      return s.collecting === e.collecting ? s : { ...s, collecting: e.collecting }
    case "played":
      return {
        ...s,
        view: "shot",
        sheet: false,
        moved: undefined,
        paying: false,
        error: undefined,
        shot: e.shot,
        outcome: undefined,
      }
    case "sent":
      if (s.shot?.bet !== e.bet || !s.shot.proving) return s
      return { ...s, shot: { ...s.shot, proving: undefined, predictedAt: e.predictedAt } }
    case "cancelled":
      return { ...s, paying: false }
    case "moved":
      return { ...s, paying: false, moved: e.pot }
    case "playFailed":
      return { ...s, paying: false, error: e.code }
    case "betFailed": {
      // The dial spun on the passkey's approval; the bet then never landed. Back to the sheet, with why.
      if (s.shot?.bet !== e.bet || s.outcome) return s
      const { pot, stake, prize } = s.shot
      return {
        ...s,
        view: "pot",
        shot: undefined,
        sheet: true,
        offered: s.offered ?? { pot, stake, prize, multiple: multipleOf(prize, stake) },
        error: e.code,
      }
    }
    case "reopen":
      if (s.finished?.shot.bet === e.shot.bet)
        return { ...s, view: "result", shot: s.finished.shot, outcome: s.finished.outcome }
      return longShotTransition(s, { type: "resume", shot: e.shot })
    case "resume":
      if (s.finished?.shot.bet === e.shot.bet) return s
      // Only a bet the screen does not hold yet: a shown one keeps its send time.
      // A bet the chain shows is sent, whatever its tx hash told.
      if (s.shot?.bet === e.shot.bet)
        return { ...s, view: "shot", shot: { ...s.shot, proving: undefined } }
      return { ...s, view: "shot", shot: e.shot, outcome: undefined }
    case "outcome":
      if (s.shot?.bet !== e.bet || s.outcome) return s
      return { ...s, outcome: e.outcome }
    case "revealed":
      return s.revealed?.bet === e.revealed.bet ? s : { ...s, revealed: e.revealed }
    case "landed":
      return s.outcome && s.view === "shot" ? { ...s, view: "result" } : s
    case "showPot":
      return s.view === "result" && s.shot && s.outcome
        ? {
            ...s,
            view: "pot",
            shot: undefined,
            outcome: undefined,
            finished: { shot: s.shot, outcome: s.outcome },
          }
        : { ...s, view: "pot" }
  }
}

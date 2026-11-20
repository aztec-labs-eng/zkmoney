/** The doubler screen's state machine: pure, so its tests drive it with events. */
import type { ErrorCode } from "@obsidion/front-core"
import type { FlipOutcome, PlacedFlip, RevealedFlip } from "../doubler"

/** The doubler screen's own state; the game's comes from its Query. */
export interface DoublerFlowState {
  view: "pot" | "flip" | "result"
  sheet: boolean
  heads: boolean
  /** The pot the sheet stakes: a play matches exactly this. */
  offered?: bigint
  /** The pot moved under the sheet to this: offer it instead. */
  moved?: bigint
  /** The passkey prompt is up; the coin is tossed once it approves. */
  paying: boolean
  /** This account's claim of its win still runs: a bet waits for it, as its batch would settle the same flip. */
  collecting: boolean
  error?: ErrorCode
  /** The flip this wallet placed that the screen shows. */
  flip?: PlacedFlip
  outcome?: FlipOutcome
  /** The pending flip's side, once its round is out, whoever placed it. */
  revealed?: RevealedFlip
  /**
   * This wallet's flip whose result was shown and closed. The chain still shows it pending until its settle lands, and
   * it is never tossed or judged again: reopening it shows the same result.
   */
  finished?: { flip: PlacedFlip; outcome: FlipOutcome }
  /** A "pot" game's withdrawal of the pot this wallet holds runs. */
  withdrawing: boolean
  /** The pot this wallet withdrew, once it landed. */
  withdrawn?: bigint
  withdrawError?: ErrorCode
}

export type DoublerEvent =
  | { type: "open"; pot: bigint }
  | { type: "close" }
  | { type: "pick"; heads: boolean }
  | { type: "accept" }
  | { type: "paying" }
  | { type: "collecting"; collecting: boolean }
  | { type: "played"; flip: PlacedFlip }
  /** The bet's tx is sent: the coin goes up, and its round is predicted from this moment's slot. */
  | { type: "sent"; flip: bigint; predictedAt?: number }
  | { type: "cancelled" }
  | { type: "moved"; pot: bigint }
  | { type: "playFailed"; code: ErrorCode }
  | { type: "betFailed"; flip: bigint; code: ErrorCode }
  | { type: "resume"; flip: PlacedFlip }
  /** The player asks to see their pending flip. */
  | { type: "reopen"; flip: PlacedFlip }
  | { type: "outcome"; flip: bigint; outcome: FlipOutcome }
  | { type: "revealed"; revealed: RevealedFlip }
  | { type: "landed" }
  | { type: "showPot" }
  | { type: "withdrawing" }
  | { type: "withdrawn"; amount: bigint }
  | { type: "withdrawFailed"; code: ErrorCode | undefined }

export const INITIAL_DOUBLER: DoublerFlowState = {
  view: "pot",
  sheet: false,
  heads: true,
  paying: false,
  collecting: false,
  withdrawing: false,
}

export function doublerTransition(s: DoublerFlowState, e: DoublerEvent): DoublerFlowState {
  switch (e.type) {
    case "open":
      if (s.paying) return s
      return { ...s, sheet: true, offered: e.pot, moved: undefined, error: undefined }
    case "close":
      return s.paying ? s : { ...s, sheet: false, moved: undefined, error: undefined }
    case "pick":
      return s.paying ? s : { ...s, heads: e.heads }
    case "accept":
      return s.moved === undefined
        ? s
        : { ...s, offered: s.moved, moved: undefined, error: undefined }
    case "paying":
      return { ...s, paying: true, error: undefined }
    case "collecting":
      return s.collecting === e.collecting ? s : { ...s, collecting: e.collecting }
    case "played":
      return {
        ...s,
        paying: false,
        sheet: false,
        view: "flip",
        flip: e.flip,
        outcome: undefined,
        offered: undefined,
      }
    case "sent":
      if (s.flip?.flip !== e.flip || !s.flip.proving) return s
      return { ...s, flip: { ...s.flip, proving: undefined, predictedAt: e.predictedAt } }
    case "cancelled":
      return { ...s, paying: false }
    case "moved":
      return { ...s, paying: false, moved: e.pot }
    case "playFailed":
      return { ...s, paying: false, error: e.code }
    case "betFailed":
      // The coin went up on the passkey's approval; the bet then never landed. Back to the pot, with why.
      if (s.flip?.flip !== e.flip || s.outcome) return s
      return { ...s, view: "pot", flip: undefined, sheet: true, offered: s.flip.pot, error: e.code }
    case "reopen":
      if (s.finished?.flip.flip === e.flip.flip)
        return { ...s, view: "result", flip: s.finished.flip, outcome: s.finished.outcome }
      return doublerTransition(s, { type: "resume", flip: e.flip })
    case "resume":
      if (s.finished?.flip.flip === e.flip.flip) return s
      // Only a flip the screen does not hold yet: a shown one keeps its send time.
      // A flip the chain shows is sent, whatever its tx hash told.
      if (s.flip?.flip === e.flip.flip)
        return { ...s, view: "flip", flip: { ...s.flip, proving: undefined } }
      return { ...s, view: "flip", flip: e.flip, outcome: undefined }
    case "outcome":
      if (s.flip?.flip !== e.flip || s.outcome) return s
      return { ...s, outcome: e.outcome }
    case "revealed":
      return s.revealed?.flip === e.revealed.flip ? s : { ...s, revealed: e.revealed }
    case "landed":
      return s.outcome && s.view === "flip" ? { ...s, view: "result" } : s
    case "showPot":
      return s.view === "result" && s.flip && s.outcome
        ? {
            ...s,
            view: "pot",
            flip: undefined,
            outcome: undefined,
            finished: { flip: s.flip, outcome: s.outcome },
          }
        : { ...s, view: "pot" }
    case "withdrawing":
      return s.withdrawing
        ? s
        : { ...s, withdrawing: true, withdrawn: undefined, withdrawError: undefined }
    case "withdrawn":
      return { ...s, withdrawing: false, withdrawn: e.amount }
    case "withdrawFailed":
      // A closed prompt leaves no error to show.
      return { ...s, withdrawing: false, withdrawError: e.code }
  }
}

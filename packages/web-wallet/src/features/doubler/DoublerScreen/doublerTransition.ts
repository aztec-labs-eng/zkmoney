import type { ErrorCode } from "@obsidion/front-core"
import type { FlipOutcome, PlacedFlip } from "../doubler"

/** The doubler screen's own state; the game's comes from its Query. */
export interface DoublerFlowState {
  view: "pot" | "flip" | "result"
  sheet: boolean
  heads: boolean
  /** The pot the sheet stakes: a play matches exactly this. */
  offered?: bigint
  /** The pot moved under the sheet to this: offer it instead. */
  moved?: bigint
  paying: boolean
  error?: ErrorCode
  /** The flip this wallet placed that the screen shows. */
  flip?: PlacedFlip
  outcome?: FlipOutcome
  settling: boolean
  /** No settle starts before this wall time, ms: the last one failed. */
  settleAfter: number
}

export type DoublerEvent =
  | { type: "open"; pot: bigint }
  | { type: "close" }
  | { type: "pick"; heads: boolean }
  | { type: "accept" }
  | { type: "paying" }
  | { type: "played"; flip: PlacedFlip }
  | { type: "cancelled" }
  | { type: "moved"; pot: bigint }
  | { type: "playFailed"; code: ErrorCode }
  | { type: "resume"; flip: PlacedFlip }
  | { type: "settling" }
  | { type: "settled" }
  | { type: "settleFailed"; retryAt: number }
  | { type: "outcome"; flip: bigint; outcome: FlipOutcome }
  | { type: "landed" }
  | { type: "showPot" }

export const INITIAL_DOUBLER: DoublerFlowState = {
  view: "pot",
  sheet: false,
  heads: true,
  paying: false,
  settling: false,
  settleAfter: 0,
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
    case "cancelled":
      return { ...s, paying: false }
    case "moved":
      return { ...s, paying: false, moved: e.pot }
    case "playFailed":
      return { ...s, paying: false, error: e.code }
    case "resume":
      // Only a flip the screen does not hold yet: a shown one keeps its send time.
      if (s.flip?.flip === e.flip.flip) return { ...s, view: "flip" }
      return { ...s, view: "flip", flip: e.flip, outcome: undefined }
    case "settling":
      return { ...s, settling: true }
    case "settled":
      return { ...s, settling: false }
    case "settleFailed":
      return { ...s, settling: false, settleAfter: e.retryAt }
    case "outcome":
      if (s.flip?.flip !== e.flip || s.outcome) return s
      return { ...s, outcome: e.outcome }
    case "landed":
      return s.outcome && s.view === "flip" ? { ...s, view: "result" } : s
    case "showPot":
      return s.view === "result"
        ? { ...s, view: "pot", flip: undefined, outcome: undefined }
        : { ...s, view: "pot" }
  }
}

import type { MoveQuoteError, MoveQuoteState, SheetQuote } from "./moveQuoteView"

/** The sheet's steps: the amount, the vault picker, the review, and the move running. */
export type MoveFlowStep = "amount" | "vault" | "confirm" | "working"

export interface MoveFlowState extends MoveQuoteState {
  /** Raised on every change, so a copy of the state can tell which of two is newer. */
  revision: number
  step: MoveFlowStep
  /** The fee a quote changed to at send, which the review names. */
  requoted?: { fee: bigint }
  /** The move this flow runs: its operation. */
  running?: { operationId: string }
  /** The flow was closed: what its move then throws is not shown. */
  closed: boolean
}

export type MoveFlowEvent =
  | { type: "go"; step: Exclude<MoveFlowStep, "working"> }
  | { type: "typed"; text: string }
  /** MAX, at the figure it shows. */
  | { type: "max"; text: string }
  /**
   * The vault the move goes through. `text` is the amount the field shows, which stays; `dropInto`
   * when the new source cannot swap into the destination.
   */
  | { type: "source"; holdingId: string; text: string; dropInto: boolean }
  /** The vault a move out switches into; Main Account without one. */
  | { type: "destination"; holdingId?: string }
  /** The vault whose terms are accepted; none once unticked. */
  | { type: "terms"; holdingId?: string }
  | { type: "quoting" }
  /** A quote answered the ask `key` names, or refused it. */
  | { type: "priced"; key: string; quote?: SheetQuote; error?: MoveQuoteError }
  /** The move cannot be priced: no quote stands. */
  | { type: "unpriced" }
  | { type: "submitted"; operationId: string }
  /** The quote changed at send: the review shows the new one. */
  | { type: "requoted"; key: string; quote: SheetQuote }
  /** A cancel or a failure brought the move back to the review. */
  | { type: "returned" }
  | { type: "closed" }

function next(s: MoveFlowState, e: MoveFlowEvent): MoveFlowState {
  // Only the send's own end takes the step off working.
  if (s.step === "working" && (e.type === "go" || e.type === "source")) return s
  switch (e.type) {
    case "go":
      return e.step === s.step ? s : { ...s, step: e.step }
    case "typed":
      return { ...s, amount: { text: e.text, maxed: false } }
    case "max":
      return s.amount.maxed && s.amount.text === e.text
        ? s
        : { ...s, amount: { text: e.text, maxed: true } }
    case "source":
      return {
        ...s,
        chosen: e.holdingId,
        // A destination the new source cannot swap into is dropped, not kept for later.
        into: e.dropInto ? undefined : s.into,
        amount: { text: e.text, maxed: false },
        step: "amount",
      }
    case "destination":
      return e.holdingId === s.into ? s : { ...s, into: e.holdingId }
    case "terms":
      return e.holdingId === s.acceptedFor ? s : { ...s, acceptedFor: e.holdingId }
    case "quoting":
      return s.quoting ? s : { ...s, quoting: true }
    case "priced":
      return { ...s, priced: { key: e.key, quote: e.quote, error: e.error }, quoting: false }
    case "unpriced":
      return s.priced === undefined && !s.quoting ? s : { ...s, priced: undefined, quoting: false }
    case "submitted":
      return { ...s, requoted: undefined, step: "working", running: { operationId: e.operationId } }
    case "requoted":
      return { ...s, priced: { key: e.key, quote: e.quote }, requoted: { fee: e.quote.fee } }
    case "returned":
      return { ...s, step: "confirm" }
    case "closed":
      return s.closed ? s : { ...s, closed: true }
  }
}

/** The move flow's one Transition: every change raises the revision. */
export function moveFlowTransition(s: MoveFlowState, e: MoveFlowEvent): MoveFlowState {
  const changed = next(s, e)
  return changed === s ? s : { ...changed, revision: s.revision + 1 }
}

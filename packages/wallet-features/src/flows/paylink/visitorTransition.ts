/**
 * The visitor page's state: which signup shows, whether the claim to Ethereum is open, and the
 * voucher read the page holds.
 */
export interface VisitorState {
  /** A signup shows: the ordinary one, or the ticket signup over the page. */
  signup: boolean
  /**
   * The signup is the link's ticket signup. It is decided once, when the signup starts: the claim
   * that ends it clears its stash, and the wizard must not remount into an ordinary signup under
   * the user while it finishes.
   */
  ticketSignup: boolean
  /** The claim to Ethereum is open. */
  cashOut: boolean
  /** The voucher read, with the token the page's own read had found when it began; null until it can run. */
  voucher: { token: string | undefined } | null
}

export type VisitorEvent =
  /** A signup starts from the choice, Ticket or not. */
  | { type: "signup"; ticket: boolean }
  /** The ticket signup this tab already began goes on. */
  | { type: "resume" }
  /** Back from the ticket signup to the choice. */
  | { type: "exitSignup" }
  | { type: "cashOut"; open: boolean }
  /** The voucher read can run, or no longer can. */
  | { type: "voucher"; read: { token: string | undefined } | null }

export function visitorTransition(s: VisitorState, e: VisitorEvent): VisitorState {
  switch (e.type) {
    case "signup":
      return { ...s, signup: true, ticketSignup: e.ticket, cashOut: false }
    case "resume":
      return { ...s, signup: true, ticketSignup: true }
    case "exitSignup":
      return { ...s, signup: false, ticketSignup: false }
    case "cashOut":
      return { ...s, cashOut: e.open }
    case "voucher":
      return { ...s, voucher: e.read }
  }
}

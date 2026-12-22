export interface VisitorState {
  signup: boolean
  ticketSignup: boolean
  cashOut: boolean
  voucher: { token: string | undefined } | null
}

export type VisitorEvent =
  | { type: "signup"; ticket: boolean }
  | { type: "resume" }
  | { type: "exitSignup" }
  | { type: "cashOut"; open: boolean }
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

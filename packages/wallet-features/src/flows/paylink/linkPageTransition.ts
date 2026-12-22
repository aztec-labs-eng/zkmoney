import type { PaymentLink } from "../../paylink/types"

export interface LinkPageState {
  link: PaymentLink | null
  unsupported: boolean
  handoff: boolean
  statusSettled: boolean
  noteMissed: boolean
}

export type LinkPageEvent =
  | { type: "watching" }
  | { type: "read"; link: PaymentLink }
  | { type: "settled"; noteRead: boolean }

export function linkPageTransition(s: LinkPageState, e: LinkPageEvent): LinkPageState {
  switch (e.type) {
    case "watching":
      return { ...s, statusSettled: false, noteMissed: false }
    case "read":
      return { ...s, link: e.link }
    case "settled":
      return { ...s, statusSettled: true, noteMissed: !e.noteRead }
  }
}

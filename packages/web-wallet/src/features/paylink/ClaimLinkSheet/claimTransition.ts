import type { ClaimBeat } from "../ClaimLinkModal"
import type { PaymentLink } from "../types"

/** Home's claim sheet for one stashed link. */
export interface ClaimState {
  /** This tab's earlier read until a read here answers; null for a fragment that does not decode. */
  link: PaymentLink | null
  /** `link` is only this tab's earlier read: its status may be stale, so nothing is offered off it. */
  seedOnly: boolean
  /** The reads stopped: they answered, failed, or ran out of time. */
  readSettled: boolean
  /** They stopped without reading the note, which only a read here supplies. */
  noteMissed: boolean
  /** A claim this sheet started is at work. */
  claiming: boolean
  /** That claim started from a tap. */
  tapped: boolean
  beat?: ClaimBeat
  l1Open: boolean
  /** The sheet gave up deciding whether the link funds the registration: the plain prompt shows. */
  detectExpired: boolean
}

export type ClaimEvent =
  | { type: "seeded"; link: PaymentLink | null; seedOnly: boolean }
  | { type: "read"; link: PaymentLink }
  | { type: "settled"; noteRead: boolean }
  | { type: "reread" }
  | { type: "started"; tapped: boolean }
  | { type: "beat"; beat: ClaimBeat }
  | { type: "ended" }
  | { type: "l1"; open: boolean }
  | { type: "detectExpired" }

export const CLAIM_START: ClaimState = {
  link: null,
  seedOnly: false,
  readSettled: false,
  noteMissed: false,
  claiming: false,
  tapped: false,
  l1Open: false,
  detectExpired: false,
}

/** The claim sheet's one state change. */
export function claimTransition(s: ClaimState, e: ClaimEvent): ClaimState {
  switch (e.type) {
    case "seeded":
      return { ...s, link: e.link, seedOnly: e.seedOnly }
    case "read":
      return { ...s, link: e.link, seedOnly: false }
    case "settled":
      return { ...s, readSettled: true, noteMissed: !e.noteRead }
    case "reread":
      return { ...s, readSettled: false, noteMissed: false }
    case "started":
      return { ...s, claiming: true, tapped: e.tapped, beat: undefined }
    case "beat":
      return s.claiming ? { ...s, beat: e.beat } : s
    case "ended":
      return { ...s, claiming: false }
    case "l1":
      return { ...s, l1Open: e.open }
    case "detectExpired":
      return { ...s, detectExpired: true }
  }
}

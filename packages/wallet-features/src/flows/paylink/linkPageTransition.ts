/**
 * The link page's state: the link it shows, decoded from the fragment and then as each status read
 * finds it, and how those reads stand.
 */
import type { PaymentLink } from "../../paylink/types"

export interface LinkPageState {
  /** The link the page shows: decoded from the fragment, then as each status read finds it. */
  link: PaymentLink | null
  /** The fragment is an email link, and email-locked links are off in this wallet. */
  unsupported: boolean
  /** A signed-in browser: the page stashes the link and goes Home, where the claim opens. */
  handoff: boolean
  /**
   * The status reads are over, either way. The visitor page's voucher read waits on it, and a failed
   * read must not hold that read forever.
   */
  statusSettled: boolean
  /** The status reads stopped without the note. */
  noteMissed: boolean
}

export type LinkPageEvent =
  /** The status reads start again. */
  | { type: "watching" }
  | { type: "read"; link: PaymentLink }
  /** The status reads stopped. `noteRead`: one of them found an unclaimed link's note itself. */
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

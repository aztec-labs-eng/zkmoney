/** What a pasted, scanned or tapped text opens. */

/** Why a text opens nothing. */
export type InputRefusal =
  | "empty"
  /** The account's own connect link. */
  | "ownConnect"
  | "ownTag"
  | "ownAddress"
  /** A connect link whose packet does not decode or verify. */
  | "invalidConnect"
  /** A connect path without a complete packet. */
  | "incompleteConnect"
  /** A pay link with a bad tag or a fragment that is not a request, or a pay path cut short. */
  | "invalidPay"
  /** Text that starts as an address but is not one. */
  | "invalidAddress"
  /** An address that no contact holds. */
  | "unknownAddress"
  | "unsupported"

/**
 * What a text opens. It carries none of the text: a paylink's fragment is a bearer secret, and the
 * app keeps the text it sent, to open the link with.
 */
export type InputDestination =
  | { kind: "paylink" }
  | { kind: "request" }
  /** A payee's pay page. `request` when the link also carries a request to pay. */
  | { kind: "pay"; tag: string; request: boolean }
  /** A connect link. The page does not check its packet yet. */
  | { kind: "connect" }
  /** A contact the account's book lists, by tag. */
  | { kind: "contact"; tag: string }
  /** A tag no contact holds, to look up. */
  | { kind: "search"; tag: string }
  | { kind: "error"; reason: InputRefusal }

/**
 * What a universal link that opened the app is. Its fragment can be a bearer secret, so the reply
 * carries none of the link.
 */
export interface OpenedLink {
  /**
   * A paylink, on `/link` or `/p`; a request, on `/request`, `/r` or a payee's `/pay/<tag>`; a
   * link that adds its sharer as a contact; or none the wallet makes.
   */
  kind: "paylink" | "request" | "connect" | "unknown"
}

export interface LinkRequests {
  /**
   * Reads what a text opens, against the signed-in account's tag, address and contacts, or against
   * no account. It sends nothing and never logs the text.
   */
  classifyInput: { params: { text: string }; result: InputDestination }
  /** Reads a link iOS opened the app with. It needs no account, and never fails. */
  openLink: { params: { url: string }; result: OpenedLink }
}

/**
 * What a code the camera saw, or a text the user pasted, holds: the shared scan reader's answer,
 * with no screen or route in it. The app picks the screen.
 */
export type ScanReading =
  /** A wallet connect code, which adds the sharer as a contact. */
  | { kind: "connect"; packet: string }
  /** A pay link or a tag's own host, which asks for nothing in particular. */
  | { kind: "pay"; tag: string }
  /** A paylink to claim, which the page holds as `id`, as `openLink` does. */
  | { kind: "paylink"; id: string }
  /** A request to pay, or a pay link that carries one, which the page holds as `id`, as `openLink` does. */
  | { kind: "request"; id: string }
  /** A split bill to pay a share of, which the page holds as `id`, as `openLink` does. */
  | { kind: "split"; id: string }
  /** A saved contact, by the id the contact book gives it: its tag, else its address. */
  | { kind: "contact"; id: string }
  /** A tag that names no saved contact, to look up. */
  | { kind: "searchTag"; tag: string }
  | { kind: "error"; reason: ScanProblem }

/** Why a text is no code the wallet takes. */
export type ScanProblem =
  | "empty"
  | "ownCode"
  | "ownTag"
  | "ownAddress"
  | "badConnect"
  | "badPay"
  | "badAddress"
  | "notContact"
  | "unsupported"

export interface ScanRequests {
  /** Reads a scanned or pasted text against the signed-in account. It sends nothing. */
  readScan: { params: { text: string }; result: ScanReading }
}

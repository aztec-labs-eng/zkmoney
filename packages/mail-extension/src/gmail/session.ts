/**
 * Gmail's "Show original" endpoint, and the only file in this package that knows it exists.
 *
 * `view=om` is UNDOCUMENTED. Google can change or withdraw its shape without notice, and when that
 * happens this extension stops working. That risk is taken deliberately and kept to this one file,
 * because the endpoint is the only source of the exact transmitted bytes.
 *
 * A DKIM signature covers those bytes and nothing else. What a rendered Gmail page shows has been
 * sanitised, link-rewritten and whitespace-normalised, so `bh=` can never match it and nothing
 * scraped out of the DOM is provable. Message IDS off the page are fine — they are identifiers, not
 * signed content — but the BYTES come from here or the answer is an error.
 *
 * Nothing here calls a Google API, so the extension asks for no OAuth scopes at all.
 */

/** Every way the raw fetch can fail to produce delivered bytes. Never "returned nothing". */
export type SessionFailure =
  /** No tab is open on mail.google.com, so there is no session to borrow. */
  | "no-gmail-tab"
  /** The tab is on mail.google.com but not on a `/mail/u/<n>/` mailbox path. */
  | "unexpected-account-path"
  /** Gmail's per-session key was not where it has always been. The page shape changed. */
  | "no-inbox-key"
  /** The endpoint answered, but not with a message. Signed out, rate limited, or withdrawn. */
  | "not-a-raw-message"
  | "http-error"
  | "content-script-unreachable"

export class GmailSessionError extends Error {
  constructor(readonly failure: SessionFailure, message: string) {
    super(message)
    this.name = "GmailSessionError"
  }
}

/** `https://mail.google.com/mail/u/2/#inbox` -> 2. Null for any other shape. */
export function accountIndex(pathname: string): number | null {
  const digits = /^\/mail\/u\/(\d+)(?:\/|$)/.exec(pathname)?.[1]
  return digits === undefined ? null : Number(digits)
}

export interface RawMessageLocation {
  /** Which signed-in account, from the tab's own path. */
  accountIndex: number
  /** Gmail's per-session key, which every same-origin request it makes carries. */
  inboxKey: string
  /** `msg-f:1809…`, exactly as the thread DOM spells it. */
  permMessageId: string
}

export function rawMessageUrl(at: RawMessageLocation): string {
  const params = new URLSearchParams({
    ik: at.inboxKey,
    view: "om",
    permmsgid: at.permMessageId,
  })
  return `https://mail.google.com/mail/u/${at.accountIndex}/?${params}`
}

/**
 * The inbox key out of Gmail's page state.
 *
 * Position first, shape second. `GLOBALS[9]` is where it has sat for years; the scan behind it
 * survives an insertion in that array, and both are guesses about a private structure.
 */
export function inboxKeyFromGlobals(globals: unknown): string | null {
  if (!Array.isArray(globals)) return null
  const at = globals[9]
  if (typeof at === "string" && KEY.test(at)) return at
  return globals.find((value) => typeof value === "string" && KEY.test(value)) ?? null
}

const KEY = /^[0-9a-f]{8,}$/i

/** Where the page-world bridge parks the key for the isolated-world script to read. */
export const INBOX_KEY_ATTRIBUTE = "data-obsidion-ik"

/**
 * A response body is only usable if it opens with an RFC 5322 header field. An HTML login page, a
 * quota page and an error page all arrive with a 200, and each would hash to something that is not
 * the message.
 */
export function looksLikeRfc822(bytes: Uint8Array): boolean {
  let line = ""
  for (let i = 0; i < bytes.length && i < 998; i++) {
    const byte = bytes[i]!
    if (byte === 0x0a || byte === 0x0d) break
    line += String.fromCharCode(byte)
  }
  // RFC 5322 3.6.8: a field name is printable US-ASCII except colon, and the colon follows it.
  return /^[!-9;-~]+:/.test(line)
}

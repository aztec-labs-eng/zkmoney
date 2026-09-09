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

/**
 * The original message out of Gmail's Show Original page.
 *
 * `view=om` renders a viewer rather than serving bytes, and the message sits inside a `<pre>`,
 * HTML-escaped. Only five entities can appear in escaped text, so they are decoded here rather than
 * through `DOMParser`: this has to be exercised by tests that run outside a browser, and a decoder
 * whose test path differs from its production path is worse than a small explicit table.
 *
 * A mistake cannot produce a wrong answer, only a refusal: the recovered bytes go on to be checked
 * against the signed `bh=`, so a corrupted byte fails verification rather than passing as something
 * the supplier did not send.
 */
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&nbsp;": "\u00a0",
}

export function unwrapShowOriginal(bytes: Uint8Array): Uint8Array | null {
  // latin1 end to end, so a byte survives decode -> extract -> charCodeAt unchanged. A UTF-8 decode
  // would fold any 8-bit byte in the original into a replacement character.
  const html = new TextDecoder("latin1").decode(bytes)
  if (!/^\s*<!doctype html|^\s*<html/i.test(html)) return null

  // The largest <pre> is the message; anything else the page renders is dwarfed by it.
  const blocks = [...html.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi)].map((m) => m[1]!)
  const inner = blocks.sort((a, b) => b.length - a.length)[0]
  if (!inner) return null

  // One pass, named and numeric together: decoding `&amp;` separately would turn `&amp;lt;` into a
  // `<` the signer never wrote. An entity this does not know is left alone, which fails the body
  // hash rather than silently substituting the wrong byte.
  const text = inner.replace(
    /&(?:amp|lt|gt|quot|apos|nbsp|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g,
    (entity, dec: string | undefined, hex: string | undefined) => {
      if (dec !== undefined) return String.fromCodePoint(Number(dec))
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16))
      return ENTITIES[entity] ?? entity
    },
  )

  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return looksLikeRfc822(out) ? out : null
}

/**
 * Links on the Show Original page that might serve the message itself.
 *
 * Scraping the rendered `<pre>` round-trips the bytes through HTML, and DKIM is defined over exact
 * octets, so every entity Gmail escapes is a chance to hand the verifier something the signer never
 * sent. The page offers the real file through a Download Original link; following it removes the
 * whole class of question. The link's exact shape is Gmail's private business, so this does not
 * pattern-match one — it returns every plausible candidate and lets `looksLikeRfc822` be the judge.
 */
export function downloadLinks(html: string, current: string): string[] {
  const seen = new Set<string>()
  for (const [, raw] of html.matchAll(/<a\b[^>]*?href="([^"]+)"/gi)) {
    const href = raw.replace(/&amp;/g, "&")
    // Same-view links are the page we already have; anything cross-origin is not Gmail's own file.
    if (!/[?&]view=/.test(href) || href === current) continue
    if (/^https?:/i.test(href) && !href.startsWith("https://mail.google.com/")) continue
    seen.add(href)
  }
  return [...seen].slice(0, 3)
}

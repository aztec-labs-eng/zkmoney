/**
 * RFC 5322 message handling for DKIM.
 *
 * Everything is a latin1 string: one JavaScript char is one octet, so `l=` lengths, body hashes and
 * offsets stay byte-exact over UTF-8 content without any encoding guesswork.
 */

export type Header = {
  /** Field name as written. */
  name: string
  /** Whole field including folded continuation lines, without its terminating newline. */
  raw: string
}

export type Message = {
  headers: Header[]
  body: string
}

export function toOctets(buf: Uint8Array): string {
  return Buffer.from(buf).toString("latin1")
}

export function fromOctets(str: string): Buffer {
  return Buffer.from(str, "latin1")
}

/** Splits a header block into fields. A field starts at a line that does not begin with WSP. */
function splitFields(block: string): Header[] {
  if (block === "") return []
  return block
    .split(/(?<=\n)(?![ \t])/)
    .filter((chunk) => chunk !== "")
    .map((chunk) => {
      const raw = chunk.replace(/\r?\n$/, "")
      const colon = raw.indexOf(":")
      return { name: colon === -1 ? raw.trim() : raw.slice(0, colon).trim(), raw }
    })
}

/**
 * Splits headers from body at the first blank line. Tolerates bare LF so that a mangled export can
 * still be parsed and reported on, rather than throwing before it can be measured.
 */
export function parseMessage(raw: string): Message {
  const sep = /(\r?\n)(\r?\n)/.exec(raw)
  if (!sep) return { headers: splitFields(raw), body: "" }
  const headerBlock = raw.slice(0, sep.index + sep[1].length)
  const body = raw.slice(sep.index + sep[1].length + sep[2].length)
  return { headers: splitFields(headerBlock), body }
}

export function serializeMessage(msg: Message): string {
  return msg.headers.map((h) => h.raw).join("\r\n") + "\r\n\r\n" + msg.body
}

/** Field value after the colon, unfolded and trimmed. */
export function headerValue(raw: string): string {
  const colon = raw.indexOf(":")
  if (colon === -1) return ""
  return raw
    .slice(colon + 1)
    .replace(/\r?\n/g, "")
    .trim()
}

export function findHeaders(msg: Message, name: string): Header[] {
  const want = name.toLowerCase()
  return msg.headers.filter((h) => h.name.toLowerCase() === want)
}

/**
 * Picks the header instances a `h=` tag covers, taking the bottom-most unused instance per name so
 * that headers prepended after signing are excluded (RFC 6376 section 5.4.2).
 */
export function selectSignedHeaders(msg: Message, names: string[]): Header[] {
  const pools = new Map<string, Header[]>()
  for (const h of msg.headers) {
    const key = h.name.toLowerCase()
    const pool = pools.get(key)
    if (pool) pool.push(h)
    else pools.set(key, [h])
  }
  const out: Header[] = []
  for (const name of names) {
    const pool = pools.get(name.toLowerCase().trim())
    const found = pool?.pop()
    if (found) out.push(found)
  }
  return out
}

/** Bare address out of a `From:` value, e.g. `Billing <billing@acme.com>` to `billing@acme.com`. */
export function parseAddress(value: string): string | null {
  const angled = /<([^>]*)>/.exec(value)
  const addr = (angled ? angled[1] : value).trim().replace(/^"|"$/g, "")
  return addr.includes("@") ? addr.toLowerCase() : null
}

export function addressDomain(address: string): string | null {
  const at = address.lastIndexOf("@")
  if (at === -1) return null
  const domain = address
    .slice(at + 1)
    .trim()
    .toLowerCase()
  return domain === "" ? null : domain
}

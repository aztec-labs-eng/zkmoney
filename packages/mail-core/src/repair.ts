/**
 * Undoing an inbound gateway's edit to a signed body.
 *
 * A SEARCH, not a rewrite. Any reconstruction whose canonicalised body hashes to the signed `bh=`
 * IS the original, since producing a different one is a SHA-256 collision, so candidates can be
 * speculative and the hash is the only referee. The delivered bytes are never modified: the caller
 * keeps whichever candidate hashed, and the store keeps what actually arrived.
 */

import { binaryToBytes, bytesToBinary, decodeBase64, encodeBase64, equalBytes } from "./bytes"
import { canonicalizeBody, type Canonicalization } from "./canonicalize"
import type { MailCoreCrypto } from "./crypto"

export interface Repair {
  name: string
  body: string
}

/**
 * Trustifi's scan footer, by the id of the div it hangs on.
 *
 * Case-insensitive and keyed on the id alone: the visible sentence is per-tenant copy, and the id
 * itself is spelled `trustifiTDfooter` in delivered mail even though the vendor documents it
 * capitalised. Matching on the wording, or on the case, silently disables the repair — the whole
 * message then reports as altered.
 */
const FOOTER = /<div id="trustifitdfooter"/i

/** The clearing breaks the footer is written behind. */
const LEAD = '<br style="clear: both;">'

/**
 * Where the signed content ended, for each reading of the run of blank space above the footer.
 *
 * Whether that run is the sender's own template or the gateway's padding cannot be told from the
 * bytes, so both are offered and `bh=` picks.
 */
function footerStrips(text: string): string[] {
  const found = FOOTER.exec(text)
  if (found === null || found.index <= 0) return []

  let cut = found.index
  for (;;) {
    const before = text.slice(0, cut).replace(/[ \t]+$/, "")
    if (!before.endsWith(LEAD)) break
    cut = before.length - LEAD.length
  }

  const head = text.slice(0, cut)
  const collapsed = head.replace(/\n[\r\n \t]*$/, "\n")
  return collapsed === head ? [head] : [head, collapsed]
}

/**
 * Line widths a sender's encoder may have used.
 *
 * The gateway re-encodes the whole part at its own width, so the delivered width is the gateway's
 * and says nothing about the sender's. Re-wrapping at the wrong one moves every line break after
 * the first and the reconstruction misses by whitespace alone.
 */
const WIDTHS: readonly number[] = [76, 72, 64]

/** Candidate reconstructions, cheapest first. The caller keeps whichever one hashes correctly. */
export function repairCandidates(body: string): Repair[] {
  const out: Repair[] = [{ name: "none", body }]

  // The footer sitting in the body as sent, in a 7bit, 8bit or quoted-printable part. Whatever
  // follows it — the next MIME boundary, an epilogue — is the sender's and survives the cut.
  for (const [i, head] of footerStrips(body).entries()) {
    const rest = body.slice(head.length)
    out.push({ name: named("trustifi-footer-plain", i), body: head + rest.slice(Math.max(rest.search(/\r?\n--/), 0)) })
  }

  const nl = body.includes("\r\n") ? "\r\n" : "\n"
  const edits: { delivered: string; rewrapped: string[] }[] = []
  for (const block of base64Blocks(body)) {
    const bytes = decodeBase64(block.replace(/[^A-Za-z0-9+/=]/g, ""))
    if (bytes === null) continue
    const strips = footerStrips(bytesToBinary(bytes))
    if (strips.length === 0) continue
    const widths = [...new Set([block.split("\n")[0]!.length, ...WIDTHS])]
    edits.push({
      delivered: block.split("\n").join(nl),
      rewrapped: strips.flatMap((head) => widths.map((w) => wrap(encodeBase64(binaryToBytes(head)), w, nl))),
    })
  }

  for (const [i, edit] of edits.entries()) {
    for (const [j, rewrapped] of edit.rewrapped.entries()) {
      out.push({ name: named(`trustifi-footer${edits.length > 1 ? `-${i}` : ""}`, j), body: body.replace(edit.delivered, rewrapped) })
    }
  }

  // Every part at once. A multipart/alternative message carries the footer in each alternative, and
  // a candidate that repairs one of them still fails bh=.
  if (edits.length > 1) {
    let every = body
    for (const edit of edits) every = every.replace(edit.delivered, edit.rewrapped[0]!)
    out.push({ name: "trustifi-footer-all", body: every })
  }
  return out
}

function wrap(b64: string, width: number, nl: string): string {
  const lines: string[] = []
  for (let at = 0; at < b64.length; at += width) lines.push(b64.slice(at, at + width))
  return lines.join(nl)
}

const named = (base: string, index: number): string => (index === 0 ? base : `${base}-${index}`)

const B64 = /^[A-Za-z0-9+/=]+$/

/**
 * Runs of base64 that make up one encoded part.
 *
 * Line scan rather than a regex: a nested-quantifier pattern over a multi-hundred-KB base64 block
 * recurses deeply enough to exhaust the stack. A block is lines of one width, optionally closed by
 * a shorter one — base64 pads the last line only, and dropping that line leaves the tail of a
 * stripped footer behind in the reconstruction.
 */
function base64Blocks(body: string): string[] {
  const blocks: string[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length > 1) blocks.push(run.join("\n"))
    run = []
  }

  for (const line of body.split("\n")) {
    const l = line.endsWith("\r") ? line.slice(0, -1) : line
    if (l.length === 0 || !B64.test(l)) {
      flush()
      continue
    }
    // A block opens only on a full-width line; a lone short token is not an encoded part.
    if (run.length === 0) {
      if (l.length >= 40) run.push(l)
      continue
    }
    if (l.length === run[0]!.length) run.push(l)
    else if (l.length < run[0]!.length) {
      run.push(l)
      flush()
    } else flush()
  }
  flush()
  return blocks
}

/**
 * The candidate whose canonicalised body hashes to `bh=`, or null when none does.
 *
 * A hash match IS proof the candidate is the signed body, so this is what every caller reading an
 * amount or an account number out of a message must go through first.
 */
export async function matchBody(
  bodyHash: Uint8Array,
  canonicalization: Canonicalization,
  candidates: readonly Repair[],
  engine: MailCoreCrypto,
): Promise<Repair | null> {
  for (const candidate of candidates) {
    const canonical = canonicalizeBody(candidate.body, canonicalization)
    if (equalBytes(await engine.sha256(binaryToBytes(canonical)), bodyHash)) return candidate
  }
  return null
}

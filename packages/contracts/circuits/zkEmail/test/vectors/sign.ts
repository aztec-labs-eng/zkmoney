/**
 * A DKIM signer, written independently of the verifier it is used to test.
 *
 * Independence is the point: the vectors are only worth anything if the bytes were produced by one
 * implementation of RFC 6376 and accepted by another. Where the two disagree the vector fails to
 * generate, which is louder than a circuit quietly agreeing with a broken reference.
 */

import { createHash, createSign, type KeyObject } from "node:crypto"

export type Canon = "simple" | "relaxed"

export interface Field {
  name: string
  /** The value as it appears on the wire, folding and all, without the trailing CRLF. */
  value: string
}

export interface SignOptions {
  domain: string
  selector: string
  /** Header field names in `h=` order. A name may repeat; a name absent from the message may appear. */
  h: string[]
  headerCanon: Canon
  bodyCanon: Canon
  /** Seconds. Emitted as `t=`. */
  t?: number
  /** Seconds. Emitted as `x=`. */
  x?: number
  /** Emitted as `l=`, the signed body length. */
  l?: number
}

const CRLF = (s: string) => s.replace(/\r?\n/g, "\r\n")

/** RFC 6376 3.4.3 / 3.4.4. Trailing empty lines go; the body always ends with exactly one CRLF. */
export function canonicaliseBody(body: string, mode: Canon): string {
  let s = CRLF(body)
  if (mode === "relaxed")
    s = s
      .split("\r\n")
      .map((l) => l.replace(/[ \t]+/g, " ").replace(/[ \t]+$/, ""))
      .join("\r\n")
  return s.replace(/(\r\n)+$/, "") + "\r\n"
}

export const bodyHash = (body: string, mode: Canon): string =>
  createHash("sha256").update(Buffer.from(canonicaliseBody(body, mode), "latin1")).digest("base64")

/** RFC 6376 3.4.1 / 3.4.2. `simple` signs the field verbatim; `relaxed` folds and trims it. */
export const canonicaliseField = (f: Field, mode: Canon): string =>
  mode === "relaxed"
    ? `${f.name.toLowerCase()}:${f.value.replace(/\r?\n[ \t]+/g, " ").replace(/\s+/g, " ").trim()}`
    : `${f.name}:${f.value}`

/**
 * The bytes the signer runs RSA over.
 *
 * Header fields are consumed BOTTOM-UP: a name repeated in `h=` takes the last instance in the
 * message first, and a name with no instance left contributes nothing at all — not an empty field.
 * The DKIM-Signature field itself is appended last with its `b=` value emptied.
 */
export function signedHeaderBytes(
  fields: Field[],
  h: string[],
  dkimField: string,
  mode: Canon,
): string {
  const pools = new Map<string, Field[]>()
  for (const f of fields) {
    const key = f.name.toLowerCase()
    const pool = pools.get(key)
    if (pool) pool.push(f)
    else pools.set(key, [f])
  }

  const lines: string[] = []
  for (const name of h) {
    const taken = pools.get(name.toLowerCase())?.pop()
    if (taken) lines.push(canonicaliseField(taken, mode))
  }
  lines.push(canonicaliseField({ name: "DKIM-Signature", value: dkimField }, mode))
  return lines.join("\r\n")
}

const stripB = (v: string): string => v.replace(/([;\s]b=)[^;]*/i, "$1")

export interface Signed {
  /** The DKIM-Signature field value, `b=` filled in. */
  field: string
  /** The exact RSA preimage. */
  preimage: string
  signature: Buffer
  bodyHash: string
}

/** Produce one DKIM-Signature over `fields` and `body`. */
export function sign(
  key: KeyObject,
  fields: Field[],
  body: string,
  opts: SignOptions,
): Signed {
  const bh = bodyHash(body, opts.bodyCanon)
  const tags = [
    "v=1",
    "a=rsa-sha256",
    `c=${opts.headerCanon}/${opts.bodyCanon}`,
    `d=${opts.domain}`,
    `s=${opts.selector}`,
    ...(opts.t === undefined ? [] : [`t=${opts.t}`]),
    ...(opts.x === undefined ? [] : [`x=${opts.x}`]),
    ...(opts.l === undefined ? [] : [`l=${opts.l}`]),
    `h=${opts.h.join(":")}`,
    `bh=${bh}`,
    "b=",
  ]
  const unsigned = ` ${tags.join("; ")}`
  const preimage = signedHeaderBytes(fields, opts.h, stripB(unsigned), opts.headerCanon)
  const signature = createSign("RSA-SHA256").update(Buffer.from(preimage, "latin1")).sign(key)
  return {
    field: unsigned.replace(/b=$/, `b=${signature.toString("base64")}`),
    preimage,
    signature,
    bodyHash: bh,
  }
}

/** Serialise a message to the bytes a mailbox would hold. */
export const assemble = (fields: Field[], body: string): Buffer =>
  Buffer.from(
    `${fields.map((f) => `${f.name}:${f.value}`).join("\r\n")}\r\n\r\n${CRLF(body)}`,
    "latin1",
  )

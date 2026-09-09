/**
 * Turn the vector corpus into Noir fixtures for the `invoice_dkim` lib crate.
 *
 * The RSA preimage is rebuilt here from the delivered message rather than copied out of the
 * vector, and checked byte for byte against the one the independent signer recorded. That check is
 * the point: bottom-up header consumption and emptying `b=` on the signature being verified are
 * both properties of this builder, and a vector rejects it silently otherwise.
 *
 * Run: pnpm dlx tsx test/vectors/noirFixtures.ts
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { canonicaliseBody, type Canon } from "./sign.js"
import { createHash } from "node:crypto"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = join(HERE, "out")
const FIXTURES = join(HERE, "../../../libs/dkim/src/vectors.nr")

/** Fixed so the fixtures never depend on the wall clock. After the corpus `t=` and every `x=`. */
const NOW = 1780000000

interface Vector {
  name: string
  fromDomain: string
  message: string
  signatures: {
    index: number
    signingDomain: string
    headerCanon: Canon
    bodyCanon: Canon
    signedHeaders: string
    signatureLimbs: string[]
    bodyHash: string
  }[]
  publicKey: { modulusLimbs: string[]; redcLimbs: string[] }
  oracle: { ok: boolean; reason: string }
}

const latin1 = (b64: string) => Buffer.from(b64, "base64").toString("latin1")

interface Field {
  name: string
  /** The field as it appears, folding and all. `simple` canonicalisation signs exactly this. */
  raw: string
  /** Value only, continuations joined. What `relaxed` works from. */
  value: string
}

function fields(block: string): Field[] {
  const out: Field[] = []
  for (const field of block.split(/\r?\n(?![ \t])/)) {
    const colon = field.indexOf(":")
    if (colon < 0) continue
    out.push({
      name: field.slice(0, colon),
      raw: field,
      value: field.slice(colon + 1).replace(/\r?\n[ \t]+/g, " "),
    })
  }
  return out
}

const canon = (f: Field, mode: Canon): string =>
  mode === "relaxed" ? `${f.name.toLowerCase()}:${f.value.replace(/\s+/g, " ").trim()}` : f.raw

const stripB = (text: string): string => text.replace(/([;\s]b=)[^;]*/i, "$1")

const tag = (sig: string, name: string): string =>
  (sig.match(new RegExp(`(?:^|[;\\s])${name}=([^;]*)`, "i"))?.[1] ?? "").replace(/\s+/g, "")

/**
 * The bytes the signer ran RSA over, for the signature at `index`.
 *
 * Fields are consumed BOTTOM-UP, so a name repeated in `h=` takes the last instance in the message
 * first and a name with no instance left contributes nothing at all. The DKIM-Signature appended
 * last is the one being verified, not the first one in the message.
 */
function preimage(block: string, index: number): string {
  const all = fields(block)
  const dkim = all.filter((f) => f.name.toLowerCase() === "dkim-signature")[index]
  const mode: Canon =
    (tag(dkim.value, "c") || "simple/simple").split("/")[0] === "relaxed" ? "relaxed" : "simple"
  const h = tag(dkim.value, "h").split(":").filter(Boolean)

  const pools = new Map<string, Field[]>()
  for (const f of all) {
    const key = f.name.toLowerCase()
    const pool = pools.get(key)
    if (pool) pool.push(f)
    else pools.set(key, [f])
  }

  const lines: string[] = []
  for (const name of h) {
    const taken = pools.get(name.toLowerCase())?.pop()
    if (taken) lines.push(canon(taken, mode))
  }
  lines.push(canon({ name: dkim.name, raw: stripB(dkim.raw), value: stripB(dkim.value) }, mode))
  return lines.join("\r\n")
}

interface Sequence {
  index: number
  length: number
}

/** Locate the pointers `verify_dkim` takes, in the preimage it will hash. */
function pointers(pre: string): {
  dkimField: Sequence
  fromField: Sequence
  bodyHashIndex: number
  sdid: Sequence
  fromDomain: Sequence
  expiry: number
} {
  const dkimStart = pre.lastIndexOf("dkim-signature:")
  if (dkimStart < 0)
    throw new Error("no lowercase dkim-signature field: header canon is not relaxed")
  const dkimField = { index: dkimStart, length: pre.length - dkimStart }

  const fromStart = pre.startsWith("from:") ? 0 : pre.indexOf("\r\nfrom:") + 2
  if (fromStart < 2 && !pre.startsWith("from:")) throw new Error("no From field in the preimage")
  const fromEnd = pre.indexOf("\r\n", fromStart)
  const fromField = { index: fromStart, length: (fromEnd < 0 ? pre.length : fromEnd) - fromStart }

  const field = pre.slice(dkimField.index, dkimField.index + dkimField.length)
  const bodyHashIndex = dkimField.index + field.indexOf("; bh=") + 5

  const d = field.match(/[;\s]d=/)
  if (!d) throw new Error("no d= tag in the DKIM-Signature field")
  const dValue = d.index! + d[0].length
  const dEnd = field.slice(dValue).search(/[;\s]/)
  const sdid = {
    index: dkimField.index + dValue,
    length: dEnd < 0 ? field.length - dValue : dEnd,
  }

  const from = pre.slice(fromField.index, fromField.index + fromField.length)
  const atSign = from.indexOf("@")
  const close = from.indexOf(">", atSign)
  const fromDomain = {
    index: fromField.index + atSign + 1,
    length: (close < 0 ? from.length : close) - atSign - 1,
  }

  const x = tag(field, "x")
  return { dkimField, fromField, bodyHashIndex, sdid, fromDomain, expiry: Number(x) || 0 }
}

/** The signature the oracle would land on: the first that is neither limited, expired, nor stale. */
function chosen(v: Vector, body: string): number {
  for (const [i, s] of v.signatures.entries()) {
    const field = latin1(s.signedHeaders)
    const dkim = field.slice(field.lastIndexOf("dkim-signature:"))
    if (tag(dkim, "l")) continue
    const x = Number(tag(dkim, "x")) || 0
    if (x !== 0 && x < NOW) continue
    const bh = createHash("sha256")
      .update(Buffer.from(canonicaliseBody(body, s.bodyCanon), "latin1"))
      .digest("base64")
    if (bh !== s.bodyHash) continue
    return i
  }
  return v.signatures.length - 1
}

const ident = (name: string) => name.replace(/-/g, "_")
const bytes = (s: string) => [...s].map((c) => c.charCodeAt(0))

const array = (values: (string | number)[]) => `[${values.join(", ")}]`

function emit(v: Vector): string {
  const raw = latin1(v.message)
  const at = raw.match(/\r?\n\r?\n/)
  if (!at) throw new Error(`${v.name}: no header/body split`)
  const block = raw.slice(0, at.index)
  const body = raw.slice(at.index! + at[0].length)

  const index = chosen(v, body)
  const record = v.signatures[index]
  const pre = preimage(block, index)

  const expected = latin1(record.signedHeaders)
  if (pre !== expected)
    throw new Error(
      `${v.name}[${index}]: rebuilt preimage differs from the signer's\n  got  ${JSON.stringify(pre)}\n  want ${JSON.stringify(expected)}`,
    )

  const p = pointers(pre)
  const domain = pre.slice(p.sdid.index, p.sdid.index + p.sdid.length)
  if (domain !== record.signingDomain)
    throw new Error(`${v.name}: sdid ${domain} != ${record.signingDomain}`)
  const payee = pre.slice(p.fromDomain.index, p.fromDomain.index + p.fromDomain.length)
  if (payee.toLowerCase() !== v.fromDomain)
    throw new Error(`${v.name}: From domain ${payee} != ${v.fromDomain}`)

  const name = ident(v.name)
  const bh = [...Buffer.from(record.bodyHash, "base64")]
  const seq = (s: Sequence) => `Sequence { index: ${s.index}, length: ${s.length} }`

  return [
    `/// ${v.name}: signature ${index}, ${pre.length} preimage bytes. Oracle: ${v.oracle.ok ? "pass" : "FAIL"} "${v.oracle.reason}".`,
    `pub fn ${name}() -> DkimWitness {`,
    `    DkimWitness {`,
    `        header: BoundedVec::from_array(${array(bytes(pre))}),`,
    `        signature: ${array(record.signatureLimbs)},`,
    `        pubkey: RSAPubkey::new(MODULUS, REDC),`,
    `        dkim_field: ${seq(p.dkimField)},`,
    `        from_field: ${seq(p.fromField)},`,
    `        body_hash_index: ${p.bodyHashIndex},`,
    `        sdid: ${seq(p.sdid)},`,
    `        from_domain: ${seq(p.fromDomain)},`,
    `        expiry: ${p.expiry},`,
    `    }`,
    `}`,
    ``,
    `pub global ${name.toUpperCase()}_BODY_HASH: [u8; 32] = ${array(bh)};`,
  ].join("\n")
}

function main(): void {
  const names: string[] = JSON.parse(readFileSync(join(OUT, "index.json"), "utf8")).map(
    (e: { name: string }) => e.name,
  )
  const vectors: Vector[] = names.map((n) =>
    JSON.parse(readFileSync(join(OUT, `${n}.json`), "utf8")),
  )

  const key = vectors[0].publicKey
  for (const v of vectors)
    if (v.publicKey.modulusLimbs.join() !== key.modulusLimbs.join())
      throw new Error(`${v.name}: corpus is no longer signed by one key`)

  const body = [
    `//! DKIM witnesses built from the vector corpus. Generated by`,
    `//! \`circuits/zkEmail/test/vectors/noirFixtures.ts\`; edit that, never this.`,
    ``,
    `use crate::DkimWitness;`,
    `use zkemail::{dkim::RSAPubkey, Sequence};`,
    ``,
    `/// Wall clock the freshness tests run at. After the corpus \`t=\` and after every \`x=\`.`,
    `pub global NOW: u64 = ${NOW};`,
    ``,
    `pub global MODULUS: [Field; 18] = ${array(key.modulusLimbs)};`,
    `pub global REDC: [Field; 18] = ${array(key.redcLimbs)};`,
    ``,
    ...vectors.flatMap((v) => [emit(v), ``]),
  ].join("\n")

  mkdirSync(dirname(FIXTURES), { recursive: true })
  writeFileSync(FIXTURES, body)
  for (const v of vectors) console.log(`${v.name.padEnd(28)} ok`)
  console.log(`\nwrote ${FIXTURES}`)
}

main()

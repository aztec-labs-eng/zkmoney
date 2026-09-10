/**
 * Build the vector corpus and stamp each entry with the verdict the reference verifier gives it.
 *
 * The reference is run unmodified: `verify()` fetches the signer's key over DNS, so `fetch` is
 * stubbed to answer with the local test key and nothing else changes. A vector whose recorded
 * verdict disagrees with the one the case declares is a generation failure, not an output — so the
 * corpus cannot drift away from the reference without someone noticing.
 *
 * Run: pnpm dlx tsx test/vectors/generate.ts
 */

import { createPublicKey, createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { classify, decimal, reference } from "../../../../../backend/invoice-scanner/src/mailcore/classify.js"
import { textParts } from "../../../../../mail-core/src/node.ts"
import { verify } from "../../../../../backend/invoice-scanner/src/mailcore/dkim.js"
import { CASES, type Case } from "./corpus.js"
import { assemble, canonicaliseBody, sign, type Field } from "./sign.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = join(HERE, "out")
const KEY_PATH = join(HERE, "testKey.INSECURE.pem")

/** 18 limbs of 120 bits, little-endian. The width the vendored RSA verifier reads. */
const LIMBS = 18
const LIMB_BITS = 120n

/**
 * Barrett parameter for noir-bignum v0.10.0: floor(2^(2*MOD_BITS + 6) / modulus). The overflow term
 * moved from 4 to 6 between v0.6.0 and v0.10.0, and a stale one makes the multiply unsatisfiable
 * rather than merely wrong.
 */
const BARRETT_OVERFLOW_BITS = 6n

const toLimbs = (n: bigint): string[] => {
  const mask = (1n << LIMB_BITS) - 1n
  return Array.from({ length: LIMBS }, (_, i) => `0x${((n >> (LIMB_BITS * BigInt(i))) & mask).toString(16)}`)
}

const modulusOf = (key: KeyObject): bigint => {
  const jwk = key.export({ format: "jwk" }) as { n: string }
  return BigInt(`0x${Buffer.from(jwk.n, "base64url").toString("hex")}`)
}

/**
 * A fixed key, generated once and reused, so the committed vectors are byte-stable.
 *
 * It is committed on purpose and is worthless: it signs synthetic mail for tests and is published
 * to nothing. Never point it at a real domain.
 */
function testKey(): { priv: KeyObject; pub: KeyObject } {
  if (!existsSync(KEY_PATH)) {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    writeFileSync(KEY_PATH, privateKey.export({ type: "pkcs8", format: "pem" }) as string)
  }
  const priv = createPrivateKey(readFileSync(KEY_PATH, "utf8"))
  return { priv, pub: createPublicKey(priv) }
}

/**
 * Answer the reference's DoH lookup with the test key, and nothing else.
 *
 * Any selector the corpus did not publish resolves to no key, which is what "selector not in DNS"
 * is supposed to mean.
 */
function stubDns(published: Map<string, string>): void {
  globalThis.fetch = (async (input: string | URL) => {
    const name = new URL(String(input)).searchParams.get("name") ?? ""
    const p = published.get(name)
    return {
      ok: true,
      json: async () => ({ Answer: p ? [{ data: `"v=DKIM1; k=rsa; p=${p}"` }] : [] }),
    }
  }) as typeof fetch

  // The reference times its DNS call out; nothing here is slow enough to matter, but the signal
  // has to exist.
  if (!AbortSignal.timeout) throw new Error("AbortSignal.timeout is required")
}

interface SignatureRecord {
  index: number
  signingDomain: string
  selector: string
  headerCanon: string
  bodyCanon: string
  /** The exact RSA preimage, base64 of the latin1 bytes. */
  signedHeaders: string
  signature: string
  signatureLimbs: string[]
  bodyHash: string
  canonicalBody: string
}

/**
 * The scan window the circuit reads: the first text part of the canonicalised signed body.
 *
 * `mail-core`'s `textParts` cuts it, which is the same function `invoice-prover`'s witness builder
 * uses, so the recorded expectations and the built witness index the same bytes.
 */
function scanWindow(c: Case, record: SignatureRecord): string {
  const headers = c.fields.map((f) => `${f.name}:${f.value}`).join("\r\n")
  const body = Buffer.from(record.canonicalBody, "base64").toString("latin1")
  return textParts({ headers, body }).parts[0] ?? ""
}

async function buildVector(c: Case, priv: KeyObject, pub: KeyObject) {
  const dkimFields: Field[] = []
  const records: SignatureRecord[] = []

  for (const [index, opts] of c.signatures.entries()) {
    const signed = sign(priv, c.fields, opts.overBody ?? c.body, opts)
    dkimFields.push({ name: "DKIM-Signature", value: signed.field })
    records.push({
      index,
      signingDomain: opts.domain,
      selector: opts.selector,
      headerCanon: opts.headerCanon,
      bodyCanon: opts.bodyCanon,
      signedHeaders: Buffer.from(signed.preimage, "latin1").toString("base64"),
      signature: signed.signature.toString("base64"),
      signatureLimbs: toLimbs(BigInt(`0x${signed.signature.toString("hex")}`)),
      bodyHash: signed.bodyHash,
      canonicalBody: Buffer.from(
        canonicaliseBody(opts.overBody ?? c.body, opts.bodyCanon),
        "latin1",
      ).toString("base64"),
    })
  }

  const raw = assemble([...dkimFields, ...c.fields], c.body)
  const verdict = await verify(new Uint8Array(raw), c.fromDomain)
  if (!verdict) throw new Error(`${c.name}: reference found no signature`)
  if (verdict.ok !== c.expect.ok || verdict.reason !== c.expect.reason)
    throw new Error(
      `${c.name}: reference says ${verdict.ok} "${verdict.reason}", case declares ${c.expect.ok} "${c.expect.reason}"`,
    )

  const n = modulusOf(pub)
  // What `part` and `decode` hand the classifier, over the bytes the signature covers. The whole
  // body is not it: an offset into the delimiters and the part headers is an offset into a window
  // the circuit never scans.
  const window = scanWindow(c, records[0]!)
  const pick = classify(window)

  return {
    name: c.name,
    pins: c.pins,
    fromDomain: c.fromDomain,
    /** The delivered bytes, base64 of latin1. */
    message: raw.toString("base64"),
    signatures: records,
    publicKey: {
      e: 65537,
      modulusLimbs: toLimbs(n),
      redcLimbs: toLimbs((1n << (2n * 2048n + BARRETT_OVERFLOW_BITS)) / n),
      spki: (pub.export({ type: "spki", format: "der" }) as Buffer).toString("base64"),
    },
    /** The reference's verdict, verbatim. A circuit that disagrees fails a test. */
    oracle: verdict,
    classify: pick
      ? {
          amount: decimal(pick.cents),
          minorUnits: pick.cents.toString(),
          currency: pick.currency,
          margin: pick.margin,
          candidates: pick.candidates,
          reference: reference(window),
        }
      : null,
  }
}

async function main(): Promise<void> {
  const { priv, pub } = testKey()
  const spki = (pub.export({ type: "spki", format: "der" }) as Buffer).toString("base64")

  const published = new Map<string, string>()
  for (const c of CASES)
    for (const s of c.signatures) published.set(`${s.selector}._domainkey.${s.domain}`, spki)
  stubDns(published)

  mkdirSync(OUT, { recursive: true })
  const index: { name: string; pins: string; ok: boolean; reason: string }[] = []

  for (const c of CASES) {
    const vector = await buildVector(c, priv, pub)
    writeFileSync(join(OUT, `${c.name}.json`), `${JSON.stringify(vector, null, 2)}\n`)
    index.push({ name: c.name, pins: c.pins, ok: vector.oracle.ok, reason: vector.oracle.reason })
    const money = vector.classify ? ` ${vector.classify.currency} ${vector.classify.amount}` : ""
    console.log(`${c.name.padEnd(28)} ${vector.oracle.ok ? "pass" : "FAIL"}  ${vector.oracle.reason}${money}`)
  }

  writeFileSync(join(OUT, "index.json"), `${JSON.stringify(index, null, 2)}\n`)
}

await main()

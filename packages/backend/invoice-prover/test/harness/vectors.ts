/**
 * The committed vector corpus, read where it lives.
 *
 * `packages/contracts/circuits/zkEmail/test/vectors/out/` holds ten synthetic messages signed by an
 * independent RFC 6376 signer and stamped with the reference verifier's verdict verbatim. They are
 * the ground truth these suites check the prover against: bytes one implementation produced and a
 * different implementation accepted. Nothing here is real mail.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))

export const VECTOR_DIR = resolve(HERE, "../../../../contracts/circuits/zkEmail/test/vectors/out")

export interface VectorSignature {
  index: number
  signingDomain: string
  selector: string
  headerCanon: "simple" | "relaxed"
  bodyCanon: "simple" | "relaxed"
  /** The exact RSA preimage, base64 of the latin1 bytes. */
  signedHeaders: string
  signature: string
  signatureLimbs: string[]
  bodyHash: string
  canonicalBody: string
}

export interface Vector {
  name: string
  pins: string
  fromDomain: string
  /** The delivered bytes, base64 of latin1. */
  message: string
  signatures: VectorSignature[]
  publicKey: { e: number; modulusLimbs: string[]; redcLimbs: string[]; spki: string }
  oracle: { ok: boolean; reason: string; aligned: boolean; signingDomain: string; selector: string }
  classify: {
    amount: string
    minorUnits: string
    currency: string
    margin: number
    candidates: number
    reference: string | null
  } | null
}

interface IndexEntry {
  name: string
  pins: string
  ok: boolean
  reason: string
}

const read = <T>(file: string): T =>
  JSON.parse(readFileSync(resolve(VECTOR_DIR, file), "utf8")) as T

export const vectorIndex = (): IndexEntry[] => read<IndexEntry[]>("index.json")

export const vector = (name: string): Vector => read<Vector>(`${name}.json`)

export const allVectors = (): Vector[] => vectorIndex().map((e) => vector(e.name))

export const messageBytes = (v: Vector): Buffer => Buffer.from(v.message, "base64")

/** The raw header block, exactly as the assembler must be handed it: folded, not unfolded. */
export const headerBlock = (v: Vector): string =>
  messageBytes(v)
    .toString("latin1")
    .split(/\r?\n\r?\n/)[0]!

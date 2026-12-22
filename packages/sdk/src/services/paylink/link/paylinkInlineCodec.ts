import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer } from "buffer"
import type { PaylinkParams } from "../PaylinkService.js"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { base64UrlToBytes, bytesToBase64Url, LINK_SEED_BYTES } from "./linkLocator.js"

const FORMAT = 2

const KEY_FORMAT = 1
const KEY_TYPE = 2
const KEY_SECRET = 3
const KEY_CLASS_ID = 4
const KEY_CHAIN_ID = 5
const KEY_ESCROW_TAG_SECRET = 6
const KEY_FALLBACK_KEY_HASH = 7
const KEY_ROLLUP_VERSION = 8
const KEY_SEED = 9
const KEY_TERMS = 10

const TYPE_TO_INT: Record<string, number> = {
  paylinkDirect: 0,
  paylinkEmail: 1,
}
const INT_TO_TYPE = ["paylinkDirect", "paylinkEmail"]

const MAX_FRAGMENT_BYTES = 256
const FIELD_BYTES = 32
const POINT_BYTES = FIELD_BYTES * 2

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
}

function paylinkMap(params: Omit<PaylinkParams, "secret" | "seed">): Map<number, unknown> {
  const typeInt = TYPE_TO_INT[params.paylinkType]
  if (typeInt === undefined) throw new Error(`Unknown paylink type: ${params.paylinkType}`)
  if (!isPositiveInt(params.chainId)) throw new Error("invalid chain id")
  if (!isPositiveInt(params.rollupVersion)) throw new Error("invalid rollup version")

  const m = new Map<number, unknown>()
  m.set(KEY_FORMAT, FORMAT)
  m.set(KEY_TYPE, typeInt)
  m.set(KEY_CLASS_ID, params.classId.toBuffer())
  m.set(KEY_CHAIN_ID, params.chainId)
  m.set(KEY_FALLBACK_KEY_HASH, params.fallbackKeyHash.toBuffer())
  m.set(KEY_ROLLUP_VERSION, params.rollupVersion)
  if (params.escrowTagSecret) m.set(KEY_ESCROW_TAG_SECRET, params.escrowTagSecret.toBuffer())
  if (params.terms) m.set(KEY_TERMS, params.terms.toBuffer())
  return m
}

export function encodePaylinkInline(params: PaylinkParams): string {
  const m = paylinkMap(params)
  m.set(KEY_SECRET, params.secret.toBuffer())
  if (params.seed) m.set(KEY_SEED, params.seed)
  return bytesToBase64Url(cborEncode(m))
}

export function encodePaylinkLocatorPayload(
  params: Omit<PaylinkParams, "secret" | "seed">,
): Uint8Array {
  return new Uint8Array(cborEncode(paylinkMap(params)))
}

export function decodePaylinkInline(fragment: string): PaylinkParams {
  try {
    const raw = Buffer.from(base64UrlToBytes(fragment))
    if (raw.length === 0 || raw.length > MAX_FRAGMENT_BYTES) throw new Error("size")
    const m = decodeMap(raw)
    const seed = m.has(KEY_SEED) ? readSeed(m) : undefined
    return { ...readPaylinkMap(m), secret: readField(m, KEY_SECRET), ...(seed ? { seed } : {}) }
  } catch {
    throw new Error("Invalid paylink link")
  }
}

export function decodePaylinkLocatorPayload(
  bytes: Uint8Array,
  secret: Fr,
  seed: Uint8Array,
): PaylinkParams {
  try {
    if (bytes.length === 0 || bytes.length > MAX_FRAGMENT_BYTES) throw new Error("size")
    const m = decodeMap(bytes)
    if (m.has(KEY_SECRET) || m.has(KEY_SEED)) throw new Error("secret")
    if (!m.has(KEY_TERMS)) throw new Error("terms")
    return { ...readPaylinkMap(m), secret, seed }
  } catch {
    throw new Error("Invalid paylink link")
  }
}

function decodeMap(raw: Uint8Array): Map<number, unknown> {
  const m = cborDecode(raw)
  if (!(m instanceof Map)) throw new Error("shape")
  if (m.get(KEY_FORMAT) !== FORMAT) throw new Error("format")
  return m
}

function readPaylinkMap(m: Map<number, unknown>): Omit<PaylinkParams, "secret" | "seed"> {
  const typeInt = m.get(KEY_TYPE)
  const paylinkType = typeof typeInt === "number" ? INT_TO_TYPE[typeInt] : undefined
  if (!paylinkType) throw new Error("type")

  const chainId = m.get(KEY_CHAIN_ID)
  if (!isPositiveInt(chainId)) throw new Error("chainId")
  const rollupVersion = m.get(KEY_ROLLUP_VERSION)
  if (!isPositiveInt(rollupVersion)) throw new Error("rollupVersion")

  const escrowTagSecret = m.has(KEY_ESCROW_TAG_SECRET)
    ? readPoint(m, KEY_ESCROW_TAG_SECRET)
    : undefined

  return {
    paylinkType,
    classId: readField(m, KEY_CLASS_ID),
    chainId,
    fallbackKeyHash: readField(m, KEY_FALLBACK_KEY_HASH),
    rollupVersion,
    escrowTagSecret,
    ...(m.has(KEY_TERMS) ? { terms: readField(m, KEY_TERMS) } : {}),
  }
}

function readSeed(m: Map<number, unknown>): Uint8Array {
  const v = m.get(KEY_SEED)
  if (!(v instanceof Uint8Array) || v.length !== LINK_SEED_BYTES) throw new Error("seed")
  return new Uint8Array(v)
}

function readField(m: Map<number, unknown>, key: number): Fr {
  const v = m.get(key)
  if (!(v instanceof Uint8Array) || v.length !== FIELD_BYTES) throw new Error("field")
  return Fr.fromBuffer(Buffer.from(v))
}

function readPoint(m: Map<number, unknown>, key: number): Point {
  const v = m.get(key)
  if (!(v instanceof Uint8Array) || v.length !== POINT_BYTES) throw new Error("point")
  return Point.fromBuffer(Buffer.from(v))
}

export const LINK_CLASS_REFUSAL = "This link was made with another version of the app"

export function assertLinkClass(
  params: Pick<PaylinkParams, "classId">,
  instance: { currentContractClassId: Fr },
): void {
  if (!instance.currentContractClassId.equals(params.classId)) {
    throw new Error(LINK_CLASS_REFUSAL)
  }
}

export type LinkChain = Pick<PaylinkParams, "chainId" | "rollupVersion">

export function assertLinkChain(params: LinkChain, chain: LinkChain): void {
  if (params.chainId !== chain.chainId) {
    throw new Error("This link is for a different network")
  }
  if (params.rollupVersion !== chain.rollupVersion) {
    throw new Error("This link is for another deployment of this network")
  }
}

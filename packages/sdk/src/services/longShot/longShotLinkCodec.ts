// A Long shot link as plaintext CBOR in the URL fragment, the doubler codec's layout under Long shot's own link kind:
// an integer-keyed map, raw-byte fields, base64url, a fail-closed decode behind a size cap. The kind key keeps a Long
// shot packet from ever decoding as a doubler or paylink packet, and the other way round.

import { decode as cborDecode, encode as cborEncode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import {
  base64UrlToBytes,
  bytesToBase64Url,
  LINK_SEED_BYTES,
  LinkKind,
} from "../paylink/link/linkLocator.js"
import type { LongShotLink } from "./types.js"

// Bump when the layout changes; decode refuses any other value. An optional key is no such change.
const FORMAT = 1

const KEY_FORMAT = 1
const KEY_KIND = 2
const KEY_SECRET = 3
const KEY_CLASS_ID = 4
const KEY_CHAIN_ID = 5
const KEY_ROLLUP_VERSION = 8
const KEY_SEED = 9

const MAX_FRAGMENT_BYTES = 256
const FIELD_BYTES = 32

/** What a short link's locator payload holds: the link without its secret, which the seed gives. */
export type LongShotLocatorPayload = Omit<LongShotLink, "secret" | "seed">

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
}

function longShotMap(link: LongShotLocatorPayload): Map<number, unknown> {
  if (!isPositiveInt(link.chainId))
    throw new WalletError("longShot.invalidLink", "invalid chain id")
  if (!isPositiveInt(link.rollupVersion))
    throw new WalletError("longShot.invalidLink", "invalid rollup version")
  return new Map<number, unknown>([
    [KEY_FORMAT, FORMAT],
    [KEY_KIND, LinkKind.LongShot],
    [KEY_CLASS_ID, link.classId.toBuffer()],
    [KEY_CHAIN_ID, link.chainId],
    [KEY_ROLLUP_VERSION, link.rollupVersion],
  ])
}

/** The full link's fragment: base64url CBOR with the secret, and the seed when it has one. */
export function encodeLongShotInline(link: LongShotLink): string {
  const m = longShotMap(link)
  m.set(KEY_SECRET, link.secret.toBuffer())
  if (link.seed) m.set(KEY_SEED, link.seed)
  return bytesToBase64Url(cborEncode(m))
}

export function encodeLongShotLocatorPayload(link: LongShotLocatorPayload): Uint8Array {
  return new Uint8Array(cborEncode(longShotMap(link)))
}

/** A full link's fragment back into the link. Any malformed or oversized input throws one error. */
export function decodeLongShotInline(fragment: string): LongShotLink {
  try {
    const raw = base64UrlToBytes(fragment)
    if (raw.length === 0 || raw.length > MAX_FRAGMENT_BYTES)
      throw new WalletError("longShot.invalidLink", "size")
    const m = decodeMap(raw)
    const seed = m.has(KEY_SEED) ? readSeed(m) : undefined
    return { ...readMap(m), secret: readField(m, KEY_SECRET), ...(seed ? { seed } : {}) }
  } catch {
    throw new WalletError("longShot.invalidLink")
  }
}

/** A locator payload back into the link, given the secret and seed it was found by. */
export function decodeLongShotLocatorPayload(
  bytes: Uint8Array,
  secret: Fr,
  seed: Uint8Array,
): LongShotLink {
  try {
    if (bytes.length === 0 || bytes.length > MAX_FRAGMENT_BYTES)
      throw new WalletError("longShot.invalidLink", "size")
    const m = decodeMap(bytes)
    if (m.has(KEY_SECRET) || m.has(KEY_SEED))
      throw new WalletError("longShot.invalidLink", "secret")
    return { ...readMap(m), secret, seed }
  } catch {
    throw new WalletError("longShot.invalidLink")
  }
}

function decodeMap(raw: Uint8Array): Map<number, unknown> {
  const m = cborDecode(Buffer.from(raw))
  if (!(m instanceof Map)) throw new WalletError("longShot.invalidLink", "shape")
  if (m.get(KEY_FORMAT) !== FORMAT) throw new WalletError("longShot.invalidLink", "format")
  if (m.get(KEY_KIND) !== LinkKind.LongShot) throw new WalletError("longShot.invalidLink", "kind")
  return m
}

function readMap(m: Map<number, unknown>): LongShotLocatorPayload {
  const chainId = m.get(KEY_CHAIN_ID)
  if (!isPositiveInt(chainId)) throw new WalletError("longShot.invalidLink", "chainId")
  const rollupVersion = m.get(KEY_ROLLUP_VERSION)
  if (!isPositiveInt(rollupVersion)) throw new WalletError("longShot.invalidLink", "rollupVersion")
  return { classId: readField(m, KEY_CLASS_ID), chainId, rollupVersion }
}

function readSeed(m: Map<number, unknown>): Uint8Array {
  const v = m.get(KEY_SEED)
  if (!(v instanceof Uint8Array) || v.length !== LINK_SEED_BYTES)
    throw new WalletError("longShot.invalidLink", "seed")
  return new Uint8Array(v)
}

function readField(m: Map<number, unknown>, key: number): Fr {
  const v = m.get(key)
  if (!(v instanceof Uint8Array) || v.length !== FIELD_BYTES)
    throw new WalletError("longShot.invalidLink", "field")
  return Fr.fromBuffer(Buffer.from(v))
}

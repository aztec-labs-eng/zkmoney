/**
 * A hot potato link as plaintext CBOR in the URL fragment, in the doubler link's layout under LinkKind.HotPotato, so a
 * hot potato link and a doubler link never decode as each other. The short link is the shared link locator's.
 */
import { decode as cborDecode, encode as cborEncode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractService } from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import {
  base64UrlToBytes,
  bytesToBase64Url,
  findLinkPayloads,
  LINK_SEED_BYTES,
  LinkKind,
  linkSecret,
} from "../paylink/link/linkLocator.js"
import type { HotPotatoLink } from "./types.js"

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
export type HotPotatoLocatorPayload = Omit<HotPotatoLink, "secret" | "seed">

function invalid(detail?: string): WalletError {
  return new WalletError("hotPotato.invalidLink", detail)
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
}

function potatoMap(link: HotPotatoLocatorPayload): Map<number, unknown> {
  if (!isPositiveInt(link.chainId)) throw invalid("invalid chain id")
  if (!isPositiveInt(link.rollupVersion)) throw invalid("invalid rollup version")
  return new Map<number, unknown>([
    [KEY_FORMAT, FORMAT],
    [KEY_KIND, LinkKind.HotPotato],
    [KEY_CLASS_ID, link.classId.toBuffer()],
    [KEY_CHAIN_ID, link.chainId],
    [KEY_ROLLUP_VERSION, link.rollupVersion],
  ])
}

/** The full link's fragment: base64url CBOR with the secret, and the seed when it has one. */
export function encodeHotPotatoInline(link: HotPotatoLink): string {
  const m = potatoMap(link)
  m.set(KEY_SECRET, link.secret.toBuffer())
  if (link.seed) m.set(KEY_SEED, link.seed)
  return bytesToBase64Url(cborEncode(m))
}

export function encodeHotPotatoLocatorPayload(link: HotPotatoLocatorPayload): Uint8Array {
  return new Uint8Array(cborEncode(potatoMap(link)))
}

/** A full link's fragment back into the link. Any malformed input, a doubler link's included, throws one error. */
export function decodeHotPotatoInline(fragment: string): HotPotatoLink {
  try {
    const raw = base64UrlToBytes(fragment)
    if (raw.length === 0 || raw.length > MAX_FRAGMENT_BYTES) throw invalid("size")
    const m = decodeMap(raw)
    const seed = m.has(KEY_SEED) ? readSeed(m) : undefined
    return { ...readPotatoMap(m), secret: readField(m, KEY_SECRET), ...(seed ? { seed } : {}) }
  } catch {
    throw invalid()
  }
}

/** A locator payload back into the link, given the secret and seed it was found by. */
export function decodeHotPotatoLocatorPayload(
  bytes: Uint8Array,
  secret: Fr,
  seed: Uint8Array,
): HotPotatoLink {
  try {
    if (bytes.length === 0 || bytes.length > MAX_FRAGMENT_BYTES) throw invalid("size")
    const m = decodeMap(bytes)
    if (m.has(KEY_SECRET) || m.has(KEY_SEED)) throw invalid("secret")
    return { ...readPotatoMap(m), secret, seed }
  } catch {
    throw invalid()
  }
}

/** The full link of a game its creator kept the seed and locator payload of: no chain lookup. */
export async function hotPotatoLinkOfSeed(
  seed: Uint8Array,
  locator: HotPotatoLocatorPayload,
): Promise<HotPotatoLink> {
  return { secret: await linkSecret(LinkKind.HotPotato, seed), ...locator, seed }
}

/**
 * The link a short hot potato link's seed stands for: the oldest payload under its tag that the link's key signed.
 * Undefined until the announcing tx lands.
 */
export async function resolveShortHotPotato(
  deps: {
    node: Pick<AztecNode, "getPrivateLogsByTags">
    contractService: Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">
  },
  seed: Uint8Array,
): Promise<HotPotatoLink | undefined> {
  const secret = await linkSecret(LinkKind.HotPotato, seed)
  for (const found of await findLinkPayloads(
    deps.node,
    deps.contractService,
    LinkKind.HotPotato,
    seed,
  )) {
    try {
      return decodeHotPotatoLocatorPayload(found.bytes, secret, seed)
    } catch {
      continue
    }
  }
  return undefined
}

function decodeMap(raw: Uint8Array): Map<number, unknown> {
  const m: unknown = cborDecode(Buffer.from(raw))
  if (!(m instanceof Map)) throw invalid("shape")
  if (m.get(KEY_FORMAT) !== FORMAT) throw invalid("format")
  if (m.get(KEY_KIND) !== LinkKind.HotPotato) throw invalid("kind")
  return m as Map<number, unknown>
}

function readPotatoMap(m: Map<number, unknown>): HotPotatoLocatorPayload {
  const chainId = m.get(KEY_CHAIN_ID)
  if (!isPositiveInt(chainId)) throw invalid("chainId")
  const rollupVersion = m.get(KEY_ROLLUP_VERSION)
  if (!isPositiveInt(rollupVersion)) throw invalid("rollupVersion")
  return { classId: readField(m, KEY_CLASS_ID), chainId, rollupVersion }
}

function readSeed(m: Map<number, unknown>): Uint8Array {
  const v = m.get(KEY_SEED)
  if (!(v instanceof Uint8Array) || v.length !== LINK_SEED_BYTES) throw invalid("seed")
  return new Uint8Array(v)
}

function readField(m: Map<number, unknown>, key: number): Fr {
  const v = m.get(key)
  if (!(v instanceof Uint8Array) || v.length !== FIELD_BYTES) throw invalid("field")
  return Fr.fromBuffer(Buffer.from(v))
}

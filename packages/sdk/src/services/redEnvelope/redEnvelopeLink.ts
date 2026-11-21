// A red envelope link as plaintext CBOR in the URL fragment: the doubler link's layout under its own kind, so the
// two never decode as each other. An integer-keyed map, raw-byte fields, base64url, a fail-closed decode behind a
// size cap.
//
// A copy of doubler/doublerLinkCodec.ts and doubler/shortDoubler.ts with the kind and error code changed, because
// the doubler service is not this game's to edit. Dedupe them once that codec takes a kind.

import { decode as cborDecode, encode as cborEncode } from "cbor-x"
import { Buffer } from "buffer"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "@obsidion/core/errors"
import type { ContractService } from "@obsidion/contracts"
import {
  base64UrlToBytes,
  bytesToBase64Url,
  findLinkPayloads,
  LINK_SEED_BYTES,
  LinkKind,
  linkSecret,
} from "../paylink/link/linkLocator.js"
import type { RedEnvelopeLink } from "./types.js"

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
export type RedEnvelopeLocatorPayload = Omit<RedEnvelopeLink, "secret" | "seed">

const invalid = (detail?: string) => new WalletError("redEnvelope.invalidLink", detail)

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
}

function envelopeMap(link: RedEnvelopeLocatorPayload): Map<number, unknown> {
  if (!isPositiveInt(link.chainId)) throw invalid("invalid chain id")
  if (!isPositiveInt(link.rollupVersion)) throw invalid("invalid rollup version")
  return new Map<number, unknown>([
    [KEY_FORMAT, FORMAT],
    [KEY_KIND, LinkKind.RedEnvelope],
    [KEY_CLASS_ID, link.classId.toBuffer()],
    [KEY_CHAIN_ID, link.chainId],
    [KEY_ROLLUP_VERSION, link.rollupVersion],
  ])
}

/** The full link's fragment: base64url CBOR with the secret, and the seed when it has one. */
export function encodeRedEnvelopeInline(link: RedEnvelopeLink): string {
  const m = envelopeMap(link)
  m.set(KEY_SECRET, link.secret.toBuffer())
  if (link.seed) m.set(KEY_SEED, link.seed)
  return bytesToBase64Url(cborEncode(m))
}

export function encodeRedEnvelopeLocatorPayload(link: RedEnvelopeLocatorPayload): Uint8Array {
  return new Uint8Array(cborEncode(envelopeMap(link)))
}

/** A full envelope link's fragment back into the link. Any malformed input, a doubler's included, throws. */
export function decodeRedEnvelopeInline(fragment: string): RedEnvelopeLink {
  try {
    const raw = base64UrlToBytes(fragment)
    if (raw.length === 0 || raw.length > MAX_FRAGMENT_BYTES) throw invalid("size")
    const m = decodeMap(raw)
    const seed = m.has(KEY_SEED) ? readSeed(m) : undefined
    return { ...readEnvelopeMap(m), secret: readField(m, KEY_SECRET), ...(seed ? { seed } : {}) }
  } catch {
    throw invalid()
  }
}

/** A locator payload back into the link, given the secret and seed it was found by. */
export function decodeRedEnvelopeLocatorPayload(
  bytes: Uint8Array,
  secret: Fr,
  seed: Uint8Array,
): RedEnvelopeLink {
  try {
    if (bytes.length === 0 || bytes.length > MAX_FRAGMENT_BYTES) throw invalid("size")
    const m = decodeMap(bytes)
    if (m.has(KEY_SECRET) || m.has(KEY_SEED)) throw invalid("secret")
    return { ...readEnvelopeMap(m), secret, seed }
  } catch {
    throw invalid()
  }
}

/** The full link of an envelope its sender kept the seed of: no chain lookup. */
export async function redEnvelopeLinkOfSeed(
  seed: Uint8Array,
  locator: RedEnvelopeLocatorPayload,
): Promise<RedEnvelopeLink> {
  return { secret: await linkSecret(LinkKind.RedEnvelope, seed), ...locator, seed }
}

/**
 * The link a short envelope link's seed stands for: the oldest payload under its tag that the link's key signed.
 * Undefined until the opening tx lands.
 */
export async function resolveShortRedEnvelope(
  deps: {
    node: Pick<AztecNode, "getPrivateLogsByTags">
    contractService: Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">
  },
  seed: Uint8Array,
): Promise<RedEnvelopeLink | undefined> {
  const secret = await linkSecret(LinkKind.RedEnvelope, seed)
  for (const found of await findLinkPayloads(
    deps.node,
    deps.contractService,
    LinkKind.RedEnvelope,
    seed,
  )) {
    try {
      return decodeRedEnvelopeLocatorPayload(found.bytes, secret, seed)
    } catch {
      continue
    }
  }
  return undefined
}

function decodeMap(raw: Uint8Array): Map<number, unknown> {
  const m = cborDecode(Buffer.from(raw))
  if (!(m instanceof Map)) throw invalid("shape")
  if (m.get(KEY_FORMAT) !== FORMAT) throw invalid("format")
  if (m.get(KEY_KIND) !== LinkKind.RedEnvelope) throw invalid("kind")
  return m
}

function readEnvelopeMap(m: Map<number, unknown>): RedEnvelopeLocatorPayload {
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

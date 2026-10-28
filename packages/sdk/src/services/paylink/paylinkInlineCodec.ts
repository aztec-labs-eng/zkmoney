// Self-contained inline codec for paylink URLs. The link carries the escrow secret, the hash of
// the creator's fallback key, the class it was derived against and the rollup it lives on (L1
// chain id and rollup version), as plaintext CBOR in the URL fragment — there is no server and no
// encryption (the link is a bearer secret regardless). Every other escrow key follows from the
// secret; the funding tx, amount, lock email and commitment are read from chain once the escrow is
// in a PXE. A roster flavor (split) additionally carries its members, their signing pubkeys, their
// tags and a name, none of which is on chain. Mirrors the connect-packet serverless codec:
// integer-keyed CBOR map, raw-byte field encoding, base64url output, fail-closed decode behind a
// hard size cap.

import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { Buffer } from "buffer"
import type { PaylinkParams } from "../PaylinkService.js"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { base64UrlToBytes, bytesToBase64Url, LINK_SEED_BYTES } from "../linkLocator/linkLocator.js"
import { POT_PAYOUT_MODES } from "../../xmtp/types.js"

// Bump when the packet layout changes. Decode rejects any other value, so a bump bricks
// older links (acceptable under the hard-cut, no-back-compat posture). Adding an optional key
// is not such a change.
const FORMAT = 2

// Integer map keys (CBOR byte savings come from these vs string keys).
const KEY_FORMAT = 1
const KEY_TYPE = 2
const KEY_SECRET = 3
const KEY_CLASS_ID = 4
const KEY_CHAIN_ID = 5
// ECDH point behind the escrow note's `(creator -> escrow)` tag. The pinned oxide token tags the
// creator's own Transfer copy with the tx's tag sender, so the creator must tag the funding tx and
// a claimer needs this point to find the escrow's note. Goes away once the token pins the
// sender's copy to `from` and the escrow can tag its own note again.
const KEY_ESCROW_TAG_SECRET = 6
// `fbpkMHash`: the one slot of the escrow's `PublicKeys` the secret does not yield, since the
// fallback secret is the creator-only migration factor. The hash is all the address needs.
const KEY_FALLBACK_KEY_HASH = 7
// Two rollup deployments on one L1 chain (a generation roll, a testnet reset) share a chain id;
// the version tells them apart, so a link never resolves to an escrow on the wrong one.
const KEY_ROLLUP_VERSION = 8
// The 16 bytes a short link carries, kept so the creator's row can rebuild that link.
const KEY_SEED = 9
// `paylink_terms` of the deposited note, so every read and claim refuses any other note.
const KEY_TERMS = 10
// Roster flavors (split): concatenated 32-byte member addresses. On-chain the config note
// commits only a hash over roster + signer pubkeys, so the link is the sole carrier of both.
const KEY_MEMBERS = 11
// Roster flavors: signing pubkeys, concatenated 64-byte (x, y) Grumpkin points, one per member.
const KEY_SIGNER_PUBKEYS = 12
// Roster flavors: member tags (CBOR text array, roster order). Routing/display hint only.
const KEY_MEMBER_TAGS = 13
// Roster flavors: the pot's display name ("Ski trip"). Never on chain, never authenticated —
// anyone who can rewrite the fragment can rewrite it; the roster is what binds.
const KEY_NAME = 14
// Roster flavors: the pot's config. With the roster it is the escrow's immutables, so it must
// ride the link for a holder to derive the address at all.
const KEY_POT_MODE = 15
const KEY_POT_THRESHOLD = 16
const KEY_POT_EXPIRES_AT = 17
// Roster flavors, display only: the goal in base units and the date it is for.
const KEY_POT_GOAL = 18
const KEY_POT_DATE = 19
// Roster flavors: the group a pot was started from. Display only.
const KEY_POT_GROUP = 20
// Roster flavors, a pot that saves: the token it holds and the portal its arrivals come from. Part of
// the immutables, so the address binds both; absent = a DAI pot of the wallet's token.
const KEY_POT_TOKEN = 21
const KEY_POT_ARRIVAL_PORTAL = 22
const MAX_GROUP_ID_LEN = 64
const MAX_TAG_LEN = 64
/** BYTES, not characters — a 48-char name of astral emoji is ~192 bytes. */
export const MAX_PAYLINK_NAME_BYTES = 48
const MIN_ROSTER_MEMBERS = 2
const MAX_ROSTER_MEMBERS = 10

// Pinned paylink-type <-> int map, independent of any TS enum declaration order. The strings
// are the `ContractName` values from `DEFAULT_CONTRACTS`.
const TYPE_TO_INT: Record<string, number> = {
  paylinkDirect: 0,
  paylinkEmail: 1,
  paylinkSplit: 2,
}
const INT_TO_TYPE = ["paylinkDirect", "paylinkEmail", "paylinkSplit"]

/** Flavors whose link carries a member roster and its signing pubkeys. */
const ROSTER_TYPES = new Set(["paylinkSplit"])

const MAX_FRAGMENT_BYTES = 256 // DoS guard before decode; a full packet is ~220 bytes.
// A roster link is the base packet plus a 10-member roster (320 bytes), its signer pubkeys (640
// bytes), tags and a name. The flavor is only known after decode, so this is the pre-decode guard
// and the tighter cap above applies to the other flavors once the type is read.
export const MAX_ROSTER_FRAGMENT_BYTES = 2560
const FIELD_BYTES = 32
const ETH_ADDRESS_BYTES = 20
const POINT_BYTES = FIELD_BYTES * 2 // a single Grumpkin point (x, y)

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
}

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0
}

/** Everything a link carries but its secret and seed. */
function paylinkMap(params: Omit<PaylinkParams, "secret" | "seed">): Map<number, unknown> {
  const typeInt = TYPE_TO_INT[params.paylinkType]
  if (typeInt === undefined) throw new Error(`Unknown paylink type: ${params.paylinkType}`)
  // Checked on the way in too, so a bad chain fails at creation, not in a recipient's hands.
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
  if (ROSTER_TYPES.has(params.paylinkType)) encodeRoster(m, params)
  return m
}

/** Encode paylink params into the URL-fragment payload (base64url CBOR). */
export function encodePaylinkInline(params: PaylinkParams): string {
  const m = paylinkMap(params)
  m.set(KEY_SECRET, params.secret.toBuffer())
  if (params.seed) m.set(KEY_SEED, params.seed)
  return bytesToBase64Url(cborEncode(m))
}

/** What a short link's locator log holds: the link without its secret, which the seed gives. */
export function encodePaylinkLocatorPayload(
  params: Omit<PaylinkParams, "secret" | "seed">,
): Uint8Array {
  return new Uint8Array(cborEncode(paylinkMap(params)))
}

/**
 * Decode a URL-fragment payload back into paylink params. Fail-closed: any malformed,
 * oversized, or out-of-range input throws a single opaque error and never yields a partial
 * packet. The size cap is enforced before the CBOR decoder runs.
 */
export function decodePaylinkInline(fragment: string): PaylinkParams {
  try {
    const raw = Buffer.from(base64UrlToBytes(fragment))
    if (raw.length === 0 || raw.length > MAX_ROSTER_FRAGMENT_BYTES) throw new Error("size")
    const m = decodeMap(raw)
    const params = readPaylinkMap(m)
    if (!ROSTER_TYPES.has(params.paylinkType) && raw.length > MAX_FRAGMENT_BYTES) {
      throw new Error("size")
    }
    const seed = m.has(KEY_SEED) ? readSeed(m) : undefined
    return { ...params, secret: readField(m, KEY_SECRET), ...(seed ? { seed } : {}) }
  } catch {
    throw new Error("Invalid paylink link")
  }
}

/**
 * A locator payload back into the link it stands for, given the secret and seed it was found by. A
 * short link is always made with terms, so a payload without them is refused.
 */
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
    ...(ROSTER_TYPES.has(paylinkType) ? decodeRoster(m) : rejectRoster(m)),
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

type RosterFields = Pick<
  PaylinkParams,
  | "members"
  | "signerPubkeys"
  | "memberTags"
  | "name"
  | "potMode"
  | "potThreshold"
  | "potExpiresAt"
  | "potGoal"
  | "potDate"
  | "potToken"
  | "potArrivalPortal"
  | "potGroupId"
>

function encodeRoster(m: Map<number, unknown>, params: Omit<PaylinkParams, "secret" | "seed">): void {
  const members = params.members ?? []
  if (members.length < MIN_ROSTER_MEMBERS || members.length > MAX_ROSTER_MEMBERS) {
    throw new Error("roster members out of range")
  }
  const pubkeys = params.signerPubkeys ?? []
  if (pubkeys.length !== members.length) throw new Error("one signer pubkey per member required")
  m.set(KEY_MEMBERS, Buffer.concat(members.map((a) => a.toBuffer())))
  m.set(KEY_SIGNER_PUBKEYS, Buffer.concat(pubkeys.map((p) => p.toBuffer())))
  if (params.memberTags) {
    if (
      params.memberTags.length !== members.length ||
      params.memberTags.some((t) => t.length === 0 || t.length > MAX_TAG_LEN)
    ) {
      throw new Error("one tag per member required")
    }
    m.set(KEY_MEMBER_TAGS, params.memberTags)
  }
  if (params.name !== undefined) {
    const bytes = Buffer.byteLength(params.name, "utf8")
    if (bytes === 0 || bytes > MAX_PAYLINK_NAME_BYTES) throw new Error("name out of range")
    m.set(KEY_NAME, params.name)
  }
  const modeIndex = POT_PAYOUT_MODES.indexOf(params.potMode ?? "multisig")
  if (modeIndex < 0) throw new Error("bad pot mode")
  if (!isPositiveInt(params.potThreshold) || params.potThreshold > members.length) {
    throw new Error("bad pot threshold")
  }
  const expiresAt = params.potExpiresAt ?? 0n
  if (expiresAt < 0n || expiresAt >= 1n << 53n) throw new Error("bad pot expiry")
  m.set(KEY_POT_MODE, modeIndex)
  m.set(KEY_POT_THRESHOLD, params.potThreshold)
  m.set(KEY_POT_EXPIRES_AT, Number(expiresAt))
  if (params.potGoal !== undefined) {
    if (params.potGoal <= 0n) throw new Error("bad pot goal")
    m.set(KEY_POT_GOAL, params.potGoal.toString())
  }
  if (params.potDate !== undefined) {
    if (!isPositiveInt(params.potDate)) throw new Error("bad pot date")
    m.set(KEY_POT_DATE, params.potDate)
  }
  const saves = params.potArrivalPortal !== undefined && !params.potArrivalPortal.isZero()
  if (saves !== (params.potToken !== undefined)) {
    throw new Error("a pot that saves names its token and arrival portal together")
  }
  if (saves) {
    if (params.potToken!.isZero()) throw new Error("bad pot token")
    m.set(KEY_POT_TOKEN, params.potToken!.toBuffer())
    m.set(KEY_POT_ARRIVAL_PORTAL, params.potArrivalPortal!.toBuffer())
  }
  if (params.potGroupId !== undefined) {
    if (params.potGroupId.length === 0 || params.potGroupId.length > MAX_GROUP_ID_LEN) {
      throw new Error("bad pot group")
    }
    m.set(KEY_POT_GROUP, params.potGroupId)
  }
}

function decodeRoster(m: Map<number, unknown>): RosterFields {
  const membersBytes = m.get(KEY_MEMBERS)
  if (!(membersBytes instanceof Uint8Array) || membersBytes.length % FIELD_BYTES !== 0) {
    throw new Error("members")
  }
  const count = membersBytes.length / FIELD_BYTES
  if (count < MIN_ROSTER_MEMBERS || count > MAX_ROSTER_MEMBERS) throw new Error("members")
  const pubkeyBytes = m.get(KEY_SIGNER_PUBKEYS)
  if (!(pubkeyBytes instanceof Uint8Array) || pubkeyBytes.length !== count * POINT_BYTES) {
    throw new Error("signerPubkeys")
  }
  const members: AztecAddress[] = []
  const signerPubkeys: Point[] = []
  for (let i = 0; i < count; i++) {
    members.push(
      AztecAddress.fromBuffer(
        Buffer.from(membersBytes.subarray(i * FIELD_BYTES, (i + 1) * FIELD_BYTES)),
      ),
    )
    signerPubkeys.push(
      Point.fromBuffer(Buffer.from(pubkeyBytes.subarray(i * POINT_BYTES, (i + 1) * POINT_BYTES))),
    )
  }
  let memberTags: string[] | undefined
  const tagsVal = m.get(KEY_MEMBER_TAGS)
  if (tagsVal !== undefined) {
    if (
      !Array.isArray(tagsVal) ||
      tagsVal.length !== count ||
      tagsVal.some((t) => typeof t !== "string" || t.length === 0 || t.length > MAX_TAG_LEN)
    ) {
      throw new Error("memberTags")
    }
    memberTags = tagsVal as string[]
  }
  let name: string | undefined
  const nameVal = m.get(KEY_NAME)
  if (nameVal !== undefined) {
    if (typeof nameVal !== "string") throw new Error("name")
    const bytes = Buffer.byteLength(nameVal, "utf8")
    if (bytes === 0 || bytes > MAX_PAYLINK_NAME_BYTES) throw new Error("name")
    name = nameVal
  }
  const modeVal = m.get(KEY_POT_MODE)
  const potMode = typeof modeVal === "number" ? POT_PAYOUT_MODES[modeVal] : undefined
  if (!potMode) throw new Error("potMode")
  const potThreshold = m.get(KEY_POT_THRESHOLD)
  if (!isPositiveInt(potThreshold) || potThreshold > count) throw new Error("potThreshold")
  const expiresVal = m.get(KEY_POT_EXPIRES_AT)
  if (!isNonNegativeInt(expiresVal)) throw new Error("potExpiresAt")
  const goalVal = m.get(KEY_POT_GOAL)
  if (
    goalVal !== undefined &&
    (typeof goalVal !== "string" || !/^[1-9][0-9]{0,77}$/.test(goalVal))
  ) {
    throw new Error("potGoal")
  }
  const dateVal = m.get(KEY_POT_DATE)
  if (dateVal !== undefined && !isPositiveInt(dateVal)) throw new Error("potDate")
  const tokenVal = m.get(KEY_POT_TOKEN)
  const portalVal = m.get(KEY_POT_ARRIVAL_PORTAL)
  if ((tokenVal === undefined) !== (portalVal === undefined)) throw new Error("potToken")
  if (
    tokenVal !== undefined &&
    (!(tokenVal instanceof Uint8Array) ||
      tokenVal.length !== FIELD_BYTES ||
      !(portalVal instanceof Uint8Array) ||
      portalVal.length !== ETH_ADDRESS_BYTES)
  ) {
    throw new Error("potToken")
  }
  const groupVal = m.get(KEY_POT_GROUP)
  if (
    groupVal !== undefined &&
    (typeof groupVal !== "string" || groupVal.length === 0 || groupVal.length > MAX_GROUP_ID_LEN)
  ) {
    throw new Error("potGroupId")
  }
  return {
    members,
    signerPubkeys,
    memberTags,
    name,
    potMode,
    potThreshold,
    potExpiresAt: BigInt(expiresVal),
    ...(goalVal !== undefined && { potGoal: BigInt(goalVal as string) }),
    ...(dateVal !== undefined && { potDate: dateVal as number }),
    ...(tokenVal !== undefined && {
      potToken: AztecAddress.fromBuffer(Buffer.from(tokenVal as Uint8Array)),
      potArrivalPortal: EthAddress.fromBuffer(Buffer.from(portalVal as Uint8Array)),
    }),
    ...(groupVal !== undefined && { potGroupId: groupVal as string }),
  }
}

/** A roster key on a non-roster flavor is malformed presence, not something to ignore. */
function rejectRoster(m: Map<number, unknown>): RosterFields {
  for (const key of [
    KEY_MEMBERS,
    KEY_SIGNER_PUBKEYS,
    KEY_MEMBER_TAGS,
    KEY_NAME,
    KEY_POT_MODE,
    KEY_POT_THRESHOLD,
    KEY_POT_EXPIRES_AT,
    KEY_POT_GOAL,
    KEY_POT_DATE,
    KEY_POT_GROUP,
    KEY_POT_TOKEN,
    KEY_POT_ARRIVAL_PORTAL,
  ]) {
    if (m.has(key)) throw new Error("members")
  }
  return {}
}

export const LINK_CLASS_REFUSAL = "This link was made with another version of the app"

/** Refuse a link whose escrow was derived against a class other than the instance's. */
export function assertLinkClass(
  params: Pick<PaylinkParams, "classId">,
  instance: { currentContractClassId: Fr },
): void {
  if (!instance.currentContractClassId.equals(params.classId)) {
    throw new Error(LINK_CLASS_REFUSAL)
  }
}

/** The rollup a link is stamped with and checked against: L1 chain id plus rollup version. */
export type LinkChain = Pick<PaylinkParams, "chainId" | "rollupVersion">

/**
 * Refuse a link made on another chain or another rollup deployment of the same chain; the escrow
 * only exists where it was funded.
 */
export function assertLinkChain(params: LinkChain, chain: LinkChain): void {
  if (params.chainId !== chain.chainId) {
    throw new Error("This link is for a different network")
  }
  if (params.rollupVersion !== chain.rollupVersion) {
    throw new Error("This link is for another deployment of this network")
  }
}

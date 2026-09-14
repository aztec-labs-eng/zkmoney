// Self-contained inline codec for paylink URLs. The whole reconstruction payload rides in the
// link fragment as plaintext CBOR — there is no server and no encryption (the link is a bearer
// secret regardless). Mirrors the connect-packet serverless codec: integer-keyed CBOR map,
// raw-byte field encoding, base64url output, fail-closed decode behind a hard size cap.

import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FieldLike } from "@aztec/aztec.js/abi"
import { Buffer } from "buffer"
import type { PaylinkParams } from "../PaylinkService.js"
import { Point } from "@aztec/foundation/curves/grumpkin"
import { EMAIL_LEN } from "../../email/utils.js"

// Bump when the packet layout changes. Decode rejects any other value, so a bump bricks
// older links (acceptable under the hard-cut, no-back-compat posture). Adding an optional key
// is not such a change.
const FORMAT = 1

// Integer map keys (CBOR byte savings come from these vs string keys).
const KEY_FORMAT = 1
const KEY_TYPE = 2
const KEY_SECRET = 3
const KEY_INIT_HASH = 4
const KEY_TX_HASH = 5
const KEY_AMOUNT = 6
const KEY_COMMITMENT = 7 // omitted when absent / zero (direct paylinks)
const KEY_TAGGING_PUBLIC_KEY = 8 // the master tagging public key — the one key not derived from `secret`
const KEY_EMAIL = 9 // plaintext claim email (email flavor only); display hint for the claimer
const KEY_ESCROW_TAG_SECRET = 10 // ECDH point behind the escrow note's `(creator -> escrow)` tag
// Which deployment's contracts, not which packet layout — an unknown value here is not an error.
const KEY_CONFIG_VERSION = 11
// Roster flavors (split): concatenated 32-byte member addresses. On-chain the config note
// commits only a hash over roster + signer pubkeys, so the link is the sole carrier of both.
const KEY_MEMBERS = 12
// Roster flavors: signing pubkeys, concatenated 64-byte (x, y) Grumpkin points, one per member.
const KEY_SIGNER_PUBKEYS = 13
// Roster flavors: member tags (CBOR text array, roster order). Routing/display hint only.
const KEY_MEMBER_TAGS = 14
// Roster flavors: the pot's display name ("Ski trip"). Never on chain, never authenticated —
// anyone who can rewrite the fragment can rewrite it; the roster is what binds.
const KEY_NAME = 15
const MAX_TAG_LEN = 64
/** BYTES, not characters — a 48-char name of astral emoji is ~192 bytes. */
export const MAX_PAYLINK_NAME_BYTES = 48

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

// DoS guard before decode. Sized for the largest legal payload: a 10-member roster (320 bytes)
// plus its signer pubkeys (640 bytes), tags, and a name on top of the base fields.
export const MAX_FRAGMENT_BYTES = 2560
const FIELD_BYTES = 32
const AMOUNT_BYTES = 16 // u128
const POINT_BYTES = FIELD_BYTES * 2 // a single Grumpkin point (x, y)
const MIN_ROSTER_MEMBERS = 2
const MAX_ROSTER_MEMBERS = 10
const MAX_CONFIG_VERSION_BYTES = 64 // real ids are ~5 bytes; the cap is a bound, not a fit

/** Shape only — the `x.y.z` grammar belongs to the config package, which sdk must not know. */
function isValidConfigVersion(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= MAX_CONFIG_VERSION_BYTES &&
    /^[\x21-\x7e]+$/.test(v)
  )
}

/** Standard base64 -> base64url (RN Buffer polyfill lacks "base64url"). */
function toBase64Url(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** base64url -> standard base64 (also tolerates standard base64 input). */
function fromBase64Url(b64url: string): string {
  let s = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (s.length % 4) s += "="
  return s
}

function fieldLikeToFr(v: FieldLike): Fr {
  if (v instanceof Fr) return v
  // FieldLike's union doesn't enumerate every runtime shape; guard on `unknown`.
  const u = v as unknown
  if (typeof u === "bigint" || typeof u === "number") return new Fr(BigInt(u))
  if (typeof u === "string") return u.startsWith("0x") ? Fr.fromString(u) : new Fr(BigInt(u))
  return Fr.fromBuffer(Buffer.from(u as Uint8Array))
}

function amountToBytes(amount: bigint): Buffer {
  if (amount < 0n || amount >= 1n << 128n) throw new Error("amount out of u128 range")
  const b = Buffer.alloc(AMOUNT_BYTES)
  let x = amount
  for (let i = AMOUNT_BYTES - 1; i >= 0; i--) {
    b[i] = Number(x & 0xffn)
    x >>= 8n
  }
  return b
}

function bytesToAmount(b: Uint8Array): bigint {
  let x = 0n
  for (const byte of b) x = (x << 8n) | BigInt(byte)
  return x
}

/**
 * Encode paylink params into the URL-fragment payload (base64url CBOR). `commitment` is
 * omitted when undefined or zero (direct paylinks). `txHash` is carried as the 32-byte
 * field it parses to, and omitted on a link minted before its deposit was submitted.
 */
export function encodePaylinkInline(params: PaylinkParams): string {
  const typeInt = TYPE_TO_INT[params.paylinkType]
  if (typeInt === undefined) throw new Error(`Unknown paylink type: ${params.paylinkType}`)

  const m = new Map<number, unknown>()
  m.set(KEY_FORMAT, FORMAT)
  m.set(KEY_TYPE, typeInt)
  m.set(KEY_SECRET, params.secret.toBuffer())
  m.set(KEY_INIT_HASH, params.initHash.toBuffer())
  if (params.txHash) m.set(KEY_TX_HASH, Fr.fromString(params.txHash).toBuffer())
  m.set(KEY_AMOUNT, amountToBytes(params.amount))

  if (params.commitment !== undefined) {
    const c = fieldLikeToFr(params.commitment)
    if (!c.isZero()) m.set(KEY_COMMITMENT, c.toBuffer())
  }
  if (params.email) {
    if (Buffer.byteLength(params.email, "utf8") > EMAIL_LEN) throw new Error("email too long")
    m.set(KEY_EMAIL, params.email)
  }
  if (ROSTER_TYPES.has(params.paylinkType)) {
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
  }
  m.set(KEY_TAGGING_PUBLIC_KEY, params.taggingPublicKey.toBuffer())
  // Absent on links whose deposit self-tagged as the escrow — those need no pre-shared point.
  if (params.escrowTagSecret) {
    m.set(KEY_ESCROW_TAG_SECRET, params.escrowTagSecret.toBuffer())
  }
  // Checked on the way in too, so a bad version fails at creation, not in a recipient's hands.
  if (params.configVersion !== undefined) {
    if (!isValidConfigVersion(params.configVersion)) throw new Error("invalid config version")
    m.set(KEY_CONFIG_VERSION, params.configVersion)
  }

  const cbor = cborEncode(m)
  return toBase64Url(Buffer.from(cbor).toString("base64"))
}

/**
 * Decode a URL-fragment payload back into paylink params. Fail-closed: any malformed,
 * oversized, or out-of-range input throws a single opaque error and never yields a partial
 * packet. The size cap is enforced before the CBOR decoder runs.
 */
export function decodePaylinkInline(fragment: string): PaylinkParams {
  try {
    const raw = Buffer.from(fromBase64Url(fragment), "base64")
    if (raw.length === 0 || raw.length > MAX_FRAGMENT_BYTES) throw new Error("size")

    const m = cborDecode(raw)
    if (!(m instanceof Map)) throw new Error("shape")
    if (m.get(KEY_FORMAT) !== FORMAT) throw new Error("format")

    const typeInt = m.get(KEY_TYPE)
    const paylinkType = typeof typeInt === "number" ? INT_TO_TYPE[typeInt] : undefined
    if (!paylinkType) throw new Error("type")

    const secret = readField(m, KEY_SECRET)
    const initHash = readField(m, KEY_INIT_HASH)
    const txHash = m.has(KEY_TX_HASH) ? readField(m, KEY_TX_HASH).toString() : undefined

    const amountBytes = m.get(KEY_AMOUNT)
    if (!(amountBytes instanceof Uint8Array) || amountBytes.length !== AMOUNT_BYTES) {
      throw new Error("amount")
    }

    let commitment: Fr | undefined
    const commitmentBytes = m.get(KEY_COMMITMENT)
    if (commitmentBytes !== undefined) {
      if (!(commitmentBytes instanceof Uint8Array) || commitmentBytes.length !== FIELD_BYTES) {
        throw new Error("commitment")
      }
      commitment = Fr.fromBuffer(Buffer.from(commitmentBytes))
    }

    let email: string | undefined
    const emailVal = m.get(KEY_EMAIL)
    if (emailVal !== undefined) {
      if (typeof emailVal !== "string" || Buffer.byteLength(emailVal, "utf8") > EMAIL_LEN) {
        throw new Error("email")
      }
      email = emailVal
    }

    let members: AztecAddress[] | undefined
    let signerPubkeys: Point[] | undefined
    let memberTags: string[] | undefined
    let name: string | undefined
    const membersBytes = m.get(KEY_MEMBERS)
    const pubkeyBytes = m.get(KEY_SIGNER_PUBKEYS)
    const tagsVal = m.get(KEY_MEMBER_TAGS)
    const nameVal = m.get(KEY_NAME)
    if (ROSTER_TYPES.has(paylinkType)) {
      if (!(membersBytes instanceof Uint8Array) || membersBytes.length % FIELD_BYTES !== 0) {
        throw new Error("members")
      }
      const count = membersBytes.length / FIELD_BYTES
      if (count < MIN_ROSTER_MEMBERS || count > MAX_ROSTER_MEMBERS) throw new Error("members")
      if (!(pubkeyBytes instanceof Uint8Array) || pubkeyBytes.length !== count * POINT_BYTES) {
        throw new Error("signerPubkeys")
      }
      members = []
      signerPubkeys = []
      for (let i = 0; i < count; i++) {
        members.push(
          AztecAddress.fromBuffer(
            Buffer.from(membersBytes.subarray(i * FIELD_BYTES, (i + 1) * FIELD_BYTES)),
          ),
        )
        signerPubkeys.push(
          Point.fromBuffer(
            Buffer.from(pubkeyBytes.subarray(i * POINT_BYTES, (i + 1) * POINT_BYTES)),
          ),
        )
      }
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
      if (nameVal !== undefined) {
        if (typeof nameVal !== "string") throw new Error("name")
        const bytes = Buffer.byteLength(nameVal, "utf8")
        if (bytes === 0 || bytes > MAX_PAYLINK_NAME_BYTES) throw new Error("name")
        name = nameVal
      }
    } else if (
      membersBytes !== undefined ||
      pubkeyBytes !== undefined ||
      tagsVal !== undefined ||
      nameVal !== undefined
    ) {
      throw new Error("members")
    }

    const taggingPublicKeyBytes = m.get(KEY_TAGGING_PUBLIC_KEY)
    if (
      !(taggingPublicKeyBytes instanceof Uint8Array) ||
      taggingPublicKeyBytes.length !== POINT_BYTES
    ) {
      throw new Error("taggingPublicKey")
    }
    const taggingPublicKey = Point.fromBuffer(Buffer.from(taggingPublicKeyBytes))

    let escrowTagSecret: Point | undefined
    const escrowTagSecretBytes = m.get(KEY_ESCROW_TAG_SECRET)
    if (escrowTagSecretBytes !== undefined) {
      if (
        !(escrowTagSecretBytes instanceof Uint8Array) ||
        escrowTagSecretBytes.length !== POINT_BYTES
      ) {
        throw new Error("escrowTagSecret")
      }
      escrowTagSecret = Point.fromBuffer(Buffer.from(escrowTagSecretBytes))
    }

    // `has`, not `get`: an explicitly-encoded undefined is malformed presence, not absence.
    let configVersion: string | undefined
    if (m.has(KEY_CONFIG_VERSION)) {
      const v = m.get(KEY_CONFIG_VERSION)
      if (!isValidConfigVersion(v)) throw new Error("configVersion")
      configVersion = v
    }

    return {
      secret,
      initHash,
      txHash,
      paylinkType,
      amount: bytesToAmount(amountBytes),
      commitment,
      email,
      members,
      signerPubkeys,
      memberTags,
      name,
      taggingPublicKey,
      escrowTagSecret,
      configVersion,
    }
  } catch {
    throw new Error("Invalid paylink link")
  }
}

function readField(m: Map<number, unknown>, key: number): Fr {
  const v = m.get(key)
  if (!(v instanceof Uint8Array) || v.length !== FIELD_BYTES) throw new Error("field")
  return Fr.fromBuffer(Buffer.from(v))
}

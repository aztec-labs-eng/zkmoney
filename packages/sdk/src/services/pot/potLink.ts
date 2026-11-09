/**
 * A pot invite link's fragment: the pot's secret, which gives its keys and address, one invite's
 * secret, the class and rollup the pot lives on, and the name its creator gave it. Plaintext CBOR,
 * base64url: like a paylink, the link is a bearer secret and no server sees the fragment.
 */
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer } from "buffer"
import { base64UrlToBytes, bytesToBase64Url } from "../paylink/link/linkLocator.js"

/** Bump on a layout change: decode refuses any other value. */
const FORMAT = 1

const KEY_FORMAT = 1
const KEY_CLASS_ID = 2
const KEY_CHAIN_ID = 3
const KEY_ROLLUP_VERSION = 4
const KEY_POT_SECRET = 5
const KEY_INVITE_SECRET = 6
const KEY_NAME = 7

/** The longest name a link carries, in UTF-8 bytes. */
export const POT_NAME_MAX_BYTES = 48

/** Checked before the CBOR decoder runs; a full packet is about 180 bytes. */
const MAX_FRAGMENT_BYTES = 256

export interface PotInvite {
  classId: Fr
  chainId: number
  rollupVersion: number
  potSecret: Fr
  inviteSecret: Fr
  name: string
}

const isPositiveInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0

export function encodePotInvite(invite: PotInvite): string {
  if (!isPositiveInt(invite.chainId) || !isPositiveInt(invite.rollupVersion)) {
    throw new Error("invalid chain")
  }
  if (Buffer.byteLength(invite.name, "utf8") > POT_NAME_MAX_BYTES) throw new Error("name too long")
  const m = new Map<number, unknown>([
    [KEY_FORMAT, FORMAT],
    [KEY_CLASS_ID, invite.classId.toBuffer()],
    [KEY_CHAIN_ID, invite.chainId],
    [KEY_ROLLUP_VERSION, invite.rollupVersion],
    [KEY_POT_SECRET, invite.potSecret.toBuffer()],
    [KEY_INVITE_SECRET, invite.inviteSecret.toBuffer()],
    [KEY_NAME, invite.name],
  ])
  return bytesToBase64Url(cborEncode(m))
}

/** Fail-closed: any malformed or oversized fragment throws one opaque error. */
export function decodePotInvite(fragment: string): PotInvite {
  try {
    const raw = Buffer.from(base64UrlToBytes(fragment))
    if (raw.length === 0 || raw.length > MAX_FRAGMENT_BYTES) throw new Error("size")
    const m: unknown = cborDecode(raw)
    if (!(m instanceof Map) || m.get(KEY_FORMAT) !== FORMAT) throw new Error("format")
    const chainId: unknown = m.get(KEY_CHAIN_ID)
    const rollupVersion: unknown = m.get(KEY_ROLLUP_VERSION)
    const name: unknown = m.get(KEY_NAME)
    if (!isPositiveInt(chainId) || !isPositiveInt(rollupVersion)) throw new Error("chain")
    if (typeof name !== "string" || Buffer.byteLength(name, "utf8") > POT_NAME_MAX_BYTES) {
      throw new Error("name")
    }
    return {
      classId: field(m, KEY_CLASS_ID),
      chainId,
      rollupVersion,
      potSecret: field(m, KEY_POT_SECRET),
      inviteSecret: field(m, KEY_INVITE_SECRET),
      name,
    }
  } catch {
    throw new Error("Invalid pot invite")
  }
}

function field(m: Map<unknown, unknown>, key: number): Fr {
  const v = m.get(key)
  if (!(v instanceof Uint8Array) || v.length !== Fr.SIZE_IN_BYTES) throw new Error("field")
  return Fr.fromBuffer(Buffer.from(v))
}

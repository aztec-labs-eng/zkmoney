/**
 * A pot invite link's fragment: the pot's secret, which gives its keys and address, one invite's
 * secret, the class and rollup the pot lives on, and the name its creator gave it. Plaintext CBOR,
 * base64url: like a paylink, the link is a bearer secret and no server sees the fragment.
 */
import { encode as cborEncode } from "cbor-x"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer } from "buffer"
import {
  base64UrlToBytes,
  bytesToBase64Url,
  decodeLinkMap,
  isPositiveInt,
  LINK_KEY_FORMAT,
  readField,
  readPositiveInt,
} from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"

/** Bump on a layout change: decode refuses any other value. */
const FORMAT = 1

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

// `Fr.toBuffer` may return another realm's Buffer, which cbor-x writes as an array.
const fieldBytes = (field: Fr) => Buffer.from(field.toBuffer())

const fitsName = (name: unknown): name is string =>
  typeof name === "string" && Buffer.byteLength(name, "utf8") <= POT_NAME_MAX_BYTES

export function encodePotInvite(invite: PotInvite): string {
  if (!isPositiveInt(invite.chainId) || !isPositiveInt(invite.rollupVersion)) {
    throw new WalletError("invariant", "pot invite: invalid chain")
  }
  if (!fitsName(invite.name)) throw new WalletError("invariant", "pot invite: name too long")
  const m = new Map<number, unknown>([
    [LINK_KEY_FORMAT, FORMAT],
    [KEY_CLASS_ID, fieldBytes(invite.classId)],
    [KEY_CHAIN_ID, invite.chainId],
    [KEY_ROLLUP_VERSION, invite.rollupVersion],
    [KEY_POT_SECRET, fieldBytes(invite.potSecret)],
    [KEY_INVITE_SECRET, fieldBytes(invite.inviteSecret)],
    [KEY_NAME, invite.name],
  ])
  return bytesToBase64Url(cborEncode(m))
}

/** Fail-closed: any malformed or oversized fragment throws one opaque error. */
export function decodePotInvite(fragment: string): PotInvite {
  let invite: PotInvite | undefined
  try {
    const m = decodeLinkMap(base64UrlToBytes(fragment), FORMAT, MAX_FRAGMENT_BYTES)
    const name = m.get(KEY_NAME)
    if (fitsName(name)) {
      invite = {
        classId: readField(m, KEY_CLASS_ID),
        chainId: readPositiveInt(m, KEY_CHAIN_ID),
        rollupVersion: readPositiveInt(m, KEY_ROLLUP_VERSION),
        potSecret: readField(m, KEY_POT_SECRET),
        inviteSecret: readField(m, KEY_INVITE_SECRET),
        name,
      }
    }
  } catch (cause) {
    throw new WalletError("pot.linkInvalid", undefined, { cause })
  }
  if (!invite) throw new WalletError("pot.linkInvalid", "name")
  return invite
}

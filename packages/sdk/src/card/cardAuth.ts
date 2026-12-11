// The card auth key and the account binding of the zk.money Card System (zkmoney-card system-design §5.1, §9.13).
// The User Gateway computes the same values. test/card/binding.json is the shared vector, computed with Python.
import { ed25519 } from "@noble/curves/ed25519"
import { sha256 } from "@noble/hashes/sha256"

export const CARD_AUTH_LABEL_V1 = "zkmoney-card-auth-v1"
export const CARD_AUTH_LABEL_V2 = "zkmoney-card-auth-v2"
export const CARD_CHALLENGE_LABEL = "zkmoney-card-challenge-v1"

const utf8 = (text: string) => new TextEncoder().encode(text)

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** The account secret (MSK) as 32 big-endian bytes. */
export function mskBytes(msk: bigint): Uint8Array {
  const hex = msk.toString(16).padStart(64, "0")
  return Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16))
}

/**
 * The Ed25519 seed of the card auth key: `sha256(MSK || label)` for v1, and `sha256(MSK || label-v2 || salt)` after a
 * passkey removal. Every device of the account derives the same v1 key. The key opens card sessions only.
 */
export function cardAuthSeed(msk: bigint, salt?: Uint8Array): Uint8Array {
  return salt === undefined
    ? sha256(concat(mskBytes(msk), utf8(CARD_AUTH_LABEL_V1)))
    : sha256(concat(mskBytes(msk), utf8(CARD_AUTH_LABEL_V2), salt))
}

export type CardAuthKey = { seed: Uint8Array; publicKey: Uint8Array }

export function cardAuthKey(msk: bigint, salt?: Uint8Array): CardAuthKey {
  const seed = cardAuthSeed(msk, salt)
  return { seed, publicKey: ed25519.getPublicKey(seed) }
}

/** The WebAuthn challenge that binds the card auth key to the OxideAccount (20 bytes). */
export function bindingDigest(cardAuthPub: Uint8Array, oxideAccount: Uint8Array): Uint8Array {
  if (cardAuthPub.length !== 32 || oxideAccount.length !== 20) {
    throw new Error("The binding needs a 32-byte card auth key and a 20-byte OxideAccount.")
  }
  return sha256(concat(utf8(CARD_AUTH_LABEL_V1), cardAuthPub, oxideAccount))
}

/** The WebAuthn challenge that binds a rotated card auth key (and its salt) to the account. */
export function rotationDigest(
  cardAuthPub: Uint8Array,
  oxideAccount: Uint8Array,
  challenge: Uint8Array,
  salt: Uint8Array,
): Uint8Array {
  return sha256(concat(utf8(CARD_AUTH_LABEL_V2), cardAuthPub, oxideAccount, challenge, salt))
}

/** The card auth key's answer to a User Gateway challenge. */
export function signCardChallenge(key: CardAuthKey, challenge: Uint8Array): Uint8Array {
  return ed25519.sign(concat(utf8(CARD_CHALLENGE_LABEL), challenge), key.seed)
}

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

/** Unpadded base64url, with no Buffer or btoa, so React Native runs it too. */
export function toBase64Url(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    const chars = [18, 12, 6, 0].map((shift) => B64URL[(n >> shift) & 63])
    out += chars.slice(0, Math.min(4, bytes.length - i + 1)).join("")
  }
  return out
}

export function fromBase64Url(text: string): Uint8Array {
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const char of text.replace(/=+$/, "")) {
    const index = B64URL.indexOf(char)
    if (index < 0) throw new Error("Not base64url.")
    value = (value << 6) | index
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((value >> bits) & 0xff)
    }
  }
  return Uint8Array.from(out)
}

/** True when `signature` is the card auth key's answer to `challenge`, as the User Gateway checks it. */
export function verifyCardChallenge(publicKey: Uint8Array, challenge: Uint8Array, signature: Uint8Array): boolean {
  return ed25519.verify(signature, concat(utf8(CARD_CHALLENGE_LABEL), challenge), publicKey)
}

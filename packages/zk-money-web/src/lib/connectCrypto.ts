// Read-side port of the handshake-connect AEAD decrypt.
//
// LOCKSTEP: this is a byte-for-byte port of the decrypt half of
// `packages/sdk/src/services/HandshakeConnectService.ts` — this SPA is a
// standalone, zero-`@obsidion`-dep package, so the scheme is copied rather
// than imported. The constants and HKDF info string below MUST stay identical
// to the SDK's; `connectCrypto.test.ts` pins parity with an SDK-produced
// golden vector (fixtures/connect-golden-vector.json).
//
// Scheme: the 16-byte URL-fragment key is HKDF-SHA256-expanded (no salt,
// info "handshake-connect:gcm") into an AES-256-GCM key; the stored blob is
// `nonce(12) ‖ ciphertext ‖ tag(16)`, base64. GCM verifies the tag and throws
// before returning any plaintext, so a tampered blob, forged blob, or wrong
// key all fail closed with the same opaque error.

import { gcm } from "@noble/ciphers/aes"
import { hkdf } from "@noble/hashes/hkdf"
import { sha256 } from "@noble/hashes/sha2"

const GCM_KEY_SIZE = 32 // bytes — AES-256-GCM key (HKDF-expanded from the fragment key)
const GCM_NONCE_SIZE = 12 // bytes — standard GCM nonce
const GCM_TAG_SIZE = 16 // bytes — GCM auth tag (noble appends it to the ciphertext)
const FRAGMENT_KEY_SIZE = 16 // bytes — the secret carried in the URL fragment
const HKDF_INFO_AEAD = "handshake-connect:gcm" // domain separation for the AEAD key

// One opaque error for every failure mode — no oracle distinguishing a bad
// key from a tampered blob from a malformed encoding.
function authError(): Error {
  return new Error("Connect packet authentication failed")
}

function fromBase64(b64: string): Uint8Array {
  // atob throws on out-of-alphabet input; let the caller map it to the
  // opaque error.
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/** base64url -> bytes; tolerates present or stripped `=` padding. */
export function fromBase64Url(b64url: string): Uint8Array {
  let s = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (s.length % 4) s += "="
  return fromBase64(s)
}

/**
 * Decrypt a stored connect blob (base64, from paylinkStorage) with the
 * base64url fragment key (from the link `#` fragment). Returns the plaintext
 * bytes — the caller `JSON.parse`s and schema-validates. Throws the same
 * opaque error on ANY failure (bad encoding, short blob, GCM auth failure).
 */
export function decryptConnectBlob(encryptedDataB64: string, keyB64url: string): Uint8Array {
  let blob: Uint8Array
  let fragmentKey: Uint8Array
  try {
    blob = fromBase64(encryptedDataB64)
    fragmentKey = fromBase64Url(keyB64url)
  } catch {
    throw authError()
  }

  // Must hold at least the nonce + the GCM auth tag.
  if (blob.length < GCM_NONCE_SIZE + GCM_TAG_SIZE) throw authError()
  // A wrong-length key would fail GCM auth anyway (HKDF accepts any ikm
  // length); reject it up front so the failure is cheap and unambiguous.
  if (fragmentKey.length !== FRAGMENT_KEY_SIZE) throw authError()

  const aeadKey = hkdf(sha256, fragmentKey, undefined, HKDF_INFO_AEAD, GCM_KEY_SIZE)
  const nonce = blob.subarray(0, GCM_NONCE_SIZE)
  const sealed = blob.subarray(GCM_NONCE_SIZE)

  try {
    return gcm(aeadKey, nonce).decrypt(sealed)
  } catch {
    // GCM auth failed — tampered, forged, or wrong key. Fail closed.
    throw authError()
  }
}

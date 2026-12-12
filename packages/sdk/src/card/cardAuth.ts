/**
 * How the app signs Card System requests: a secp256k1 signature over a digest of the request. The
 * Card System checks it with the same rules (`packages/card-system/src/auth.ts`). Only `@noble/*`.
 */
import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils"

/**
 * The account ID: `0x` and the first 31 bytes of `sha256(public key)`. 31 bytes fit one field, so
 * the Vault constructor stores the same value as `auth_key_hash`.
 */
export function authKeyHash(publicKeyHex: string): string {
  return `0x${bytesToHex(sha256(hexToBytes(publicKeyHex)).subarray(0, 31))}`
}

/** `sha256(METHOD\nPATH\nTS\nsha256hex(body))`; the path has no query. */
export function requestDigest(method: string, path: string, ts: number, body: string): Uint8Array {
  const bodyHash = bytesToHex(sha256(utf8ToBytes(body)))
  return sha256(utf8ToBytes(`${method.toUpperCase()}\n${path}\n${ts}\n${bodyHash}`))
}

/** The `x-card-auth` header: `<public key hex>.<unix seconds>.<compact low-s signature hex>`. */
export function signCardRequest(
  authKey: Uint8Array,
  method: string,
  path: string,
  body: string,
  ts: number,
): string {
  const pub = bytesToHex(secp256k1.getPublicKey(authKey, false))
  const sig = secp256k1.sign(requestDigest(method, path, ts, body), authKey, {
    lowS: true,
    prehash: false,
  })
  return `${pub}.${ts}.${bytesToHex(sig.toCompactRawBytes())}`
}

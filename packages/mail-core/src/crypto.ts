/**
 * The only primitive operations this package cannot express in TypeScript, behind one interface.
 *
 * Injected rather than imported so the verifier never branches on its environment: the default is
 * WebCrypto, which a browser, an extension service worker and Node 20 all publish as
 * `globalThis.crypto.subtle`, and a host with different key handling supplies its own.
 */

import { decodeBase64Url } from "./bytes"

/** Key handling and signature checking are one call so a caller cannot verify past a rejected key. */
export type RsaVerification =
  | { readonly kind: "verified" }
  | { readonly kind: "mismatch" }
  /** The `p=` bytes are not an RSA SubjectPublicKeyInfo. */
  | { readonly kind: "unusable-key"; readonly reason: string }
  /** Below the caller's floor, where a signature is forgeable and a pass would mean nothing. */
  | { readonly kind: "weak-key"; readonly bits: number }

export interface MailCoreCrypto {
  sha256(bytes: Uint8Array): Promise<Uint8Array>
  verifyRsaSha256(
    /** SPKI DER, as a DKIM key record's `p=` publishes it. */
    spki: Uint8Array,
    signature: Uint8Array,
    signedData: Uint8Array,
    minModulusBits: number,
  ): Promise<RsaVerification>
}

const RSASSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const

export const webCrypto: MailCoreCrypto = {
  async sha256(bytes) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytesOf(bytes)))
  },

  async verifyRsaSha256(spki, signature, signedData, minModulusBits) {
    let key: CryptoKey
    try {
      key = await crypto.subtle.importKey("spki", bytesOf(spki), RSASSA, true, ["verify"])
    } catch (error) {
      return { kind: "unusable-key", reason: `p= is not a usable RSA key: ${String(error)}` }
    }

    const jwk = (await crypto.subtle.exportKey("jwk", key)) as { n?: string }
    const modulus = jwk.n === undefined ? null : decodeBase64Url(jwk.n)
    const bits = modulus === null ? 0 : modulus.length * 8
    if (bits < minModulusBits) return { kind: "weak-key", bits }

    const ok = await crypto.subtle.verify(RSASSA, key, bytesOf(signature), bytesOf(signedData))
    return ok ? { kind: "verified" } : { kind: "mismatch" }
  },
}

/** Node's Buffer is a Uint8Array view over a pooled ArrayBuffer, which subtle rejects as a key. */
function bytesOf(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes
    : bytes.slice()
}

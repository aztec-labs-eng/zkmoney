import type { EncryptionContext } from "@hpke/core"
import { ascii, concat } from "./bytes.js"
import { OhttpError } from "./errors.js"
import { NK, NN, P256_ENC_SIZE, TAG_SIZE } from "./suite.js"

/** max(Nn, Nk): the length of the exported secret and of the response nonce. */
export const RESPONSE_NONCE_SIZE = Math.max(NN, NK)

const EXPORT_LABEL = ascii("message/bhttp response")

/** The response AEAD key and nonce, RFC 9458 §4.4. */
async function responseAead(
  context: EncryptionContext,
  enc: Uint8Array,
  responseNonce: Uint8Array,
  usage: KeyUsage,
): Promise<{ key: CryptoKey; iv: Uint8Array }> {
  const secret = await context.export(EXPORT_LABEL, RESPONSE_NONCE_SIZE)
  const ikm = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"])
  const salt = concat(enc, responseNonce)
  // WebCrypto's HKDF is Extract then Expand, so one call per label gives Expand(prk, label, L).
  const expand = async (label: string, length: number) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt, info: ascii(label) },
        ikm,
        length * 8,
      ),
    )
  const raw = await expand("key", NK)
  const iv = await expand("nonce", NN)
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [usage])
  return { key, iv }
}

/** Seals the one response to a request; a second call is refused. */
export function responseSealer(
  context: EncryptionContext,
  enc: Uint8Array,
  randomBytes: (length: number) => Uint8Array,
): (response: Uint8Array) => Promise<Uint8Array> {
  let sealed = false
  return async (response) => {
    if (sealed) throw new OhttpError("response.alreadySealed")
    sealed = true
    const responseNonce = randomBytes(RESPONSE_NONCE_SIZE)
    const { key, iv } = await responseAead(context, enc, responseNonce, "encrypt")
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, response)
    return concat(responseNonce, new Uint8Array(ct))
  }
}

export async function openResponse(
  context: EncryptionContext,
  enc: Uint8Array,
  encResponse: Uint8Array,
): Promise<Uint8Array> {
  if (encResponse.length < RESPONSE_NONCE_SIZE + TAG_SIZE) {
    throw new OhttpError("response.malformed", "truncated")
  }
  const nonce = encResponse.subarray(0, RESPONSE_NONCE_SIZE)
  const { key, iv } = await responseAead(context, enc, nonce, "decrypt")
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      encResponse.subarray(RESPONSE_NONCE_SIZE),
    )
    return new Uint8Array(pt)
  } catch (cause) {
    throw new OhttpError("response.openFailed", undefined, { cause })
  }
}

/** The 7-byte request header: key_id, kem_id, kdf_id, aead_id. */
export const HEADER_SIZE = 7

/** Bytes that sealing adds to a binary HTTP message; size a cap as a bucket plus these. */
export const ENCAPSULATED_REQUEST_OVERHEAD = HEADER_SIZE + P256_ENC_SIZE + TAG_SIZE
export const ENCAPSULATED_RESPONSE_OVERHEAD = RESPONSE_NONCE_SIZE + TAG_SIZE

export function requestInfo(header: Uint8Array): Uint8Array {
  return concat(ascii("message/bhttp request"), Uint8Array.of(0), header)
}

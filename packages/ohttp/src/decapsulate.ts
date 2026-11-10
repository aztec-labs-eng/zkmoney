import type { KemInterface } from "@hpke/core"
import { Reader } from "./bytes.js"
import { OhttpError } from "./errors.js"
import { type KeyConfig, checkUnique } from "./keyConfig.js"
import { HEADER_SIZE, RESPONSE_NONCE_SIZE, requestInfo, sealResponse } from "./response.js"
import { AEAD_AES_128_GCM, KDF_HKDF_SHA256, TAG_SIZE, hpkeSuite, p256 } from "./suite.js"

/**
 * A gateway's key pair and the public config clients receive for it. HPKE takes the whole pair, so
 * it does not derive the public key from the private key on each request.
 */
export interface GatewayKey {
  readonly config: KeyConfig
  readonly keyPair: CryptoKeyPair
}

/** An opened request and the means to seal its one response. */
export interface GatewayRequest {
  readonly keyId: number
  /** The binary HTTP request. */
  readonly request: Uint8Array
  /** Seals a binary HTTP response as the `message/ohttp-res` body. */
  sealResponse(response: Uint8Array): Promise<Uint8Array>
}

async function gatewayKey(
  keyId: number,
  pair: CryptoKeyPair,
  kem: KemInterface,
): Promise<GatewayKey> {
  if (!Number.isInteger(keyId) || keyId < 0 || keyId > 0xff) {
    throw new OhttpError("keyConfig.malformed", "key id")
  }
  const publicKey = new Uint8Array(await kem.serializePublicKey(pair.publicKey))
  const algorithms = [{ kdfId: KDF_HKDF_SHA256, aeadId: AEAD_AES_128_GCM }]
  const keyPair = { publicKey: pair.publicKey, privateKey: await nonExtractable(pair.privateKey) }
  return { config: { keyId, kemId: kem.id, publicKey, algorithms }, keyPair }
}

/** @hpke/core makes only extractable P-256 private keys; this copy cannot be exported. */
async function nonExtractable(privateKey: CryptoKey): Promise<CryptoKey> {
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey))
  try {
    return await crypto.subtle.importKey(
      "pkcs8",
      pkcs8,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    )
  } finally {
    pkcs8.fill(0)
  }
}

/** A new random gateway key. */
export async function generateGatewayKey(keyId: number): Promise<GatewayKey> {
  const kem = p256()
  return gatewayKey(keyId, await kem.generateKeyPair(), kem)
}

/** The gateway key that HPKE's DeriveKeyPair gives for `seed` (at least 32 bytes). */
export async function deriveGatewayKey(keyId: number, seed: Uint8Array): Promise<GatewayKey> {
  if (seed.length < 32) throw new OhttpError("keyConfig.malformed", "seed shorter than 32 bytes")
  const kem = p256()
  return gatewayKey(keyId, await kem.deriveKeyPair(seed), kem)
}

/**
 * Opens a `message/ohttp-req` body with the key its key id names (RFC 9458 §4.3). Keys that share
 * a key id and KEM are refused.
 */
export async function decapsulateRequest(
  keys: readonly GatewayKey[],
  encapsulated: Uint8Array,
): Promise<GatewayRequest> {
  return decapsulateWith(p256(), keys, encapsulated)
}

/** `responseNonce` replaces the random response nonce; only the RFC vectors pass it. */
export async function decapsulateWith(
  kem: KemInterface,
  keys: readonly GatewayKey[],
  encapsulated: Uint8Array,
  responseNonce?: Uint8Array,
): Promise<GatewayRequest> {
  checkUnique(keys.map((k) => k.config))
  const r = new Reader(encapsulated, "request.malformed")
  const header = r.take(HEADER_SIZE)
  const h = new Reader(header, "request.malformed")
  const keyId = h.u8()
  const kemId = h.u16()
  const kdfId = h.u16()
  const aeadId = h.u16()
  const key = keys.find((k) => k.config.keyId === keyId && k.config.kemId === kemId)
  if (key === undefined || kemId !== kem.id) throw new OhttpError("request.unknownKey")
  if (
    kdfId !== KDF_HKDF_SHA256 ||
    aeadId !== AEAD_AES_128_GCM ||
    !key.config.algorithms.some((a) => a.kdfId === kdfId && a.aeadId === aeadId)
  ) {
    throw new OhttpError("request.unsupportedSuite")
  }
  const enc = r.take(kem.encSize).slice()
  const ct = r.rest()
  if (ct.length < TAG_SIZE) throw new OhttpError("request.malformed", "truncated")
  const suite = hpkeSuite(kem)
  const opened = await (async () => {
    const context = await suite.createRecipientContext({
      recipientKey: key.keyPair,
      enc,
      info: requestInfo(header),
    })
    return { context, request: new Uint8Array(await context.open(ct)) }
  })().catch((cause) => {
    throw new OhttpError("request.openFailed", String(cause))
  })
  const { context, request } = opened
  return {
    keyId,
    request,
    sealResponse: (response) =>
      sealResponse(
        context,
        enc,
        response,
        responseNonce ?? crypto.getRandomValues(new Uint8Array(RESPONSE_NONCE_SIZE)),
      ),
  }
}

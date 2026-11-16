import {
  Aes128Gcm,
  CipherSuite,
  DhkemP256HkdfSha256,
  HkdfSha256,
  type KemInterface,
} from "@hpke/core"

/** The one HPKE suite this package speaks: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-128-GCM. */
export const KEM_P256_HKDF_SHA256 = 0x0010
export const KDF_HKDF_SHA256 = 0x0001
export const AEAD_AES_128_GCM = 0x0001

export const MEDIA_TYPE_KEYS = "application/ohttp-keys"
export const MEDIA_TYPE_REQUEST = "message/ohttp-req"
export const MEDIA_TYPE_RESPONSE = "message/ohttp-res"

/** A field the gateway sets on its own refusals; it never passes a target's. */
export const REFUSAL_FIELD = "ohttp-refusal"

/** AES-128-GCM key and nonce sizes. */
export const NK = 16
export const NN = 12
export const TAG_SIZE = 16
/** DHKEM(P-256) Nenc: an uncompressed point. */
export const P256_ENC_SIZE = 65

/** The KEM and the randomness that sealing takes. The RFC vectors pass fixed ones. */
export interface Primitives {
  readonly kem: KemInterface
  /** A fixed ephemeral key pair for the vectors; without it HPKE generates one. */
  readonly ephemeralKey?: () => Promise<CryptoKeyPair>
  readonly randomBytes: (length: number) => Uint8Array
}

/** An HPKE suite with the fixed KDF and AEAD. */
export function hpkeSuite(kem: KemInterface): CipherSuite {
  return new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes128Gcm() })
}

export function p256(): KemInterface {
  return new DhkemP256HkdfSha256()
}

export function p256Primitives(): Primitives {
  return {
    kem: p256(),
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
  }
}

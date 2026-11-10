import { concat, u16 } from "./bytes.js"
import { OhttpError } from "./errors.js"
import { type KeyConfig, checkKey, supportsSuite } from "./keyConfig.js"
import { openResponse, requestInfo } from "./response.js"
import {
  AEAD_AES_128_GCM,
  KDF_HKDF_SHA256,
  type Primitives,
  hpkeSuite,
  p256Primitives,
} from "./suite.js"

/** A sealed request and the means to open its one response. */
export interface ClientRequest {
  /** The `message/ohttp-req` body. */
  readonly encapsulated: Uint8Array
  /** Opens the `message/ohttp-res` body that answers this request. */
  openResponse(encapsulatedResponse: Uint8Array): Promise<Uint8Array>
}

/** Seals a binary HTTP request to the gateway key in `config` (RFC 9458 §4.3). */
export async function encapsulateRequest(
  config: KeyConfig,
  request: Uint8Array,
): Promise<ClientRequest> {
  if (!supportsSuite(config)) throw new OhttpError("keyConfig.unsupported")
  checkKey(config)
  return encapsulateWith(p256Primitives(), config, request)
}

export async function encapsulateWith(
  { kem, ephemeralKey }: Primitives,
  config: KeyConfig,
  request: Uint8Array,
): Promise<ClientRequest> {
  const suite = hpkeSuite(kem)
  const header = concat(
    Uint8Array.of(config.keyId),
    u16(config.kemId),
    u16(KDF_HKDF_SHA256),
    u16(AEAD_AES_128_GCM),
  )
  const recipientPublicKey = await kem.deserializePublicKey(config.publicKey).catch((cause) => {
    throw new OhttpError("keyConfig.malformed", "public key", { cause })
  })
  const context = await suite.createSenderContext({
    recipientPublicKey,
    info: requestInfo(header),
    ...(ephemeralKey === undefined ? {} : { ekm: await ephemeralKey() }),
  })
  const enc = new Uint8Array(context.enc)
  const ct = new Uint8Array(await context.seal(request))
  return {
    encapsulated: concat(header, enc, ct),
    openResponse: (encapsulatedResponse) => openResponse(context, enc, encapsulatedResponse),
  }
}

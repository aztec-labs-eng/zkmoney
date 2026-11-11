/**
 * A WebAuthn authenticator in page code, for the dev build's virtual passkey: each credential is a
 * P-256 key with a PRF secret, and each answer carries the bytes a browser returns, so the wallet's
 * ceremony reads it as it reads a real one. Its PRF matches iCloud Keychain's: the browser's
 * WebAuthn PRF hash, then the credential's HMAC, the same on every route.
 */
import { p256 } from "@noble/curves/p256"
import { hmac } from "@noble/hashes/hmac"
import { sha256 } from "@noble/hashes/sha256"
import {
  base64UrlToBytes,
  bytesToBase64Url,
  contextualize,
  hexToBytes,
  type PasskeyHint,
} from "@obsidion/passkey-web"

/** One stored passkey. Every byte field is base64url. */
export type VirtualCredential = {
  id: string
  rpId: string
  userName: string
  userHandle: string
  /** The P-256 private scalar. */
  privateKey: string
  /** The key each PRF evaluation is an HMAC under. */
  prfSecret: string
  /** The route it was made over: a security key's passkey never leaves the key. */
  route: PasskeyHint
}

/** A `PublicKeyCredential` as a browser hands it to the page. */
export type VirtualPublicKeyCredential = {
  id: string
  rawId: ArrayBuffer
  type: "public-key"
  authenticatorAttachment: AuthenticatorAttachment
  response: Record<string, unknown>
  getClientExtensionResults(): Record<string, unknown>
}

/** What each route answers as: this device's own passkey, a phone's over QR, or a key over USB. */
const ROUTES: Record<
  PasskeyHint,
  { attachment: AuthenticatorAttachment; transports: AuthenticatorTransport[]; synced: boolean }
> = {
  "client-device": { attachment: "platform", transports: ["hybrid", "internal"], synced: true },
  "hybrid": { attachment: "cross-platform", transports: ["hybrid", "internal"], synced: true },
  "security-key": { attachment: "cross-platform", transports: ["usb"], synced: false },
}

/** The routes a credential answers over. */
export function routesOf(credential: Pick<VirtualCredential, "route">): readonly PasskeyHint[] {
  return credential.route === "security-key" ? ["security-key"] : ["client-device", "hybrid"]
}

export const ES256 = -7
const UP = 0x01
const UV = 0x04
const BE = 0x08
const BS = 0x10
const AT = 0x40
const P256_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
])
const text = new TextEncoder()

function concat(...parts: ArrayLike<number>[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

export const bytesOf = (source: BufferSource): Uint8Array =>
  ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    : new Uint8Array(source)

/** A copy in a buffer of its own, as the browser hands out. */
const bufferOf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer

type Cbor = number | string | Uint8Array | readonly (readonly [Cbor, Cbor])[]

function cborHead(major: number, length: number): number[] {
  if (length < 24) return [(major << 5) | length]
  if (length < 0x100) return [(major << 5) | 24, length]
  return [(major << 5) | 25, length >> 8, length & 0xff]
}

/** Definite-length CBOR; a map is its entries in order. */
function cbor(value: Cbor): Uint8Array {
  if (typeof value === "number") {
    return Uint8Array.from(value < 0 ? cborHead(1, -1 - value) : cborHead(0, value))
  }
  if (typeof value === "string") {
    const encoded = text.encode(value)
    return concat(cborHead(3, encoded.length), encoded)
  }
  if (value instanceof Uint8Array) return concat(cborHead(2, value.length), value)
  return concat(cborHead(5, value.length), ...value.flatMap(([k, v]) => [cbor(k), cbor(v)]))
}

function clientData(
  type: "webauthn.create" | "webauthn.get",
  challenge: BufferSource,
  origin: string,
) {
  const json = { type, challenge: bytesToBase64Url(bytesOf(challenge)), origin, crossOrigin: false }
  return text.encode(JSON.stringify(json))
}

function flagsFor(route: PasskeyHint): number {
  return UP | UV | (ROUTES[route].synced ? BE | BS : 0)
}

/** The 37-byte header: the RP's hash, the flags and a zero counter, as a synced passkey keeps. */
function authDataHeader(rpId: string, flags: number): Uint8Array {
  return concat(sha256(text.encode(rpId)), [flags, 0, 0, 0, 0])
}

type PrfInputs = { prf?: { eval?: { first?: BufferSource; second?: BufferSource } } }

async function prfResults(
  credential: VirtualCredential,
  extensions: AuthenticationExtensionsClientInputs | undefined,
) {
  const salts = (extensions as PrfInputs | undefined)?.prf?.eval
  if (!salts?.first) return undefined
  const secret = base64UrlToBytes(credential.prfSecret)
  const evaluate = async (salt: BufferSource) =>
    bufferOf(hmac(sha256, secret, await contextualize(bytesOf(salt))))
  return {
    first: await evaluate(salts.first),
    ...(salts.second ? { second: await evaluate(salts.second) } : {}),
  }
}

/** A new passkey for `options`, made over `route`. */
export function newCredential(
  options: PublicKeyCredentialCreationOptions,
  rpId: string,
  route: PasskeyHint,
): VirtualCredential {
  return {
    id: bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16))),
    rpId,
    userName: options.user.name,
    userHandle: bytesToBase64Url(bytesOf(options.user.id)),
    privateKey: bytesToBase64Url(p256.utils.randomPrivateKey()),
    prfSecret: bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    route,
  }
}

/**
 * The registration response a browser returns for `credential` under `attestation: "none"`, naming
 * the provider `aaguid`.
 */
export async function attestationFor(
  credential: VirtualCredential,
  options: PublicKeyCredentialCreationOptions,
  origin: string,
  aaguid: string,
): Promise<VirtualPublicKeyCredential> {
  const id = base64UrlToBytes(credential.id)
  const point = p256.getPublicKey(base64UrlToBytes(credential.privateKey), false)
  const coseKey = cbor([
    [1, 2],
    [3, ES256],
    [-1, 1],
    [-2, point.slice(1, 33)],
    [-3, point.slice(33)],
  ])
  const authData = concat(
    authDataHeader(credential.rpId, flagsFor(credential.route) | AT),
    hexToBytes(aaguid.replaceAll("-", "")),
    [id.length >> 8, id.length & 0xff],
    id,
    coseKey,
  )
  const attestationObject = cbor([
    ["fmt", "none"],
    ["attStmt", []],
    ["authData", authData],
  ])
  const route = ROUTES[credential.route]
  const prf = await prfResults(credential, options.extensions)
  return {
    id: credential.id,
    rawId: bufferOf(id),
    type: "public-key",
    authenticatorAttachment: route.attachment,
    response: {
      clientDataJSON: bufferOf(clientData("webauthn.create", options.challenge, origin)),
      attestationObject: bufferOf(attestationObject),
      getAuthenticatorData: () => bufferOf(authData),
      getPublicKey: () => bufferOf(concat(P256_SPKI_PREFIX, point)),
      getPublicKeyAlgorithm: () => ES256,
      getTransports: () => [...route.transports],
    },
    getClientExtensionResults: () => ({
      prf: { enabled: true, ...(prf ? { results: prf } : {}) },
      credProps: { rk: true },
    }),
  }
}

/**
 * The authentication response a browser returns when `credential` answers over `route`: a
 * randomized ECDSA signature over the authenticator data and the client data's hash, either S.
 */
export async function assertionFor(
  credential: VirtualCredential,
  options: PublicKeyCredentialRequestOptions,
  route: PasskeyHint,
  origin: string,
): Promise<VirtualPublicKeyCredential> {
  const authenticatorData = authDataHeader(credential.rpId, flagsFor(route))
  const clientDataJSON = clientData("webauthn.get", options.challenge, origin)
  const digest = sha256(concat(authenticatorData, sha256(clientDataJSON)))
  const signature = p256.sign(digest, base64UrlToBytes(credential.privateKey), {
    lowS: false,
    extraEntropy: true,
  })
  const prf = await prfResults(credential, options.extensions)
  return {
    id: credential.id,
    rawId: bufferOf(base64UrlToBytes(credential.id)),
    type: "public-key",
    authenticatorAttachment: ROUTES[route].attachment,
    response: {
      clientDataJSON: bufferOf(clientDataJSON),
      authenticatorData: bufferOf(authenticatorData),
      signature: bufferOf(signature.toDERRawBytes()),
      userHandle: bufferOf(base64UrlToBytes(credential.userHandle)),
    },
    getClientExtensionResults: () => (prf ? { prf: { results: prf } } : {}),
  }
}

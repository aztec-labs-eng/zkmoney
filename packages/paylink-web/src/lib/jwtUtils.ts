/**
 * Browser-compatible JWT utilities for the claim flow.
 *
 * Self-contained copy of the functions from aztec-contracts/src/email/utils.ts
 * and aztec-contracts/src/email/PublicKeyRegistry.ts, without Node.js-only deps.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"
import { Fr } from "@aztec/aztec.js/fields"
import type { FieldLike } from "@aztec/aztec.js/abi"

// ── Constants ─────────────────────────────────────────────────────────────────

const JWT_HEADER_MAX_LEN = 256
const JWT_PAYLOAD_JSON_MAX_LEN = 768
const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
const JWT_HEADER_AND_PAYLOAD_MAX_LEN = JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN // 1281
const JWT_SUB_MAX_LEN = 64
const EMAIL_LEN = 64
const LIMBS_LEN = 18
const LIMB_BITS = 120n

// ── Types ─────────────────────────────────────────────────────────────────────

export type EncodedJwtInput = {
  header_and_payload: (bigint | number)[]
  base64_decode_offset: bigint | number
  signature_limbs: (bigint | number)[]
  public_key_e: bigint | number
  public_key_limbs: (bigint | number)[]
  public_key_redc_limbs: (bigint | number)[]
  nonce_preimage: FieldLike
}

export interface JwtInput {
  header_and_payload: { storage: number[]; len: number }
  base64_decode_offset: number
  signature_limbs: string[]
  public_key_e: string
  public_key_limbs: string[]
  public_key_redc_limbs: string[]
  nonce_preimage: bigint
}

type PublicKey = {
  kid: string
  n: string
  e: string
  limbs: {
    public_key_limbs: string[]
    public_key_redc_limbs: string[]
  }
  jwk_id?: `0x${string}`
}

// ── computeNonce ──────────────────────────────────────────────────────────────

export function computeNonce(nonce_preimage: bigint, address: bigint): string {
  return poseidon2Hash([nonce_preimage, address]).toString(10)
}

// ── encodeJwtInput ────────────────────────────────────────────────────────────

export function encodeJwtInput(input: JwtInput): EncodedJwtInput {
  return {
    header_and_payload: input.header_and_payload.storage.slice(0, input.header_and_payload.len),
    base64_decode_offset: input.base64_decode_offset,
    signature_limbs: input.signature_limbs.map((x) => BigInt(x)),
    public_key_e: BigInt(input.public_key_e),
    public_key_limbs: input.public_key_limbs.map((x) => BigInt(x)),
    public_key_redc_limbs: input.public_key_redc_limbs.map((x) => BigInt(x)),
    nonce_preimage: new Fr(input.nonce_preimage),
  }
}

// ── Base64url helpers (replacing 'ox' library) ────────────────────────────────

function base64urlToBytes(b64url: string): Uint8Array {
  // Convert base64url to standard base64
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/")
  while (b64.length % 4 !== 0) b64 += "="
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function base64urlToString(b64url: string): string {
  return new TextDecoder().decode(base64urlToBytes(b64url))
}

function base64urlToBigInt(b64url: string): bigint {
  const bytes = base64urlToBytes(b64url)
  let result = 0n
  for (const byte of bytes) result = (result << 8n) + BigInt(byte)
  return result
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let result = 0n
  for (const byte of bytes) result = (result << 8n) + BigInt(byte)
  return result
}

function stringToBytes(str: string): number[] {
  return Array.from(new TextEncoder().encode(str))
}

// ── BigNum helpers (replacing BigNumParamGen) ─────────────────────────────────

function splitInto120BitLimbs(input: bigint, numBits: number): bigint[] {
  const numLimbs = Math.ceil(numBits / 120)
  const mask = (1n << LIMB_BITS) - 1n
  const limbs: bigint[] = []
  let x = input
  for (let i = 0; i < numLimbs; i++) {
    limbs.push(x & mask)
    x >>= LIMB_BITS
  }
  return limbs
}

function computeBarrettReductionParameter(modulus: bigint, numBits: number): bigint {
  const exponent = 2n * BigInt(numBits) + 6n
  return (1n << exponent) / modulus
}

function bnToLimbStrArray(input: bigint | string, numBits: number): string[] {
  const bn = typeof input === "bigint" ? input : BigInt(input.startsWith("0x") ? input : "0x" + input)
  return splitInto120BitLimbs(bn, numBits).map((x) => {
    let hex = x.toString(16)
    if (hex.length % 2 !== 0) hex = "0" + hex
    return "0x" + hex
  })
}

// ── Array padding helper (replacing @shield-labs/utils) ───────────────────────

function arrayPadEnd<T>(arr: T[], maxLen: number, fill: T): T[] {
  const result = [...arr]
  while (result.length < maxLen) result.push(fill)
  return result
}

function toBoundedVec(arr: number[], maxLen: number) {
  return { storage: arrayPadEnd(arr, maxLen, 0), len: arr.length }
}

// ── JWT parsing (replacing zod + ox) ──────────────────────────────────────────

function splitJwt(jwt: string): [string, string, string] {
  const parts = jwt.split(".")
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error("Invalid JWT")
  }
  return [parts[0], parts[1], parts[2]]
}

function decodeJwt(jwt: string) {
  const [headerB64, payloadB64] = splitJwt(jwt)
  const header = JSON.parse(base64urlToString(headerB64)) as { kid: string }
  const payload = JSON.parse(base64urlToString(payloadB64)) as {
    aud: string
    sub: string
    iss: string
    iat: number
    email: string
  }
  return { header, payload }
}

function stringToFixedByteArray(str: string, length: number): Uint8Array {
  const encoded = new TextEncoder().encode(str)
  const fixed = new Uint8Array(length)
  fixed.set(encoded.slice(0, length))
  return fixed
}

function bytesToFields(bytes: Uint8Array): bigint[] {
  return Array.from(bytes, (b) => BigInt(b))
}

// ── PublicKeyRegistry ─────────────────────────────────────────────────────────

export class PublicKeyRegistry {
  private computeBarrettRedcLimbs(modulus: bigint): string[] {
    const barrettParam = computeBarrettReductionParameter(modulus, 2048)
    const limbs = splitInto120BitLimbs(barrettParam, 2048)
    return limbs.map((x) => {
      let hex = x.toString(16)
      if (hex.length % 2 !== 0) hex = "0" + hex
      return "0x" + hex
    })
  }

  async deriveJwkId(n: Uint8Array, e: Uint8Array): Promise<`0x${string}`> {
    const publicKey = bytesToBigInt(n)
    const eBigInt = bytesToBigInt(e)
    const limbs = {
      public_key_limbs: bnToLimbStrArray(publicKey, 2048),
      public_key_redc_limbs: this.computeBarrettRedcLimbs(publicKey),
    }
    const allLimbs: bigint[] = [
      ...limbs.public_key_limbs.map((x) => BigInt(x)),
      ...limbs.public_key_redc_limbs.map((x) => BigInt(x)),
      eBigInt,
    ]
    const hash = poseidon2Hash(allLimbs)
    return ("0x" + hash.toString(16).padStart(64, "0")) as `0x${string}`
  }

  async getPublicKeyByJwt(jwt: string): Promise<PublicKey> {
    const decoded = decodeJwt(jwt)
    const publicKeys = await this.getPublicKeys()
    const key = publicKeys.find((k) => k.kid === decoded.header.kid)
    if (!key) throw new Error("Public key not found for JWT")
    const jwk_id = await this.deriveJwkId(base64urlToBytes(key.n), base64urlToBytes(key.e))
    return { ...key, jwk_id }
  }

  async getPublicKeys(): Promise<PublicKey[]> {
    const [google, apple] = await Promise.all([
      this.getPublicKeysByUrl("https://www.googleapis.com/oauth2/v3/certs"),
      this.getPublicKeysByUrl("https://appleid.apple.com/auth/keys"),
    ])
    return [...google, ...apple]
  }

  private async getPublicKeysByUrl(url: string): Promise<PublicKey[]> {
    const response = await fetch(url)
    const data = (await response.json()) as { keys: { kid: string; n: string; e: string }[] }
    return Promise.all(
      data.keys.map(async (key) => {
        const publicKey = base64urlToBigInt(key.n)
        const limbs = {
          public_key_limbs: bnToLimbStrArray(publicKey, 2048),
          public_key_redc_limbs: this.computeBarrettRedcLimbs(publicKey),
        }
        const jwk_id = await this.deriveJwkId(base64urlToBytes(key.n), base64urlToBytes(key.e))
        return { kid: key.kid, n: key.n, e: key.e, limbs, jwk_id } as PublicKey
      }),
    )
  }
}

// ── prepareJwtFromProvider ────────────────────────────────────────────────────

export async function prepareJwtFromProvider(
  jwt: string,
  nonce_preimage: bigint,
  publicKeyRegistry: PublicKeyRegistry,
  _provider: "google" | "apple",
): Promise<{
  input: JwtInput
  subHash: bigint
  emailHash: bigint
  email: string
  jwk_id: `0x${string}`
}> {
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)

  const headerBytes = stringToBytes(headerBase64Url)
  const base64_decode_offset = headerBytes.length + 1

  const header_and_payload = toBoundedVec(
    stringToBytes(`${headerBase64Url}.${payloadBase64Url}`),
    JWT_HEADER_AND_PAYLOAD_MAX_LEN,
  )

  const sigBytes = base64urlToBytes(signatureBase64Url)
  const sigBigInt = bytesToBigInt(sigBytes)
  const signature_limbs = bnToLimbStrArray(sigBigInt, sigBytes.length * 8)

  const jwtDecoded = decodeJwt(jwt)
  const publicKey = await publicKeyRegistry.getPublicKeyByJwt(jwt)
  const jwk_id = publicKey.jwk_id!

  const sub = jwtDecoded.payload.sub
  const subBytes = stringToFixedByteArray(sub, JWT_SUB_MAX_LEN)
  const subHash = poseidon2Hash(bytesToFields(subBytes))

  const email = jwtDecoded.payload.email
  const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const emailHash = poseidon2Hash(bytesToFields(emailBytes))

  const eBytes = base64urlToBytes(publicKey.e)
  const eBigInt = bytesToBigInt(eBytes)

  const input: JwtInput = {
    header_and_payload,
    base64_decode_offset,
    signature_limbs,
    public_key_e: eBigInt.toString(),
    public_key_limbs: publicKey.limbs.public_key_limbs,
    public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
    nonce_preimage,
  }

  return { input, subHash, emailHash, email, jwk_id }
}

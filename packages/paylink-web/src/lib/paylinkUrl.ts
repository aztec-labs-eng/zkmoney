/**
 * Browser-compatible paylink URL generator.
 *
 * Mirrors the encryption / storage logic from PaylinkService.generatePaymentLink()
 * but uses Web Crypto API instead of Node.js crypto.
 */

import { encodeArguments, FieldLike, FunctionAbi } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { Base64, Bytes, Hex } from "ox"
import { utils } from "@shield-labs/utils"
import { z } from "zod"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { assert } from "ts-essentials"

const DOMAIN = "http://localhost:5173"

export interface BridgePaylinkData {
  secret: FieldLike
  initHash: FieldLike
  amount: bigint
  paylinkType?: string
}

/**
 * Encrypt paylink data, store it on the paylink storage server,
 * and return a claim URL in the form:
 *   https://claim.zk.money/{hash_base64}#{aesKey_base64}
 */
export async function generatePaylinkUrl(
  params: BridgePaylinkData,
  storageBaseUrl: string,
): Promise<string> {
  // 1. Generate 16-byte AES key
  const aesKey = crypto.getRandomValues(new Uint8Array(16))

  // 2. Build JSON payload (matches PaylinkService.encryptPaylinkData shape)
  const plaintext = new TextEncoder().encode(
    JSON.stringify({
      secret: params.secret.toString(),
      initHash: params.initHash.toString(),
      paylinkType: params.paylinkType || "l1SendToEmail",
      amount: params.amount.toString(),
    }),
  )
  console.log("plaintext: ", plaintext)

  // 3. Encrypt with AES-128-CBC using Web Crypto
  const iv = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey("raw", aesKey, { name: "AES-CBC" }, false, ["encrypt"])

  // PKCS7 padding is handled automatically by Web Crypto AES-CBC
  const encryptedBuf = await crypto.subtle.encrypt({ name: "AES-CBC", iv }, key, plaintext)
  const encrypted = new Uint8Array(encryptedBuf)

  // Prepend IV to encrypted data (needed for decryption, matches PaylinkService)
  const encryptedData = new Uint8Array(iv.length + encrypted.length)
  encryptedData.set(iv, 0)
  encryptedData.set(encrypted, iv.length)

  // 4. SHA-256 hash, truncate to 14 bytes → hex (matches hashAndTruncate)
  const hashBuf = await crypto.subtle.digest("SHA-256", encryptedData)
  const truncated = new Uint8Array(hashBuf).slice(0, 14)
  const hash = Array.from(truncated)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")

  // 5. POST to storage server
  const encryptedDataBase64 = uint8ToBase64(encryptedData)

  const res = await fetch(`${storageBaseUrl}/paylink/store`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hash, encryptedData: encryptedDataBase64 }),
  })
  if (!res.ok) {
    throw new Error(`Paylink storage error: ${res.status} ${await res.text()}`)
  }

  // 6. Build URL: domain/claim?d={hash_base64url}#{aesKey_base64url}
  const hashEncoded = uint8ToBase64url(truncated)
  const keyEncoded = uint8ToBase64url(aesKey)

  return `${DOMAIN}/claim?d=${hashEncoded}#${keyEncoded}`
}

export interface ParsedPaylinkData {
  secret: string
  initHash: string
  paylinkType: string
  amount: string
}

/**
 * Decrypt a paylink claim URL back into its original data.
 *
 * URL format: https://claim.zk.money/{hash_base64}#{aesKey_base64}
 *
 * Mirrors PaylinkService.parsePaylinkUrl() using Web Crypto API.
 */
export async function parsePaylinkUrl(
  url: string,
  storageBaseUrl: string,
): Promise<ParsedPaylinkData> {
  // 1. Parse URL → extract hash from query param 'd' and key from fragment
  const urlObj = new URL(url)
  const hashEncoded = urlObj.searchParams.get("d")
  const keyEncoded = urlObj.hash.substring(1) // Remove '#' prefix

  if (!hashEncoded || !keyEncoded) {
    throw new Error("Invalid paylink URL: missing hash or key")
  }

  // 2. Base64url-decode hash → hex → fetch encrypted data from storage
  const hashBytes = base64urlToUint8(hashEncoded)
  const hash = Array.from(hashBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")

  const res = await fetch(`${storageBaseUrl}/paylink/${hash}`)
  if (!res.ok) {
    throw new Error(`Paylink fetch error: ${res.status} ${await res.text()}`)
  }
  const { encryptedData: encryptedDataBase64 } = (await res.json()) as {
    encryptedData: string
  }
  const encryptedData = base64ToUint8(encryptedDataBase64)

  // 3. Verify SHA-256 hash matches (truncate to 14 bytes)
  const hashBuf = await crypto.subtle.digest("SHA-256", new Uint8Array(encryptedData))
  const computedHash = Array.from(new Uint8Array(hashBuf).slice(0, 14))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
  if (computedHash !== hash) {
    throw new Error("Hash verification failed - data may be corrupted")
  }

  // 4. Decrypt with AES-128-CBC via Web Crypto (first 16 bytes = IV)
  const aesKey = new Uint8Array(base64urlToUint8(keyEncoded))
  const iv = new Uint8Array(encryptedData.slice(0, 16))
  const ciphertext = new Uint8Array(encryptedData.slice(16))

  const key = await crypto.subtle.importKey("raw", aesKey, { name: "AES-CBC" }, false, ["decrypt"])
  const decryptedBuf = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, key, ciphertext)

  // 5. JSON.parse → return ParsedPaylinkData
  const json = new TextDecoder().decode(decryptedBuf)
  const data = JSON.parse(json) as ParsedPaylinkData
  console.log("data: ", data)
  return data
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (const b of bytes) {
    binary += String.fromCharCode(b)
  }
  return btoa(binary)
}

function uint8ToBase64url(bytes: Uint8Array): string {
  return uint8ToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function base64urlToUint8(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/")
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4)
  return base64ToUint8(padded)
}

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
  /** Byte offset into header_and_payload where the payload base64url starts (index after the '.') */
  base64_decode_offset: number
  signature_limbs: string[]
  public_key_e: string
  public_key_limbs: string[]
  public_key_redc_limbs: string[]
  /** Random field element r such that poseidon2(r, address) equals the JWT nonce claim. */
  nonce_preimage: bigint
}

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

// JWT structure constants - keep in sync with Noir JWTInput struct
export const JWT_NONCE_LEN = 64
export const JWT_HEADER_MAX_LEN = 256
export const JWT_PAYLOAD_JSON_MAX_LEN = 768
export const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
export const JWT_HEADER_AND_PAYLOAD_MAX_LEN = JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN // 1281
const JWT_SUB_MAX_LEN = 64
const JWT_AUD_MAX_LEN = 128
const JWT_ISS_MAX_LEN = 32
export const EMAIL_LEN = 64
export const LIMBS_LEN = 18

/**
 * Serialize JwtInput into the exact field array that Noir `JWTInput::deserialize([Field; N])` expects.
 *
 * Uses `encodeArguments` with a manually specified ABI type matching the Noir struct definition
 * (bounded vec storage+len, fixed arrays, u128 limbs, etc.).
 *
 * @throws Error if JWT input validation fails
 */
export function serializeJwtInputToFields(input: JwtInput): Fr[] {
  // Validate input structure
  assert(
    input.header_and_payload.storage.length === JWT_HEADER_AND_PAYLOAD_MAX_LEN,
    `header_and_payload.storage must have length ${JWT_HEADER_AND_PAYLOAD_MAX_LEN}`,
  )
  assert(
    input.signature_limbs.length === LIMBS_LEN,
    `signature_limbs must have length ${LIMBS_LEN}`,
  )
  assert(
    input.public_key_limbs.length === LIMBS_LEN,
    `public_key_limbs must have length ${LIMBS_LEN}`,
  )
  assert(
    input.public_key_redc_limbs.length === LIMBS_LEN,
    `public_key_redc_limbs must have length ${LIMBS_LEN}`,
  )

  const jwtArg = {
    header_and_payload: {
      storage: input.header_and_payload.storage,
      len: input.header_and_payload.len,
    },
    base64_decode_offset: input.base64_decode_offset,
    signature_limbs: input.signature_limbs.map((x) => BigInt(x)),
    public_key_e: BigInt(input.public_key_e),
    public_key_limbs: input.public_key_limbs.map((x) => BigInt(x)),
    public_key_redc_limbs: input.public_key_redc_limbs.map((x) => BigInt(x)),
    nonce_preimage: new Fr(input.nonce_preimage),
  }

  // Minimal ABI wrapper for encoding this struct into a field sequence.
  const abi = {
    name: "jwt_input_serialize",
    ...JWT_ABI_BASE_PROPS,
    parameters: [{ name: "jwt", type: JWT_INPUT_ABI_TYPE }],
  } as unknown as FunctionAbi

  const encoded = encodeArguments(abi, [jwtArg])
  // encodeArguments returns FieldLike[], but we want Fr[] for Capsule values.
  return encoded.map((x: unknown) => {
    if (x instanceof Fr) return x
    if (typeof x === "bigint" || typeof x === "number") return new Fr(x)
    if (typeof x === "string") return Fr.fromHexString(x as `0x${string}`)
    throw new Error(`Unexpected type in encoded JWT fields: ${typeof x}`)
  })
}

const JWT_ABI_BASE_PROPS = {
  isInitializer: false,
  functionType: "private" as const,
  isInternal: false,
  isStatic: false,
  returnTypes: [] as never[],
  errorTypes: {} as Record<string, never>,
}

/**
 * ABI type definition for JWTInput struct.
 * Keep in sync with Noir jwt::verifyJwt::JWTInput.
 */
export const JWT_INPUT_ABI_TYPE = {
  kind: "struct",
  path: "jwt::verifyJwt::JWTInput",
  fields: [
    {
      name: "header_and_payload",
      type: {
        kind: "struct",
        path: "jwt::verifyJwt::BoundedVec_u8",
        fields: [
          {
            name: "storage",
            type: {
              kind: "array",
              length: JWT_HEADER_AND_PAYLOAD_MAX_LEN,
              type: { kind: "integer", sign: "unsigned", width: 8 },
            },
          },
          {
            name: "len",
            type: { kind: "integer", sign: "unsigned", width: 32 },
          },
        ],
      },
    },
    { name: "base64_decode_offset", type: { kind: "integer", sign: "unsigned", width: 32 } },
    {
      name: "signature_limbs",
      type: {
        kind: "array",
        length: LIMBS_LEN,
        type: { kind: "integer", sign: "unsigned", width: 128 },
      },
    },
    { name: "public_key_e", type: { kind: "integer", sign: "unsigned", width: 128 } },
    {
      name: "public_key_limbs",
      type: {
        kind: "array",
        length: LIMBS_LEN,
        type: { kind: "integer", sign: "unsigned", width: 128 },
      },
    },
    {
      name: "public_key_redc_limbs",
      type: {
        kind: "array",
        length: LIMBS_LEN,
        type: { kind: "integer", sign: "unsigned", width: 128 },
      },
    },
    { name: "nonce_preimage", type: { kind: "field" } },
  ],
} as const

/**
 * Compute the OAuth nonce string to pass to the provider before the auth redirect.
 * nonce = poseidon2(nonce_preimage, address).toString(10)
 *
 * @param nonce_preimage - Random field element r (generate once, store until JWT comes back)
 * @param address - The Aztec address that will call the contract
 */
export function computeNonce(nonce_preimage: bigint, address: bigint): string {
  return poseidon2Hash([nonce_preimage, address]).toString(10)
}

export type JwtProvider = "google" | "apple"

export async function prepareJwtFromProvider(
  jwt: string,
  nonce_preimage: bigint,
  publicKeyRegistry: PublicKeyRegistry,
  provider: JwtProvider,
): Promise<{
  input: JwtInput
  subHash: bigint
  emailHash: bigint
  email: string
  jwk_id: `0x${string}`
}> {
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)

  const headerBytes = Array.from(Bytes.fromString(headerBase64Url))
  const base64_decode_offset = headerBytes.length + 1 // +1 for the '.' separator

  const header_and_payload = toBoundedVec(
    Array.from(Bytes.fromString(`${headerBase64Url}.${payloadBase64Url}`)),
    JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN,
  )

  const sigHex = Base64.toHex(signatureBase64Url)
  const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)

  const jwtDecoded = provider === "google" ? decodeJwt(jwt) : decodeAppleJwt(jwt)
  const publicKey =
    provider === "google"
      ? await publicKeyRegistry.getPublicKeyByJwt(jwt)
      : await publicKeyRegistry.getPublicKeyByAppleJwt(jwt)

  const jwk_id = publicKey.jwk_id!

  const sub = jwtDecoded.payload.sub
  const subBytes = stringToFixedByteArray(sub, JWT_SUB_MAX_LEN)
  const subHash = poseidon2Hash(bytesToFields(subBytes))

  const email = jwtDecoded.payload.email
  const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const emailHash = poseidon2Hash(bytesToFields(emailBytes))

  // Convert Base64 exponent to bigint
  const eBytes = Base64.toBytes(publicKey.e)
  const eBigInt = Bytes.toBigInt(eBytes)

  const input = {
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

export function decodeJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url] = splitJwt(jwt)
  const header = JSON.parse(Base64.toString(headerBase64Url))
  const payload = JSON.parse(Base64.toString(payloadBase64Url))
  const HeaderSchema = z.object({
    kid: z.string(),
  })
  const PayloadSchema = z.object({
    aud: z.string(),
    sub: z.string(),
    iss: z.string(),
    iat: z.number(),
    email: z.string(),
  })
  return {
    header: HeaderSchema.parse(header),
    payload: PayloadSchema.parse(payload),
  }
}

export function decodeAppleJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url] = splitJwt(jwt)
  const header = JSON.parse(Base64.toString(headerBase64Url))
  const payload = JSON.parse(Base64.toString(payloadBase64Url))
  const HeaderSchema = z.object({
    kid: z.string(),
  })
  const PayloadSchema = z.object({
    iss: z.string(),
    aud: z.string(),
    exp: z.number(),
    iat: z.number(),
    sub: z.string(),
    email: z.string(),
    email_verified: z.boolean(),
    auth_time: z.number(),
  })
  return {
    header: HeaderSchema.parse(header),
    payload: PayloadSchema.parse(payload),
  }
}

/**
 * Calculate c_hash from authorization code
 * c_hash = BASE64URL(leftmost_128_bits(SHA256(authorization_code)))
 */
export function calculateCHash(authorizationCode: string): string {
  const buffer = Buffer.from(authorizationCode)
  const hash = sha256(buffer)
  // Take leftmost 128 bits (16 bytes)
  const leftmost128bits = hash.subarray(0, 16)
  return leftmost128bits.toString("base64url")
}

export function splitJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = jwt.split(".")
  assert(headerBase64Url && payloadBase64Url && signatureBase64Url, "invalid jwt")
  return [headerBase64Url, payloadBase64Url, signatureBase64Url] as const
}

export function toBoundedVec(arr: number[], maxLen: number) {
  const storage = utils.arrayPadEnd(arr, maxLen, 0)
  return { storage, len: arr.length }
}

export function noirPackBytes(arr: number[]) {
  // keep in sync with Noir
  const arrPadded = utils.arrayPadEnd(arr, (Math.floor(arr.length / 31) + 1) * 31, 0)
  const res = []
  for (let i = 0; i < arrPadded.length / 31; i++) {
    const chunk = arrPadded.slice(i * 31, i * 31 + 31)
    res.push(fieldFromBytes(chunk))
  }
  return res

  function fieldFromBytes(bytes: number[]) {
    assert(bytes.length < 32, `fieldFromBytes: N must be less than 32. Got: ${bytes.length}`)
    let asField = 0n
    let offset = 1n
    for (let i = 0; i < bytes.length; i++) {
      asField += BigInt(bytes[i]!) * offset
      offset *= 256n
    }
    return asField
  }
}

export function blockNumberToNoirNonce(blockNumber: string | number | bigint): number[] {
  console.log("blockNumberToNoirNonce", blockNumber)
  const blockStr =
    typeof blockNumber === "string" ? blockNumber.replace("0x", "") : blockNumber.toString()
  console.log("length", blockStr.length)
  const nonceBytes = Array.from(Bytes.fromString(blockStr))
  return utils.arrayPadEnd(nonceBytes, JWT_NONCE_LEN, 0)
}

export function paddedByte32(bytes: Uint8Array): Uint8Array {
  const fixedArray = new Uint8Array(32) // Initializes 64-byte array filled with zeros
  fixedArray.set(bytes.slice(0, 32)) // Truncate if necessary
  return fixedArray
}

/**
 * Converts an email string into a fixed 64-byte Uint8Array.
 * Pads with zeros if shorter, truncates if longer.
 */
export function stringToFixedByteArray(string: string, length: number): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(string) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
  const fixedArray = new Uint8Array(length) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, length)) // Truncate if necessary
  return fixedArray
}

export function bytesToFields(bytes: Uint8Array): bigint[] {
  return Array.from(bytes, (byte) => BigInt(byte))
}

export function processAud(aud: string): `0x${string}` {
  const audBytes = stringToFixedByteArray(aud, JWT_AUD_MAX_LEN)
  const audFields = bytesToFields(audBytes)
  const audHash = poseidon2Hash(audFields)
  return ("0x" + audHash.toString(16).padStart(64, "0")) as `0x${string}`
}

export function emailToFixedByteArray(email: string): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(email) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
  const fixedArray = new Uint8Array(EMAIL_LEN) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, EMAIL_LEN)) // Truncate if necessary
  return fixedArray
}

// barrett.ts
// Corrected to match noir-bignum-paramgen / noir-bignum expectations for RSA moduli:
// - Barrett μ uses overflow bits = 6
// - μ is split into limbs using the MODULUS bit-size (e.g. 2048), producing LIMBS_LEN = ceil(2048/120)=18
// - All limbs are little-endian (least-significant limb first), as in noir-bignum-paramgen

export const LIMB_BITS = 120n

/**
 * Compute the Barrett reduction parameter μ for a modulus n.
 *
 * μ = floor( 2^(2*numBits + overflowBits) / n )
 *
 * NOTE: overflowBits should match noir-bignum implementation (currently 6 for RSA use in your context).
 */
export function computeBarrettReductionParameter(
  modulus: bigint,
  numBits?: number,
  overflowBits: bigint = 6n,
): bigint {
  if (modulus <= 0n) throw new Error("modulus must be positive")

  const actualBits = modulus.toString(2).length

  const k = numBits ?? actualBits
  if (actualBits > k) {
    throw new Error(`Given numBits (${k}) is too small for modulus bitlength (${actualBits})`)
  }

  const exponent = 2n * BigInt(k) + overflowBits
  const multiplicand = 1n << exponent

  return multiplicand / modulus
}

/**
 * Split an integer into 120-bit limbs (little-endian).
 * @param input BigInt to split
 * @param numBits controls limb count: ceil(numBits / 120)
 */
export function splitInto120BitLimbs(input: bigint, numBits: number): bigint[] {
  if (numBits <= 0) throw new Error("numBits must be > 0")

  const numLimbs = Math.floor(numBits / 120) + (numBits % 120 !== 0 ? 1 : 0)
  const mask = (1n << LIMB_BITS) - 1n

  const limbs: bigint[] = []
  let x = input

  for (let i = 0; i < numLimbs; i++) {
    const slice = x & mask
    x >>= LIMB_BITS
    limbs.push(slice)
  }

  return limbs
}

/**
 * Convert a BigInt into a fixed number of 120-bit limb hex strings (little-endian).
 * This is what you want for modulus limbs: LIMBS_LEN = ceil(numBits/120).
 */
export function bnToLimbStrArray(input: bigint | string, numBits?: number): string[] {
  const bn = toBigInt(input)
  const actualBits = bn.toString(2).length

  const k = numBits ?? actualBits
  if (actualBits > k) {
    throw new Error(`Given numBits (${k}) is too small for value bitlength (${actualBits})`)
  }

  const limbs = splitInto120BitLimbs(bn, k)
  return limbs.map(to0xHexEvenLength)
}

/**
 * Compute μ and return a fixed-length limb array whose length matches the modulus limbs.
 *
 * IMPORTANT: We split μ using `numBits` (e.g. 2048), not μ's own bit length.
 * This matches noir-bignum-paramgen which truncates μ to the lowest `numBits`.
 */
export function bnToRedcLimbStrArray(
  modulus: bigint | string,
  numBits: number,
  overflowBits: bigint = 6n,
): string[] {
  const n = toBigInt(modulus)
  const mu = computeBarrettReductionParameter(n, numBits, overflowBits)

  // Split μ into LIMBS_LEN limbs, where LIMBS_LEN = ceil(numBits/120)
  const limbs = splitInto120BitLimbs(mu, numBits)
  return limbs.map(to0xHexEvenLength)
}

/**
 * Convenience: compute both arrays for an RSA modulus.
 * - public_key_limbs: modulus split into LIMBS_LEN limbs
 * - public_key_redc_limbs: μ split into LIMBS_LEN limbs (truncated)
 */
export function makeRsa2048Params(modulus: bigint | string) {
  const numBits = 2048
  return {
    public_key_limbs: bnToLimbStrArray(modulus, numBits),
    public_key_redc_limbs: bnToRedcLimbStrArray(modulus, numBits, 6n),
  }
}

/* ---------------- helpers ---------------- */

function toBigInt(input: bigint | string): bigint {
  if (typeof input === "bigint") return input

  const cleanHex = input.toLowerCase().startsWith("0x") ? input.slice(2) : input
  if (!/^[0-9a-f]+$/i.test(cleanHex)) throw new Error("Invalid hexadecimal string")
  if (cleanHex.length === 0) throw new Error("Empty hexadecimal string")

  return BigInt("0x" + cleanHex)
}

function to0xHexEvenLength(x: bigint): string {
  let hex = x.toString(16)
  if (hex.length % 2 !== 0) hex = "0" + hex
  return "0x" + hex
}

export type PublicKey = {
  kid: string
  n: string
  e: string
  limbs: {
    public_key_limbs: string[]
    public_key_redc_limbs: string[]
  }
  jwk_id?: `0x${string}`
}

export type EmailRegistryInfo = {
  address: string
  chainId: number
  deploymentHash?: string
}

export class PublicKeyRegistry {
  /**
   * Compute correct Barrett reduction parameter for 2048-bit RSA (35 limbs of 120 bits)
   * Matches the updated noir_rsa v0.10.0 implementation
   * Barrett parameter is 2*NUM_BITS + OVERFLOW_BITS long
   */
  private computeBarrettRedcLimbs(modulus: bigint): string[] {
    const NUM_BITS = 2048
    // Compute Barrett reduction parameter
    const barrettParam = computeBarrettReductionParameter(modulus, NUM_BITS)
    const limbs = splitInto120BitLimbs(barrettParam, NUM_BITS)
    return limbs.map((limb) => "0x" + limb.toString(16))
  }

  // used in emailRegistry.ts
  public async getPublicKeyByJwt(jwt: string) {
    const decoded = decodeJwt(jwt)
    const publicKeys = await this.getPublicKeys()
    // First find the key by kid
    const key = publicKeys.find((key) => key.kid === decoded.header.kid)
    if (!key) {
      throw new Error("Public key not found for jwt")
    }
    // Then derive the jwk_id from the key's n and e
    const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e))
    // Update the key with its jwk_id
    return {
      ...key,
      jwk_id,
    }
  }

  public async getPublicKeyByAppleJwt(jwt: string) {
    const decoded = decodeAppleJwt(jwt)
    const publicKeys = await this.getApplePublicKeys()
    const key = publicKeys.find((key) => key.kid === decoded.header.kid)
    if (!key) {
      throw new Error("Apple public key not found for jwt")
    }
    const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e))
    return {
      ...key,
      jwk_id,
    }
  }

  // used in deployEmailRegistry.ts
  public async deriveJwkId(n: Uint8Array, e: Uint8Array): Promise<`0x${string}`> {
    const publicKey = Bytes.toBigInt(n)
    const eBigInt = Bytes.toBigInt(e)
    const limbs = {
      public_key_limbs: bnToLimbStrArray(publicKey, 2048),
      public_key_redc_limbs: this.computeBarrettRedcLimbs(publicKey),
    }

    // Convert all limbs to bigints and concatenate with e
    const allLimbs: bigint[] = [
      ...limbs.public_key_limbs.map((x) => BigInt(x)),
      ...limbs.public_key_redc_limbs.map((x) => BigInt(x)),
      eBigInt,
    ]

    const hash = poseidon2Hash(allLimbs)
    return ("0x" + hash.toString(16).padStart(64, "0")) as `0x${string}`
  }

  public async getPublicKeys() {
    const [google, apple] = await Promise.all([
      this.getGooglePublicKeys(),
      this.getApplePublicKeys(),
    ])
    return [...google, ...apple]
  }

  public async getGooglePublicKeys() {
    return this.getPublicKeysByUrl("https://www.googleapis.com/oauth2/v3/certs")
  }

  public async getApplePublicKeys() {
    return this.getPublicKeysByUrl("https://appleid.apple.com/auth/keys")
  }

  private async getPublicKeysByUrl(url: string): Promise<PublicKey[]> {
    const response = await fetch(url)
    const data = await response.json()
    const res = z
      .object({
        keys: z.array(
          z.object({
            kid: z.string(),
            n: z.string(),
            e: z.string(),
          }),
        ),
      })
      .parse(data)
    const keys = res.keys.map(async (key) => {
      const publicKey = Bytes.toBigInt(Base64.toBytes(key.n))
      const limbs = {
        public_key_limbs: bnToLimbStrArray(publicKey, 2048),
        public_key_redc_limbs: this.computeBarrettRedcLimbs(publicKey),
      }
      const jwk_id = await this.deriveJwkId(Base64.toBytes(key.n), Base64.toBytes(key.e))
      return {
        kid: key.kid,
        n: key.n,
        e: key.e,
        limbs,
        jwk_id,
      } as PublicKey
    })
    return await Promise.all(keys)
  }
}

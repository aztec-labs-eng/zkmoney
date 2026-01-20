/**
 * JWT and Email Registry Utilities
 *
 * This module provides utilities for processing Google OAuth2 JWTs and preparing them
 * for zero-knowledge proof verification in Aztec/Noir circuits.
 *
 * Key responsibilities:
 * - JWT parsing and validation
 * - Converting JWT data to Noir-compatible format
 * - Public key handling and verification
 * - Email and identity hashing
 */

import { utils } from "@shield-labs/utils"
import { Base64, Bytes, Hex } from "ox"
import { assert } from "ts-essentials"
import { z } from "zod"
import { PublicKeyRegistry } from "./PublicKeyRegistry.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { bnToLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import { encodeArguments, FunctionAbi } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { FieldLike } from "@aztec/aztec.js/abi"

// ============================================================================
// JWT Structure Constants
// ============================================================================
// These constants define the maximum sizes for JWT components and must be
// kept in sync with the corresponding Noir JWTInput struct definition.
/** Maximum length for JWT nonce field (used for linking to blockchain state) */
export const JWT_NONCE_LEN = 64

/** Maximum length for JWT header in bytes */
export const JWT_HEADER_MAX_LEN = 256

/** Maximum length for decoded JWT payload JSON in bytes */
export const JWT_PAYLOAD_JSON_MAX_LEN = 768

/** Maximum length for base64-encoded JWT payload (padded to multiple of 4) */
export const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4

/** Maximum length for combined header and payload (includes '.' separator) = 1281 bytes */
export const JWT_HEADER_AND_PAYLOAD_MAX_LEN = JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN

/** Maximum length for JWT subject (sub) field, this is arbitrary.*/
const JWT_SUB_MAX_LEN = 64

/** Maximum length for JWT audience (aud) field, this is the client ID of the website that has requested the JWT from google  */
 const JWT_AUD_MAX_LEN = 128

/** Maximum length for JWT issuer (iss) field */
const JWT_ISS_MAX_LEN = 32

/** Fixed length for email addresses in circuits, it is expected that most emails are less characters than this, the extra space is padded. */
export const EMAIL_LEN = 64

/** Number of limbs used for RSA signature representation (128-bit limbs) */
export const LIMBS_LEN = 18

// ============================================================================
// Type Definitions
// ============================================================================

/**
 * Encoded JWT input ready for Noir circuit consumption.
 * All values are converted to bigints/numbers that can be passed directly to circuits.
 */
export type EncodedJwtInput = {
  /** Combined JWT header and payload (base64url format) */
  header_and_payload: (bigint | number)[]
  /** Decoded payload JSON bytes */
  payload_json: (bigint | number)[]
  /** RSA signature broken into 128-bit limbs */
  signature_limbs: (bigint | number)[]
  /** JWT issued-at timestamp (Unix epoch) */
  jwt_iat: bigint | number
  /** RSA public key exponent (typically 65537) */
  public_key_e: bigint | number
  /** RSA public key modulus broken into 128-bit limbs */
  public_key_limbs: (bigint | number)[]
  /** Montgomery reduction parameters for RSA verification */
  public_key_redc_limbs: (bigint | number)[]
  /** Poseidon2 hash of the public key (used as identifier) */
  jwk_id: FieldLike
  /** Nonce linking JWT to blockchain state */
  jwt_nonce: (bigint | number)[]
  /** Email address as fixed-length byte array */
  email_bytes: (bigint | number)[]
}

/**
 * Raw JWT input structure before encoding for circuits.
 * Strings and typed arrays are used for easier manipulation.
 */
export interface JwtInput {
  /** Bounded vector containing header.payload (with length tracking) */
  header_and_payload: { storage: number[]; len: number }
  /** Decoded payload JSON as byte array */
  payload_json: number[]
  /** RSA signature limbs as string array (for precision) */
  signature_limbs: string[]
  /** JWT issued-at timestamp */
  jwt_iat: number
  /** RSA public key exponent as string */
  public_key_e: string
  /** RSA public key limbs as string array */
  public_key_limbs: string[]
  /** Montgomery reduction parameters as string array */
  public_key_redc_limbs: string[]
  /** Hash identifier for the public key */
  jwk_id: `0x${string}`
  /** Nonce as byte array */
  jwt_nonce: number[]
  /** Email as fixed-length byte array */
  email_bytes: Uint8Array
}

// ============================================================================
// Encoding Functions
// ============================================================================

/**
 * Converts a JwtInput to EncodedJwtInput suitable for circuit consumption.
 *
 * This function transforms string representations and typed arrays into
 * bigints and numbers that can be passed directly to Noir circuits.
 *
 * @param input - The JWT input with string/typed array representations
 * @returns Encoded input ready for circuit execution
 */
export function encodeJwtInput(input: JwtInput): EncodedJwtInput {
  return {
    // Only include the actual data, not the padding
    header_and_payload: input.header_and_payload.storage.slice(0, input.header_and_payload.len),
    payload_json: input.payload_json.map(Number),
    // Convert string limbs to bigints for circuit operations
    signature_limbs: input.signature_limbs.map((x) => BigInt(x)),
    jwt_iat: BigInt(input.jwt_iat),
    public_key_e: BigInt(input.public_key_e),
    public_key_limbs: input.public_key_limbs.map((x) => BigInt(x)),
    public_key_redc_limbs: input.public_key_redc_limbs.map((x) => BigInt(x)),
    // Convert hex string to Field element
    jwk_id: Fr.fromHexString(input.jwk_id),
    jwt_nonce: input.jwt_nonce.map(Number),
    email_bytes: Array.from(input.email_bytes).map(Number),
  }
}

/**
 * Serializes JwtInput into a field array compatible with Noir's JWTInput::deserialize.
 *
 * This function converts the JWT input structure into an array of Field elements
 * that can be passed to Noir circuits. It uses Aztec's ABI encoding mechanism
 * to ensure the serialization matches the expected Noir struct layout.
 *
 * The serialization handles:
 * - Bounded vectors (with storage and length)
 * - Fixed-size arrays
 * - u128 limbs for RSA operations
 * - Field elements for hashes
 *
 * @param input - The JWT input to serialize
 * @returns Array of Field elements ready for circuit consumption
 * @throws Error if any input field has incorrect length
 */
export function serializeJwtInputToFields(input: JwtInput): Fr[] {
  // Validate all input lengths match circuit expectations
  // These assertions ensure we catch size mismatches early rather than
  // getting cryptic circuit errors
  assert(
    input.header_and_payload.storage.length === JWT_HEADER_AND_PAYLOAD_MAX_LEN,
    `header_and_payload.storage must have length ${JWT_HEADER_AND_PAYLOAD_MAX_LEN}`,
  )
  assert(
    input.payload_json.length === JWT_PAYLOAD_JSON_MAX_LEN,
    `payload_json must have length ${JWT_PAYLOAD_JSON_MAX_LEN}`,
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
  assert(input.jwt_nonce.length === JWT_NONCE_LEN, `jwt_nonce must have length ${JWT_NONCE_LEN}`)
  assert(input.email_bytes.length === EMAIL_LEN, `email_bytes must have length ${EMAIL_LEN}`)

  // Prepare the JWT argument object with proper type conversions
  const jwtArg = {
    header_and_payload: {
      storage: input.header_and_payload.storage,
      len: input.header_and_payload.len,
    },
    payload_json: input.payload_json,
    // Convert string limbs to bigints for encoding
    signature_limbs: input.signature_limbs.map((x) => BigInt(x)),
    jwt_iat: BigInt(input.jwt_iat),
    public_key_e: BigInt(input.public_key_e),
    public_key_limbs: input.public_key_limbs.map((x) => BigInt(x)),
    public_key_redc_limbs: input.public_key_redc_limbs.map((x) => BigInt(x)),
    // Convert hex hash to Field element
    jwk_id: Fr.fromHexString(input.jwk_id),
    jwt_nonce: input.jwt_nonce,
    email_bytes: Array.from(input.email_bytes),
  }

  // Create a minimal ABI wrapper to serialize the struct into fields
  // This matches the expected Noir function signature
  const abi = {
    name: "jwt_input_serialize",
    ...JWT_ABI_BASE_PROPS,
    parameters: [{ name: "jwt", type: JWT_INPUT_ABI_TYPE }],
  } as unknown as FunctionAbi

  // Encode using Aztec's ABI encoder
  const encoded = encodeArguments(abi, [jwtArg])

  // Convert all encoded values to Fr (Field) instances
  // encodeArguments returns FieldLike[], but we need strongly-typed Fr[]
  return encoded.map((x: unknown) => {
    if (x instanceof Fr) return x
    if (typeof x === "bigint" || typeof x === "number") return new Fr(x)
    if (typeof x === "string") return Fr.fromHexString(x as `0x${string}`)
    throw new Error(`Unexpected type in encoded JWT fields: ${typeof x}`)
  })
}

// ============================================================================
// ABI Type Definitions
// ============================================================================

/**
 * Base properties for ABI function definitions.
 * These are standard properties required by Aztec's ABI encoding system.
 */
const JWT_ABI_BASE_PROPS = {
  isInitializer: false,
  functionType: "private" as const,
  isInternal: false,
  isStatic: false,
  returnTypes: [] as never[],
  errorTypes: {} as Record<string, never>,
}

/**
 * ABI type definition for the JWTInput struct.
 *
 * This mirrors the Noir struct definition in jwt::verifyJwt::JWTInput.
 * It defines the exact layout and types of all fields so that Aztec's
 * ABI encoder can properly serialize the data for circuit consumption.
 *
 * CRITICAL: Keep in sync with the Noir struct definition!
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
    {
      name: "payload_json",
      type: {
        kind: "array",
        length: JWT_PAYLOAD_JSON_MAX_LEN,
        type: { kind: "integer", sign: "unsigned", width: 8 },
      },
    },
    {
      name: "signature_limbs",
      type: {
        kind: "array",
        length: LIMBS_LEN,
        type: { kind: "integer", sign: "unsigned", width: 128 },
      },
    },
    { name: "jwt_iat", type: { kind: "integer", sign: "unsigned", width: 64 } },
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
    { name: "jwk_id", type: { kind: "field" } },
    {
      name: "jwt_nonce",
      type: {
        kind: "array",
        length: JWT_NONCE_LEN,
        type: { kind: "integer", sign: "unsigned", width: 8 },
      },
    },
    {
      name: "email_bytes",
      type: {
        kind: "array",
        length: EMAIL_LEN,
        type: { kind: "integer", sign: "unsigned", width: 8 },
      },
    },
  ],
} as const

// ============================================================================
// JWT Processing Functions
// ============================================================================

/**
 * Prepares a Google OAuth2 JWT for zero-knowledge proof verification.
 *
 * This is the main entry point for processing JWTs. It:
 * 1. Parses and validates the JWT structure
 * 2. Retrieves the corresponding Google public key
 * 3. Converts all data to Noir-compatible format
 * 4. Computes identity hashes for privacy-preserving operations
 *
 * @param jwt - The raw JWT string from Google OAuth2
 * @param publicKeyRegistry - Registry to fetch Google's current public keys
 * @returns Object containing:
 *   - input: JwtInput ready for circuit
 *   - subHash: Hash of the subject (user identifier)
 *   - emailHash: Hash of the email address
 *   - email: The plain email address
 */
export async function prepareJwtFromGoogle(
  jwt: string,
  publicKeyRegistry: PublicKeyRegistry,
): Promise<{ input: JwtInput; subHash: bigint; emailHash: bigint; email: string }> {
  console.log("jwt", jwt)

  // Split JWT into its three parts: header.payload.signature
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)

  // Create bounded vector for header.payload (the signed portion)
  // This includes the '.' separator and is what gets verified by RSA
  const header_and_payload = toBoundedVec(
    Array.from(Bytes.fromString(`${headerBase64Url}.${payloadBase64Url}`)),
    JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN,
  )

  // Decode and pad the payload JSON to fixed length
  // Padding with spaces ensures we can parse the JSON while meeting size requirements
  const payload_json = utils.arrayPadEnd(
    Array.from(Base64.toBytes(payloadBase64Url)),
    JWT_PAYLOAD_JSON_MAX_LEN,
    " ".charCodeAt(0),
  )

  // Convert signature to hex and break into 128-bit limbs for RSA verification
  const sigHex = Base64.toHex(signatureBase64Url)
  const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)

  // Decode JWT to extract claims
  const jwtDecoded = decodeJwt(jwt)

  // Fetch the public key that signed this JWT (identified by 'kid' in header)
  const publicKey = await publicKeyRegistry.getPublicKeyByJwt(jwt)

  // Extract timestamp (issued-at)
  const jwt_iat = jwtDecoded.payload.iat

  // Process subject (user identifier) and compute its hash
  // The hash is used for privacy-preserving user identification
  const sub = jwtDecoded.payload.sub
  const subBytes = stringToFixedByteArray(sub, JWT_SUB_MAX_LEN)
  const subHash = poseidon2Hash(bytesToFields(subBytes))

  // Convert nonce to fixed-length byte array
  // Nonce links the JWT to specific blockchain state
  const jwt_nonce = blockNumberToNoirNonce(jwtDecoded.payload.nonce)

  // Process email and compute its hash
  const email = jwtDecoded.payload.email
  const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const emailHash = poseidon2Hash(bytesToFields(emailBytes))

  // Convert the RSA public key exponent from base64 to bigint
  const eBytes = Base64.toBytes(publicKey.e)
  const eBigInt = Bytes.toBigInt(eBytes)

  // Get the public key identifier (Poseidon hash of key components)
  // more deterministic than the kid which is a generic index from google.
  const jwk_id = publicKey.jwk_id!

  // Assemble the complete input structure
  const input = {
    header_and_payload,
    payload_json,
    signature_limbs,
    jwt_iat,
    public_key_e: eBigInt.toString(),
    public_key_limbs: publicKey.limbs.public_key_limbs,
    public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
    jwk_id,
    jwt_nonce,
    email_bytes: emailBytes,
  }

  return { input, subHash, emailHash, email }
}


/**
 * Decodes and validates a JWT string.
 *
 * Parses the base64url-encoded header and payload, then validates
 * them against expected schemas. Only extracts the claims we need
 * for email registry operations.
 *
 * @param jwt - The raw JWT string
 * @returns Parsed and validated header and payload
 * @throws Error if JWT structure is invalid or missing required fields
 */
export function decodeJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url] = splitJwt(jwt)

  // Decode base64url to JSON
  const header = JSON.parse(Base64.toString(headerBase64Url))
  const payload = JSON.parse(Base64.toString(payloadBase64Url))

  // Define and validate header schema
  const HeaderSchema = z.object({
    kid: z.string(), // Key ID - identifies which public key to use
  })

  // Define and validate payload schema with required claims
  const PayloadSchema = z.object({
    aud: z.string(),   // Audience - who the token is intended for
    sub: z.string(),   // Subject - unique user identifier
    iss: z.string(),   // Issuer - who created the token (Google)
    iat: z.number(),   // Issued At - timestamp
    nonce: z.string(), // Nonce - links to blockchain state
    email: z.string(), // Email address
  })

  return {
    header: HeaderSchema.parse(header),
    payload: PayloadSchema.parse(payload),
  }
}

/**
 * Splits a JWT into its three components.
 *
 * JWT format: header.payload.signature (all base64url-encoded)
 *
 * @param jwt - The raw JWT string
 * @returns Tuple of [header, payload, signature] as base64url strings
 * @throws Error if JWT doesn't have exactly 3 parts
 */
export function splitJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = jwt.split(".")
  assert(headerBase64Url && payloadBase64Url && signatureBase64Url, "invalid jwt")
  return [headerBase64Url, payloadBase64Url, signatureBase64Url] as const
}

/**
 * Converts an array to a bounded vector (storage + length).
 *
 * Bounded vectors are used in Noir when you need dynamic-length data
 * with a maximum size. The storage is padded to maxLen, and the actual
 * length is tracked separately.
 *
 * @param arr - The array to convert
 * @param maxLen - Maximum length (storage will be padded to this size)
 * @returns Object with padded storage array and actual length
 */
export function toBoundedVec(arr: number[], maxLen: number) {
  const storage = utils.arrayPadEnd(arr, maxLen, 0)
  return { storage, len: arr.length }
}

/**
 * Packs byte arrays into Field elements for efficient Noir processing.
 *
 * Noir Field elements can hold up to 31 bytes safely (to avoid overflow).
 * This function chunks the input into 31-byte segments and converts each
 * to a single Field element using little-endian encoding.
 *
 * CRITICAL: Keep in sync with corresponding Noir implementation!
 *
 * @param arr - Byte array to pack
 * @returns Array of Field elements (as bigints)
 */
export function noirPackBytes(arr: number[]) {
  // Pad to multiple of 31 bytes
  const arrPadded = utils.arrayPadEnd(arr, (Math.floor(arr.length / 31) + 1) * 31, 0)
  const res = []

  // Process each 31-byte chunk
  for (let i = 0; i < arrPadded.length / 31; i++) {
    const chunk = arrPadded.slice(i * 31, i * 31 + 31)
    res.push(fieldFromBytes(chunk))
  }
  return res

  /**
   * Converts a byte array to a Field element using little-endian encoding.
   * Each byte is multiplied by 256^position and summed.
   */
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

/**
 * Converts a block number to a Noir-compatible nonce.
 *
 * The nonce is used to link the JWT to specific blockchain state,
 * preventing replay attacks across different blocks/transactions.
 *
 * @param blockNumber - Block number as string, number, or bigint
 * @returns Fixed-length byte array (padded to JWT_NONCE_LEN)
 */
export function blockNumberToNoirNonce(blockNumber: string | number | bigint): number[] {
  console.log("blockNumberToNoirNonce", blockNumber)

  // Convert to string and remove '0x' prefix if present
  const blockStr =
    typeof blockNumber === "string" ? blockNumber.replace("0x", "") : blockNumber.toString()
  console.log("length", blockStr.length)

  // Convert string to bytes and pad to fixed length
  const nonceBytes = Array.from(Bytes.fromString(blockStr))
  return utils.arrayPadEnd(nonceBytes, JWT_NONCE_LEN, 0)
}

// ============================================================================
// String and Byte Conversion Utilities
// ============================================================================

/**
 * Pads or truncates a byte array to exactly 32 bytes.
 *
 * @param bytes - Input byte array
 * @returns Fixed 32-byte array (zero-padded or truncated)
 */
export function paddedByte32(bytes: Uint8Array): Uint8Array {
  const fixedArray = new Uint8Array(32) // Initialize with zeros
  fixedArray.set(bytes.slice(0, 32)) // Copy up to 32 bytes
  return fixedArray
}

/**
 * Converts a string to a fixed-length byte array.
 *
 * Used for converting variable-length strings (emails, subjects, etc.)
 * to fixed-size arrays required by Noir circuits.
 *
 * @param string - Input string to convert
 * @param length - Desired fixed length
 * @returns UTF-8 encoded byte array, zero-padded or truncated to length
 *
 * @example
 * stringToFixedByteArray("niallcheetham@gmail.com", 64)
 * // Returns 64-byte array: [110, 105, 97, ..., 0, 0, 0]
 */
export function stringToFixedByteArray(string: string, length: number): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(string)
  const fixedArray = new Uint8Array(length) // Initialize with zeros
  fixedArray.set(encoded.slice(0, length)) // Copy and truncate if necessary
  return fixedArray
}

/**
 * Converts a byte array to an array of Field elements.
 *
 * Each byte becomes a separate bigint, which can then be processed
 * by field arithmetic operations like Poseidon hashing.
 *
 * @param bytes - Input byte array
 * @returns Array of bigints (one per byte)
 */
export function bytesToFields(bytes: Uint8Array): bigint[] {
  return Array.from(bytes, (byte) => BigInt(byte))
}

/**
 * Processes JWT audience (aud) claim into a hash.
 *
 * The audience identifies the intended recipient of the JWT.
 * We hash it for privacy-preserving verification.
 *
 * @param aud - Audience string from JWT
 * @returns Poseidon2 hash as hex string
 */
export function processAud(aud: string): `0x${string}` {
  const audBytes = stringToFixedByteArray(aud, JWT_AUD_MAX_LEN)
  const audFields = bytesToFields(audBytes)
  const audHash = poseidon2Hash(audFields)
  return ("0x" + audHash.toString(16).padStart(64, "0")) as `0x${string}`
}

/**
 * Converts an email address to a fixed-length byte array.
 *
 * This is a convenience wrapper around stringToFixedByteArray
 * specifically for email addresses.
 *
 * @param email - Email address string
 * @returns Fixed EMAIL_LEN (64) byte array
 */
export function emailToFixedByteArray(email: string): Uint8Array {
  const encoder = new TextEncoder()
  const encoded = encoder.encode(email)
  const fixedArray = new Uint8Array(EMAIL_LEN) // 64 bytes
  fixedArray.set(encoded.slice(0, EMAIL_LEN))
  return fixedArray
}


export function normalizeHashToHex(hash: string | bigint): string {
  if (typeof hash === "bigint") {
    return "0x" + hash.toString(16).padStart(64, "0")
  }
  // If it's already a string, ensure it's properly formatted
  const normalized = hash.toLowerCase().startsWith("0x")
    ? hash.toLowerCase()
    : "0x" + hash.toLowerCase()
  // Remove 0x, pad, then add it back to ensure 64 hex chars
  const hexPart = normalized.slice(2)
  return "0x" + hexPart.padStart(64, "0")
}

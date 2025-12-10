import { IWebAuthnAPI } from "@obsidion/sdk"
import { type SignReturnType } from "webauthn-p256"
import { p256, secp256r1 } from "@noble/curves/p256"
import { Passkey } from "react-native-passkey"
import type {
  PasskeyCreateRequest,
  PasskeyCreateResult,
  PasskeyGetRequest,
  PasskeyGetResult,
} from "react-native-passkey"

const LOG_PREFIX = "[PasskeyAPIMobile]"

// RP ID for iOS passkey domain
const PASSKEY_RP_ID = "ios-passkey-domain-server.vercel.app"
const PASSKEY_RP_NAME = "Obsidion Wallet"

/**
 * PasskeyAPIMobile - Implements IWebAuthnAPI using react-native-passkey
 *
 * This is the mobile implementation of WebAuthn/passkey operations.
 * Unlike WebAuthnAPIBrowser, this does NOT embed the secret key in the passkey's user.id,
 * as the MSK is managed separately via SecureKeys.
 */
export class PasskeyAPIMobile implements IWebAuthnAPI {
  /**
   * Create a new passkey credential.
   *
   * NOTE: The secretKey argument is IGNORED. On mobile, the Aztec secret key is
   * stored separately in the iOS Keychain via SecureKeys (MSK), not in the passkey.
   */
  async createNewWebauthnCredential(
    _secretKey: string,
    name: string,
  ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> {
    console.log(`${LOG_PREFIX} ➡️ createNewWebauthnCredential() called`)

    const username = `OBSIDION:MOBILE:${getFormattedDate()}:${name.toUpperCase()}`
    const challenge = generateRandomChallenge()

    // Generate a random user ID (we don't use secretKey here)
    const userId = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))

    const request: PasskeyCreateRequest = {
      challenge,
      rp: {
        id: PASSKEY_RP_ID,
        name: PASSKEY_RP_NAME,
      },
      user: {
        id: userId,
        name: username,
        displayName: username,
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 }, // ES256 (P-256)
        { type: "public-key", alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "required",
        requireResidentKey: true,
      },
      attestation: "none", // We don't need attestation for our use case
      timeout: 60000,
    }

    console.log(`${LOG_PREFIX} Creating passkey with request:`, JSON.stringify(request, null, 2))

    try {
      const result: PasskeyCreateResult = await Passkey.createPlatformKey(request)
      console.log(`${LOG_PREFIX} ✅ Passkey created`)
      console.log(`${LOG_PREFIX} credentialId:`, result.id)

      // Parse the attestationObject to extract the public key
      const pubkey = extractPublicKeyFromAttestation(result.response.attestationObject)
      console.log(`${LOG_PREFIX} Extracted public key, length:`, pubkey.length)

      return {
        userId: username,
        credentialId: result.id,
        pubkey,
      }
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ createNewWebauthnCredential failed:`, error)
      throw error
    }
  }

  /**
   * Recover a WebAuthn credential by signing twice and finding the intersection
   * of possible public keys.
   */
  async recoverWebauthnCredential(
    credentialId?: string,
  ): Promise<{ publicKey: string; id: string; userHandle: string }> {
    console.log(`${LOG_PREFIX} ➡️ recoverWebauthnCredential() called`)

    const firstPair = await this.guessPublicKeys(credentialId)
    credentialId = credentialId ?? firstPair.signature.raw.id
    const secondPair = await this.guessPublicKeys(credentialId)

    const inter = intersection(firstPair.publicKeys, secondPair.publicKeys)

    if (inter.length !== 1) {
      throw new Error(`Failed to recover public key: found ${inter.length} matches, expected 1`)
    }

    const publicKey = inter[0]
    console.log(`${LOG_PREFIX} ✅ Recovered public key`)

    return {
      publicKey: publicKey as string,
      id: credentialId,
      userHandle: firstPair.userHandle,
    }
  }

  /**
   * Guess possible public keys by signing a random challenge and recovering
   * the public key from the signature.
   */
  async guessPublicKeys(
    credentialId?: string,
  ): Promise<{ signature: SignReturnType; publicKeys: string[]; userHandle: string }> {
    console.log(`${LOG_PREFIX} ➡️ guessPublicKeys() called`)

    const challenge = generateRandomChallenge()
    const signature = await this.sign(challenge, credentialId)

    const publicKeys = await this.recoverSecp256r1PublicKeys(signature)
    console.log(`${LOG_PREFIX} Recovered ${publicKeys.length} possible public keys`)

    return {
      signature,
      publicKeys,
      userHandle: signature.userHandle,
    }
  }

  /**
   * Sign a challenge using the passkey.
   * Public method used by MobileWebAuthnAuthenticator.
   *
   * @param challenge - The challenge as a hex string (e.g., "0x123..." or "123...")
   * @param credentialId - Optional credential ID to use
   */
  async sign(
    challenge: string,
    credentialId?: string,
  ): Promise<SignReturnType & { userHandle: string }> {
    console.log(`${LOG_PREFIX} ═══════════════════════════════════════════`)
    console.log(`${LOG_PREFIX} ➡️ sign() called`)
    console.log(`${LOG_PREFIX} Input challenge (raw):`, challenge)
    console.log(`${LOG_PREFIX} Input challenge length:`, challenge.length)
    console.log(`${LOG_PREFIX} Input credentialId:`, credentialId)

    // Convert hex challenge to base64url - WebAuthn expects base64url encoded challenges
    // This matches how webauthn-p256's getCredentialSignRequestOptions handles it
    const challengeBytes = hexToBytes(challenge)
    console.log(`${LOG_PREFIX} Challenge bytes length:`, challengeBytes.length)
    console.log(`${LOG_PREFIX} Challenge bytes (hex):`, bytesToHex(challengeBytes))

    const challengeBase64Url = base64UrlEncode(challengeBytes)
    console.log(`${LOG_PREFIX} Challenge (base64url):`, challengeBase64Url)

    const request: PasskeyGetRequest = {
      challenge: challengeBase64Url,
      rpId: PASSKEY_RP_ID,
      userVerification: "required",
      timeout: 60000,
      allowCredentials: credentialId ? [{ type: "public-key", id: credentialId }] : undefined,
    }
    console.log(`${LOG_PREFIX} Passkey request:`, JSON.stringify(request, null, 2))

    try {
      const result: PasskeyGetResult = await Passkey.getPlatformKey(request)
      console.log(`${LOG_PREFIX} ✅ Passkey assertion successful`)
      console.log(`${LOG_PREFIX} Result id:`, result.id)
      console.log(`${LOG_PREFIX} Result rawId:`, result.rawId)
      console.log(`${LOG_PREFIX} Result type:`, result.type)

      // Parse the response
      console.log(`${LOG_PREFIX} --- Parsing clientDataJSON ---`)
      console.log(`${LOG_PREFIX} clientDataJSON (base64):`, result.response.clientDataJSON)
      const clientDataJSON = base64UrlDecode(result.response.clientDataJSON)
      console.log(`${LOG_PREFIX} clientDataJSON bytes length:`, clientDataJSON.length)
      const clientDataJSONString = new TextDecoder().decode(clientDataJSON)
      console.log(`${LOG_PREFIX} clientDataJSON (decoded):`, clientDataJSONString)

      // Parse the clientDataJSON to see the challenge inside
      try {
        const parsedClientData = JSON.parse(clientDataJSONString)
        console.log(`${LOG_PREFIX} clientDataJSON.type:`, parsedClientData.type)
        console.log(`${LOG_PREFIX} clientDataJSON.challenge:`, parsedClientData.challenge)
        console.log(`${LOG_PREFIX} clientDataJSON.origin:`, parsedClientData.origin)

        // Decode the challenge from clientDataJSON and compare
        const challengeFromClientData = base64UrlDecode(parsedClientData.challenge)
        console.log(
          `${LOG_PREFIX} Challenge from clientDataJSON (hex):`,
          bytesToHex(challengeFromClientData),
        )
        console.log(
          `${LOG_PREFIX} Challenge match:`,
          bytesToHex(challengeFromClientData) === bytesToHex(challengeBytes),
        )
      } catch (e) {
        console.log(`${LOG_PREFIX} Failed to parse clientDataJSON:`, e)
      }

      console.log(`${LOG_PREFIX} --- Parsing authenticatorData ---`)
      const authenticatorData = result.response.authenticatorData
      console.log(`${LOG_PREFIX} authenticatorData (base64):`, authenticatorData)
      const authenticatorDataBytes = base64UrlDecode(authenticatorData)
      console.log(`${LOG_PREFIX} authenticatorData bytes length:`, authenticatorDataBytes.length)
      console.log(`${LOG_PREFIX} authenticatorData (hex):`, bytesToHex(authenticatorDataBytes))

      console.log(`${LOG_PREFIX} --- Parsing signature ---`)
      console.log(`${LOG_PREFIX} signature (base64):`, result.response.signature)
      const signatureBytes = base64UrlDecode(result.response.signature)
      console.log(`${LOG_PREFIX} signature bytes length:`, signatureBytes.length)
      console.log(`${LOG_PREFIX} signature (hex - raw DER):`, bytesToHex(signatureBytes))

      // Parse ASN.1 DER signature and normalize to low-S
      console.log(`${LOG_PREFIX} --- Parsing ASN.1 DER signature ---`)
      const parsedSig = parseAsn1Signature(signatureBytes)
      console.log(`${LOG_PREFIX} Parsed r:`, parsedSig.r.toString(16))
      console.log(`${LOG_PREFIX} Parsed s:`, parsedSig.s.toString(16))

      // Serialize signature to compact hex format (r || s)
      const rHex = parsedSig.r.toString(16).padStart(64, "0")
      const sHex = parsedSig.s.toString(16).padStart(64, "0")
      const signature = `0x${rHex}${sHex}` as `0x${string}`
      console.log(`${LOG_PREFIX} Final signature (compact):`, signature)
      console.log(`${LOG_PREFIX} Final signature length:`, signature.length)

      const challengeIndex = clientDataJSONString.indexOf('"challenge"')
      const typeIndex = clientDataJSONString.indexOf('"type"')
      console.log(`${LOG_PREFIX} challengeIndex:`, challengeIndex)
      console.log(`${LOG_PREFIX} typeIndex:`, typeIndex)

      // Decode userHandle
      console.log(`${LOG_PREFIX} --- Parsing userHandle ---`)
      console.log(`${LOG_PREFIX} userHandle (base64):`, result.response.userHandle)
      const userHandle = result.response.userHandle
        ? "0x" + bytesToHex(base64UrlDecode(result.response.userHandle))
        : "0x"
      console.log(`${LOG_PREFIX} userHandle (hex):`, userHandle)

      const returnValue = {
        signature,
        webauthn: {
          authenticatorData: `0x${bytesToHex(authenticatorDataBytes)}` as `0x${string}`,
          clientDataJSON: clientDataJSONString,
          challengeIndex,
          typeIndex,
          userVerificationRequired: true,
        },
        raw: {
          id: result.id,
          rawId: result.rawId,
          type: result.type || "public-key",
        } as any,
        userHandle,
      }

      console.log(`${LOG_PREFIX} --- Final return value ---`)
      console.log(`${LOG_PREFIX} signature:`, returnValue.signature)
      console.log(`${LOG_PREFIX} authenticatorData:`, returnValue.webauthn.authenticatorData)
      console.log(
        `${LOG_PREFIX} clientDataJSON length:`,
        returnValue.webauthn.clientDataJSON.length,
      )
      console.log(`${LOG_PREFIX} challengeIndex:`, returnValue.webauthn.challengeIndex)
      console.log(`${LOG_PREFIX} typeIndex:`, returnValue.webauthn.typeIndex)
      console.log(`${LOG_PREFIX} ═══════════════════════════════════════════`)

      return returnValue
    } catch (error) {
      console.error(`${LOG_PREFIX} ❌ sign failed:`, error)
      throw new Error("Passkey assertion failed", { cause: error })
    }
  }

  /**
   * Recover possible public keys from a signature
   */
  private async recoverSecp256r1PublicKeys(
    signature: Pick<SignReturnType, "signature" | "webauthn">,
  ): Promise<string[]> {
    // Hash(clientDataJSON)
    const clientDataJSONBytes = new TextEncoder().encode(signature.webauthn.clientDataJSON)
    const clientDataJSONHash = await sha256(clientDataJSONBytes)

    // Hash(authenticatorData || Hash(clientDataJSON))
    const authenticatorDataBytes = hexToBytes(signature.webauthn.authenticatorData)
    const combined = new Uint8Array(authenticatorDataBytes.length + clientDataJSONHash.length)
    combined.set(authenticatorDataBytes, 0)
    combined.set(clientDataJSONHash, authenticatorDataBytes.length)
    const messageHash = await sha256(combined)

    // Parse signature (remove 0x prefix)
    const sigHex = signature.signature.startsWith("0x")
      ? signature.signature.slice(2)
      : signature.signature
    const sig = secp256r1.Signature.fromCompact(sigHex)

    // Try both recovery bits (0 and 1)
    const publicKeys: string[] = []
    for (let i = 0; i < 2; i++) {
      try {
        const publicKey = sig.addRecoveryBit(i).recoverPublicKey(messageHash)
        // Serialize as uncompressed P-256 public key (04 || x || y)
        const serialized = serializePublicKey(publicKey)
        publicKeys.push(serialized)
      } catch {
        // Recovery with this bit failed, that's ok
      }
    }

    return publicKeys
  }
}

// ============================================================================
// Helper functions
// ============================================================================

function getFormattedDate(): string {
  const date = new Date()
  const year = date.getFullYear()
  const month = (date.getMonth() + 1).toString().padStart(2, "0")
  const day = date.getDate().toString().padStart(2, "0")
  return `${year}/${month}/${day}`
}

function generateRandomChallenge(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return base64UrlEncode(bytes)
}

function base64UrlEncode(bytes: Uint8Array): string {
  const base64 = btoa(String.fromCharCode(...bytes))
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")
}

function base64UrlDecode(str: string): Uint8Array {
  // Add padding if needed
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/")
  while (base64.length % 4) {
    base64 += "="
  }
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

function hexToBytes(hex: string): Uint8Array {
  const cleanHex = hex.startsWith("0x") ? hex.slice(2) : hex
  const bytes = new Uint8Array(cleanHex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(cleanHex.substring(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const hashBuffer = await crypto.subtle.digest("SHA-256", data)
  return new Uint8Array(hashBuffer)
}

function parseAsn1Signature(bytes: Uint8Array): { r: bigint; s: bigint } {
  // ASN.1 DER format: 30 <len> 02 <r_len> <r> 02 <s_len> <s>
  console.log(`${LOG_PREFIX} [parseAsn1Signature] Input bytes:`, bytesToHex(bytes))
  console.log(`${LOG_PREFIX} [parseAsn1Signature] Input length:`, bytes.length)

  // More robust ASN.1 DER parsing
  // bytes[0] = 0x30 (SEQUENCE tag)
  // bytes[1] = total length
  // bytes[2] = 0x02 (INTEGER tag for R)
  // bytes[3] = length of R
  const r_len = bytes[3]
  console.log(`${LOG_PREFIX} [parseAsn1Signature] R length from DER:`, r_len)

  // R value starts at index 4, but may have leading zero if high bit is set
  const r_start = r_len === 33 ? 5 : 4
  const r_end = 4 + r_len
  console.log(`${LOG_PREFIX} [parseAsn1Signature] R start:`, r_start, "R end:", r_end)

  // After R: 0x02 (INTEGER tag for S), then S length
  const s_len_offset = 4 + r_len
  const s_len = bytes[s_len_offset + 1]
  console.log(`${LOG_PREFIX} [parseAsn1Signature] S length from DER:`, s_len)

  // S value starts after the length byte, may have leading zero
  const s_start = s_len === 33 ? s_len_offset + 3 : s_len_offset + 2
  const s_end = s_len_offset + 2 + s_len
  console.log(`${LOG_PREFIX} [parseAsn1Signature] S start:`, s_start, "S end:", s_end)

  const rBytes = bytes.slice(r_start, r_start + 32)
  const sBytes = bytes.slice(s_start, s_start + 32)
  console.log(`${LOG_PREFIX} [parseAsn1Signature] R bytes:`, bytesToHex(rBytes))
  console.log(`${LOG_PREFIX} [parseAsn1Signature] S bytes:`, bytesToHex(sBytes))

  const r = BigInt("0x" + bytesToHex(rBytes))
  const s = BigInt("0x" + bytesToHex(sBytes))
  console.log(`${LOG_PREFIX} [parseAsn1Signature] R (BigInt):`, r.toString(16))
  console.log(`${LOG_PREFIX} [parseAsn1Signature] S (BigInt):`, s.toString(16))

  // Normalize to low-S form
  const n = p256.CURVE.n
  const normalizedS = s > n / 2n ? n - s : s
  console.log(`${LOG_PREFIX} [parseAsn1Signature] S normalized:`, normalizedS.toString(16))
  console.log(`${LOG_PREFIX} [parseAsn1Signature] S was high:`, s > n / 2n)

  return { r, s: normalizedS }
}

function serializePublicKey(publicKey: any): string {
  // Serialize as P-256 format: x || y (64 bytes = 128 hex chars)
  // Note: Do NOT include the 0x04 prefix - the contract expects only x and y coordinates
  const x = publicKey.x.toString(16).padStart(64, "0")
  const y = publicKey.y.toString(16).padStart(64, "0")
  return `0x${x}${y}`
}

/**
 * Extract public key from CBOR-encoded attestationObject
 *
 * The attestationObject contains:
 * - fmt: attestation format
 * - authData: authenticator data (contains credential public key in COSE format)
 * - attStmt: attestation statement
 *
 * The authData structure:
 * - rpIdHash (32 bytes)
 * - flags (1 byte)
 * - signCount (4 bytes)
 * - attestedCredentialData (variable):
 *   - aaguid (16 bytes)
 *   - credentialIdLength (2 bytes, big-endian)
 *   - credentialId (credentialIdLength bytes)
 *   - credentialPublicKey (COSE_Key format)
 */
function extractPublicKeyFromAttestation(attestationObjectBase64: string): Buffer {
  const attestationObject = base64UrlDecode(attestationObjectBase64)

  // Simple CBOR parsing for the attestationObject map
  // We're looking for the 'authData' key
  const authData = extractAuthDataFromCbor(attestationObject)

  // Parse authData to extract the public key
  // rpIdHash (32) + flags (1) + signCount (4) = 37 bytes
  // Then attestedCredentialData starts if flag bit 6 is set
  const flags = authData[32]
  const hasAttestedCredentialData = (flags & 0x40) !== 0

  if (!hasAttestedCredentialData) {
    throw new Error("No attested credential data in authData")
  }

  // Skip to attestedCredentialData (at offset 37)
  let offset = 37

  // Skip aaguid (16 bytes)
  offset += 16

  // Read credentialIdLength (2 bytes, big-endian)
  const credIdLength = (authData[offset] << 8) | authData[offset + 1]
  offset += 2

  // Skip credentialId
  offset += credIdLength

  // Now we're at the COSE_Key
  const coseKey = authData.slice(offset)

  // Parse COSE_Key to extract x and y coordinates
  const { x, y } = parseCoseKey(coseKey)

  // Return as P-256 format: x || y (64 bytes)
  // Note: Do NOT include the 0x04 prefix - the contract expects only x and y coordinates
  const pubkey = Buffer.alloc(64)
  x.copy(pubkey, 0)
  y.copy(pubkey, 32)

  return pubkey
}

/**
 * Extract authData from CBOR-encoded attestationObject
 */
function extractAuthDataFromCbor(cbor: Uint8Array): Uint8Array {
  // Minimal CBOR parsing - attestationObject is a map
  // We're looking for the 'authData' key (which is a byte string)
  // Format: A3 (map of 3 items)
  //   67 'authData' (text string of 8 chars) -> byte string
  //   63 'fmt' (text string of 3 chars) -> text string
  //   67 'attStmt' (text string of 7 chars) -> map

  let offset = 0

  // Check for map marker (A2, A3, A4, etc. or BF for indefinite)
  const mapMarker = cbor[offset++]
  if ((mapMarker & 0xe0) !== 0xa0 && mapMarker !== 0xbf) {
    throw new Error("Invalid CBOR map marker")
  }

  const mapSize = mapMarker === 0xbf ? -1 : mapMarker & 0x1f

  for (let i = 0; mapSize === -1 || i < mapSize; i++) {
    // Check for break marker in indefinite maps
    if (cbor[offset] === 0xff) break

    // Read key (should be text string)
    const keyInfo = cbor[offset++]
    const keyLength = keyInfo & 0x1f
    const key = new TextDecoder().decode(cbor.slice(offset, offset + keyLength))
    offset += keyLength

    if (key === "authData") {
      // Read the value (byte string)
      const valueInfo = cbor[offset++]
      let valueLength: number

      if ((valueInfo & 0x1f) < 24) {
        valueLength = valueInfo & 0x1f
      } else if ((valueInfo & 0x1f) === 24) {
        valueLength = cbor[offset++]
      } else if ((valueInfo & 0x1f) === 25) {
        valueLength = (cbor[offset] << 8) | cbor[offset + 1]
        offset += 2
      } else {
        throw new Error("Unsupported CBOR length encoding")
      }

      return cbor.slice(offset, offset + valueLength)
    } else {
      // Skip this value
      offset = skipCborValue(cbor, offset)
    }
  }

  throw new Error("authData not found in attestationObject")
}

/**
 * Skip a CBOR value
 */
function skipCborValue(cbor: Uint8Array, offset: number): number {
  const info = cbor[offset++]
  const majorType = info >> 5
  let additionalInfo = info & 0x1f

  // Get the length/value
  let length = 0
  if (additionalInfo < 24) {
    length = additionalInfo
  } else if (additionalInfo === 24) {
    length = cbor[offset++]
  } else if (additionalInfo === 25) {
    length = (cbor[offset] << 8) | cbor[offset + 1]
    offset += 2
  } else if (additionalInfo === 26) {
    length =
      (cbor[offset] << 24) | (cbor[offset + 1] << 16) | (cbor[offset + 2] << 8) | cbor[offset + 3]
    offset += 4
  }

  switch (majorType) {
    case 0: // unsigned integer
    case 1: // negative integer
      return offset
    case 2: // byte string
    case 3: // text string
      return offset + length
    case 4: // array
      for (let i = 0; i < length; i++) {
        offset = skipCborValue(cbor, offset)
      }
      return offset
    case 5: // map
      for (let i = 0; i < length; i++) {
        offset = skipCborValue(cbor, offset) // key
        offset = skipCborValue(cbor, offset) // value
      }
      return offset
    case 6: // tag
      return skipCborValue(cbor, offset)
    case 7: // simple/float
      return offset
    default:
      throw new Error(`Unknown CBOR major type: ${majorType}`)
  }
}

/**
 * Parse COSE_Key to extract x and y coordinates
 */
function parseCoseKey(cose: Uint8Array): { x: Buffer; y: Buffer } {
  // COSE_Key for EC2 keys:
  // {
  //   1: 2,        // kty: EC2
  //   3: -7,       // alg: ES256
  //   -1: 1,       // crv: P-256
  //   -2: x_coord, // x
  //   -3: y_coord, // y
  // }

  let offset = 0

  // Check for map marker
  const mapMarker = cose[offset++]
  if ((mapMarker & 0xe0) !== 0xa0) {
    throw new Error("Invalid COSE_Key: expected map")
  }

  const mapSize = mapMarker & 0x1f
  let x: Buffer | null = null
  let y: Buffer | null = null

  for (let i = 0; i < mapSize; i++) {
    // Read key (can be positive or negative integer)
    const keyInfo = cose[offset++]
    let key: number

    if ((keyInfo & 0xe0) === 0x00) {
      // Positive integer
      key = keyInfo & 0x1f
    } else if ((keyInfo & 0xe0) === 0x20) {
      // Negative integer (-1 - n)
      key = -1 - (keyInfo & 0x1f)
    } else {
      throw new Error(`Unexpected COSE key type: ${keyInfo}`)
    }

    // Read value
    const valueInfo = cose[offset++]
    const valueMajorType = valueInfo >> 5
    let valueLength = valueInfo & 0x1f

    if (valueLength === 24) {
      valueLength = cose[offset++]
    }

    if (key === -2 && valueMajorType === 2) {
      // x coordinate (byte string)
      x = Buffer.from(cose.slice(offset, offset + valueLength))
      offset += valueLength
    } else if (key === -3 && valueMajorType === 2) {
      // y coordinate (byte string)
      y = Buffer.from(cose.slice(offset, offset + valueLength))
      offset += valueLength
    } else if (valueMajorType === 0 || valueMajorType === 1) {
      // Integer - no additional data to skip
    } else if (valueMajorType === 2 || valueMajorType === 3) {
      // Byte/text string
      offset += valueLength
    } else {
      throw new Error(`Unsupported COSE value type: ${valueMajorType}`)
    }
  }

  if (!x || !y) {
    throw new Error("COSE_Key missing x or y coordinate")
  }

  return { x, y }
}

/**
 * Find intersection of two arrays
 */
function intersection<T>(arr1: T[], arr2: T[]): T[] {
  return arr1.filter((item) => arr2.includes(item))
}

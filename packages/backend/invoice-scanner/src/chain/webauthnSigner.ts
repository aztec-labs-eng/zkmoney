/**
 * The service's own passkey, minus the passkey.
 *
 * `ObsidionAccountAlpha` verifies a WebAuthn assertion: a P-256 signature over
 * `sha256(authenticator_data || sha256(client_data_json))`, with the transaction's outer hash
 * base64url-encoded at byte 36 of `client_data_json` — the offset the standard prefix
 * `{"type":"webauthn.get","challenge":"` puts it at. Nothing in that requires an authenticator, a
 * browser or a human; it requires a P-256 key and bytes in the right places. A backend that pays for
 * itself holds the key on disk where a person would hold it in secure hardware.
 *
 * The key is written beside the PXE store on first use and read back afterwards, because the account
 * enables ONE key when it is set up: a key regenerated on restart would leave every later
 * transaction failing `key not enabled`.
 *
 * Sandbox only, like everything else in this directory.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { WebAuthnSignResult } from "@obsidion/sdk"

/** `authwit::AUTHENTICATOR_DATA_LEN`: 32 bytes of RP id hash, one of flags, four of counter. */
const AUTHENTICATOR_DATA_LEN = 37

/** What the account reads the challenge out of. The prefix is exactly 36 bytes. */
const CLIENT_DATA_PREFIX = '{"type":"webauthn.get","challenge":"'

/** `authwit::MAX_CLIENT_DATA_JSON_LEN`. */
const MAX_CLIENT_DATA_JSON_LEN = 319

/** The P-256 group order, for the low-S normalisation every verifier expects. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n

export const WEBAUTHN_KEY_FILE = "webauthn-key.pem"

export interface ServiceWebAuthnKey {
  /** The public point, as the account's witness and its setup entrypoint take it. */
  pubkeyX: Buffer
  pubkeyY: Buffer
  sign: (challenge: Buffer) => Promise<WebAuthnSignResult>
}

/** The stored key, or a fresh one written where the next boot will find it. */
function loadOrCreate(dataDirectory: string): string {
  const path = join(dataDirectory, WEBAUTHN_KEY_FILE)
  if (existsSync(path)) return readFileSync(path, "utf8")
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string
  mkdirSync(dataDirectory, { recursive: true })
  writeFileSync(path, pem, { mode: 0o600 })
  return pem
}

/** An ASN.1 `SEQUENCE { INTEGER r, INTEGER s }` as the raw 64 bytes the circuit verifies. */
function derToRaw(der: Buffer): Buffer {
  let at = 2
  if (der[0] !== 0x30) throw new Error("signature is not a DER sequence")
  const read = (): bigint => {
    if (der[at] !== 0x02) throw new Error("signature carries no integer")
    const length = der[at + 1]!
    const value = der.subarray(at + 2, at + 2 + length)
    at += 2 + length
    return BigInt(`0x${value.toString("hex")}`)
  }
  const r = read()
  let s = read()
  // Low-S: the two forms are equally valid signatures and verifiers accept one of them.
  if (s > P256_N / 2n) s = P256_N - s
  const bytes = (value: bigint) => Buffer.from(value.toString(16).padStart(64, "0"), "hex")
  return Buffer.concat([bytes(r), bytes(s)])
}

/** base64url, unpadded: the 43 characters `CHALLENGE_LEN` expects for a 32-byte hash. */
const base64url = (bytes: Buffer): string => bytes.toString("base64url")

/**
 * The key this service signs its own transactions with, loaded from `dataDirectory` or minted there.
 */
export function serviceWebAuthnKey(dataDirectory: string): ServiceWebAuthnKey {
  const pem = loadOrCreate(dataDirectory)
  const privateKey = createPrivateKey(pem)
  const jwk = createPublicKey(privateKey).export({ format: "jwk" }) as { x?: string; y?: string }
  if (!jwk.x || !jwk.y) throw new Error("the service's WebAuthn key has no public point")

  // The RP this assertion claims to come from. The account checks the challenge and the signature
  // and nothing else about the authenticator, so this only has to be stable.
  const rpIdHash = createHash("sha256").update("invoice-scanner.local").digest()
  const authenticatorData = Buffer.concat([
    rpIdHash,
    Buffer.from([0x05]), // user present + user verified
    Buffer.alloc(4), // signature counter
  ])
  if (authenticatorData.length !== AUTHENTICATOR_DATA_LEN) {
    throw new Error(`authenticator data is ${authenticatorData.length} bytes`)
  }

  return {
    pubkeyX: Buffer.from(jwk.x, "base64url"),
    pubkeyY: Buffer.from(jwk.y, "base64url"),
    async sign(challenge: Buffer): Promise<WebAuthnSignResult> {
      const clientDataJSON = Buffer.from(
        `${CLIENT_DATA_PREFIX}${base64url(challenge)}","origin":"https://invoice-scanner.local","crossOrigin":false}`,
        "utf8",
      )
      if (clientDataJSON.length > MAX_CLIENT_DATA_JSON_LEN) {
        throw new Error(`client data is ${clientDataJSON.length} bytes, over the account's bound`)
      }
      const signed = Buffer.concat([
        authenticatorData,
        createHash("sha256").update(clientDataJSON).digest(),
      ])
      return {
        signature: derToRaw(sign("sha256", signed, privateKey)),
        authenticatorData,
        clientDataJSON,
      }
    },
  }
}

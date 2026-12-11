/**
 * The Vault's privacy keys, sealed to the Vault Manager's public key for the Card API's `register`
 * call (`keysCiphertext`). The keys read and nullify Vault notes only: the Vault's other two keys
 * stay public points, and the contract code bounds what a holder can do.
 *
 * The services (c0c4ef7) store `keysCiphertext` as opaque text and name no scheme. This is the
 * wallet's proposal for it: ECDH on Grumpkin to the Manager's key, SHA-256 of the shared x
 * coordinate as an AES-256-GCM key, `v1.` and base64url of `E.x ‖ E.y ‖ iv ‖ ciphertext`.
 */
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { GrumpkinScalar, Point } from "@aztec-labs/foundation/curves/grumpkin"

const VERSION = "v1."
const KEY_DOMAIN = Buffer.from("zkm-vault-keys-v1", "utf8")

/** The keys the Vault Manager needs, as the `PrivacyKeys` of the Card System's `pool/wallet.ts`. */
export async function vaultPrivacyKeys(secretKey: Fr) {
  const keys = await deriveKeys(secretKey)
  const point = (p: Point) => ({ x: p.x.toString(), y: p.y.toString() })
  return {
    masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey.toString(),
    masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey.toString(),
    masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey.toString(),
    masterTaggingSecretKey: keys.masterTaggingSecretKey.toString(),
    masterMessageSigningPublicKey: point(keys.masterMessageSigningPublicKey),
    masterFallbackPublicKey: point(keys.masterFallbackPublicKey),
  }
}

async function aesKey(shared: Point, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const material = Buffer.concat([shared.x.toBuffer(), KEY_DOMAIN])
  const digest = await crypto.subtle.digest("SHA-256", material)
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, [usage])
}

/** Seals `plaintext` so that only the holder of the Manager key's private scalar opens it. */
export async function sealToManager(plaintext: Uint8Array, managerKey: Point): Promise<string> {
  const ephemeral = GrumpkinScalar.random()
  const ephemeralPublic = await Grumpkin.mul(Grumpkin.generator, ephemeral)
  const shared = await Grumpkin.mul(managerKey, ephemeral)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(shared, "encrypt"), plaintext),
  )
  const body = Buffer.concat([ephemeralPublic.x.toBuffer(), ephemeralPublic.y.toBuffer(), iv, sealed])
  return VERSION + body.toString("base64url")
}

/** The Manager's side of {@link sealToManager}: for tests, and the reference for the service. */
export async function openFromManager(sealed: string, managerSecret: GrumpkinScalar): Promise<Uint8Array> {
  if (!sealed.startsWith(VERSION)) throw new Error("Unknown sealed-keys version")
  const body = Buffer.from(sealed.slice(VERSION.length), "base64url")
  const ephemeralPublic = new Point(
    Fr.fromBuffer(body.subarray(0, 32)),
    Fr.fromBuffer(body.subarray(32, 64)),
    false,
  )
  const shared = await Grumpkin.mul(ephemeralPublic, managerSecret)
  const iv = body.subarray(64, 76)
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(shared, "decrypt"), body.subarray(76)),
  )
}

/** The `keysCiphertext` of a Vault: its privacy keys as JSON, sealed to the Manager. */
export async function sealVaultKeys(secretKey: Fr, managerKey: Point): Promise<string> {
  const json = JSON.stringify(await vaultPrivacyKeys(secretKey))
  return sealToManager(new TextEncoder().encode(json), managerKey)
}

/**
 * The Vault's privacy keys, sealed to the Vault Manager for the Card API's `register` call
 * (`keysCiphertext`). The format is the Card System's key box (`packages/l2/src/keybox.ts`):
 * X25519 with an ephemeral key against the Manager's public key, HKDF-SHA256 of the shared secret
 * (salt: the ephemeral public key, info: "zkm-keybox-v1") as an AES-256-GCM key with a 12-byte IV,
 * and base64 of the JSON `{ v: 1, epk, iv, ct }` in hex, the 16-byte tag at the end of `ct`.
 *
 * The plaintext holds the keys that read and nullify the Vault's notes, its public keys and its
 * salt. It never holds the Vault's secret key. The Vault's code bounds what a holder can do.
 */
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import type { Fr } from "@aztec-labs/aztec.js/fields"

export type VaultKeyPlaintext = {
  address: string
  salt: string
  publicKeys: string
  masterNullifierHidingSecretKey: string
  masterIncomingViewingSecretKey: string
  masterOutgoingViewingSecretKey: string
  masterTaggingSecretKey: string
  masterMessageSigningPublicKey: string
  masterFallbackPublicKey: string
}

const INFO = new TextEncoder().encode("zkm-keybox-v1")

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"))

/** The keys the Vault Manager needs to read and nullify the Vault's notes. */
export async function vaultKeyPlaintext(
  instance: Pick<ContractInstanceWithAddress, "address" | "salt">,
  secretKey: Fr,
): Promise<VaultKeyPlaintext> {
  const keys = await deriveKeys(secretKey)
  return {
    address: instance.address.toString(),
    salt: instance.salt.toString(),
    publicKeys: keys.publicKeys.toString(),
    masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey.toString(),
    masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey.toString(),
    masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey.toString(),
    masterTaggingSecretKey: keys.masterTaggingSecretKey.toString(),
    masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey.toString(),
    masterFallbackPublicKey: keys.masterFallbackPublicKey.toString(),
  }
}

async function boxKey(shared: ArrayBuffer, epk: Uint8Array, usage: "encrypt" | "decrypt") {
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"])
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: epk, info: INFO },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  )
}

const x25519 = { name: "X25519" } as const

/** Seals `plaintext` to the Vault Manager's X25519 public key (32 raw bytes, hex). */
export async function sealKeyBox(managerPublicHex: string, plaintext: VaultKeyPlaintext) {
  if (!/^[0-9a-fA-F]{64}$/.test(managerPublicHex)) {
    throw new Error("The Vault Manager's key is not 32 bytes of hex")
  }
  const manager = await crypto.subtle.importKey("raw", fromHex(managerPublicHex), x25519, false, [])
  const ephemeral = (await crypto.subtle.generateKey(x25519, true, ["deriveBits"])) as CryptoKeyPair
  const epk = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey))
  const shared = await crypto.subtle.deriveBits(
    { name: "X25519", public: manager },
    ephemeral.privateKey,
    256,
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await boxKey(shared, epk, "encrypt"),
      new TextEncoder().encode(JSON.stringify(plaintext)),
    ),
  )
  const box = { v: 1, epk: toHex(epk), iv: toHex(iv), ct: toHex(ct) }
  return Buffer.from(JSON.stringify(box)).toString("base64")
}

/** The Vault Manager's side of {@link sealKeyBox}: for tests, and a reference for the service. */
export async function openKeyBox(
  managerPrivate: CryptoKey,
  sealed: string,
): Promise<VaultKeyPlaintext> {
  const box = JSON.parse(Buffer.from(sealed, "base64").toString("utf8")) as {
    v: number
    epk: string
    iv: string
    ct: string
  }
  if (box.v !== 1) throw new Error(`Unknown key box version ${box.v}`)
  const epk = fromHex(box.epk)
  const sender = await crypto.subtle.importKey("raw", epk, x25519, false, [])
  const shared = await crypto.subtle.deriveBits({ name: "X25519", public: sender }, managerPrivate, 256)
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromHex(box.iv) },
    await boxKey(shared, epk, "decrypt"),
    fromHex(box.ct),
  )
  return JSON.parse(new TextDecoder().decode(plain)) as VaultKeyPlaintext
}

/** The `keysCiphertext` of a Vault: its key plaintext, sealed to the Manager. */
export async function sealVaultKeys(
  instance: Pick<ContractInstanceWithAddress, "address" | "salt">,
  secretKey: Fr,
  managerPublicHex: string,
): Promise<string> {
  return sealKeyBox(managerPublicHex, await vaultKeyPlaintext(instance, secretKey))
}

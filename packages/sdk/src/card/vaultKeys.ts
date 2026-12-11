// The card Vault's secret, derived from the account secret and a Vault index, so every device finds the same Vaults
// without the Card System (zkmoney-card design decision D-15), and the sealed envelope that registers the Vault with
// the Card System (system-design §6.4).
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"

export const DOMAIN_VAULT_SECRET = 0x7661756c74736563n // "vaultsec"
export const DOMAIN_VAULT_SALT = 0x7661756c7473616cn // "vaultsal"

const LOW = (1n << 128n) - 1n

/** The Vault's secret key and its deploy salt for `index` (0, 1, 2, ...). One-way and domain-separated. */
export async function vaultSecrets(msk: bigint, index: number): Promise<{ secretKey: bigint; salt: bigint }> {
  const parts = [msk >> 128n, msk & LOW, BigInt(index)]
  const secretKey = await poseidon2Hash([DOMAIN_VAULT_SECRET, ...parts])
  const salt = await poseidon2Hash([DOMAIN_VAULT_SALT, ...parts])
  return { secretKey: secretKey.toBigInt(), salt: salt.toBigInt() }
}

export type VaultKeyEnvelope = {
  kmsKeyId: string
  wrappedKey: string
  nonce: string
  ciphertext: string
}

const b64 = (bytes: ArrayBuffer | Uint8Array) => {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let text = ""
  for (const byte of view) text += String.fromCharCode(byte)
  return btoa(text)
}

function pemBody(pem: string): Uint8Array {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
}

/**
 * Seals the Vault secrets for the Vault Manager: AES-256-GCM under a fresh data key, with the Vault address as the
 * associated data, and the data key wrapped to the pinned KMS public key with RSA-OAEP-SHA256. The Card System stores
 * the result unchanged and never sees the plaintext outside the Vault Manager.
 */
export async function sealVaultKeys(
  kmsPublicKeyPem: string,
  kmsKeyId: string,
  vault: string,
  secrets: Uint8Array,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<VaultKeyEnvelope> {
  const dataKey = globalThis.crypto.getRandomValues(new Uint8Array(32))
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const aes = await subtle.importKey("raw", dataKey, "AES-GCM", false, ["encrypt"])
  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: new TextEncoder().encode(vault.toLowerCase()) },
    aes,
    secrets,
  )
  const rsa = await subtle.importKey(
    "spki",
    pemBody(kmsPublicKeyPem),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  )
  const wrapped = await subtle.encrypt({ name: "RSA-OAEP" }, rsa, dataKey)
  return { kmsKeyId, wrappedKey: b64(wrapped), nonce: b64(nonce), ciphertext: b64(ciphertext) }
}

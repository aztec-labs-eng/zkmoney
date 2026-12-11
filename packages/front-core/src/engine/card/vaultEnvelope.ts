/**
 * Seals the Vault keys for the Vault Manager (zk.money Card System, system design 9.1 step 10). The app generates a
 * data key, encrypts the keys with AES-256-GCM and the lower-cased Vault address as AAD, and wraps the data key with
 * the KMS public key by RSA-OAEP with SHA-256. This is the format of `sealEnvelope` in the Card System's core.
 */
import type { VaultEnvelope } from "./cardGateway"

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromPem = (pem: string) =>
  Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0))

export type VaultKeys = { secretKey: bigint; salt: bigint }

export async function sealVaultEnvelope(
  crypto: Crypto,
  kms: { id: string; publicKeyPem: string },
  vault: string,
  keys: VaultKeys,
): Promise<VaultEnvelope> {
  const { subtle } = crypto
  const plain = new TextEncoder().encode(
    JSON.stringify({ secretKey: keys.secretKey.toString(), salt: keys.salt.toString() }),
  )
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const dataKey = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"])
  // AES-GCM output is the ciphertext followed by the 16-byte tag.
  const body = new Uint8Array(
    await subtle.encrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: new TextEncoder().encode(vault.toLowerCase()),
      },
      dataKey,
      plain,
    ),
  )
  const rsa = await subtle.importKey(
    "spki",
    fromPem(kms.publicKeyPem),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  )
  const wrapped = new Uint8Array(
    await subtle.encrypt({ name: "RSA-OAEP" }, rsa, await subtle.exportKey("raw", dataKey)),
  )
  return {
    kmsKeyId: kms.id,
    wrappedKey: b64(wrapped),
    nonce: b64(nonce),
    ciphertext: b64(body),
  }
}

// Injected encryption for secrets at rest — the account table's accessToken/refreshToken hooks in
// src/api/auth.ts still run it, though the siwe sign-in path (registration-fee.md) never populates
// those columns, so it currently has nothing to encrypt.
// Implementations: this file's AES-256-GCM for local dev/tests, aws/kms.ts for deployed Lambdas.
// Ciphertexts are prefixed with the scheme that produced them, so a decrypt with the wrong
// adapter fails loudly instead of returning garbage.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"

export interface CryptoAdapter {
  encrypt(plaintext: string): Promise<string>
  decrypt(ciphertext: string): Promise<string>
}

export const LOCAL_CIPHERTEXT_PREFIX = "local.v1."

const IV_LENGTH = 12
const TAG_LENGTH = 16

/** AES-256-GCM with a key derived from the given secret (dev derives from BETTER_AUTH_SECRET, so
 * no extra env var; the same secret keeps dev-database ciphertexts decryptable across restarts). */
export function createLocalCrypto(secret: string): CryptoAdapter {
  const key = createHash("sha256").update(`lcw-crypto:${secret}`).digest()
  return {
    async encrypt(plaintext) {
      const iv = randomBytes(IV_LENGTH)
      const cipher = createCipheriv("aes-256-gcm", key, iv)
      const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
      return LOCAL_CIPHERTEXT_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64")
    },
    async decrypt(ciphertext) {
      if (!ciphertext.startsWith(LOCAL_CIPHERTEXT_PREFIX)) {
        throw new Error("ciphertext was not produced by the local crypto adapter")
      }
      const raw = Buffer.from(ciphertext.slice(LOCAL_CIPHERTEXT_PREFIX.length), "base64")
      const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_LENGTH))
      decipher.setAuthTag(raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH))
      return Buffer.concat([
        decipher.update(raw.subarray(IV_LENGTH + TAG_LENGTH)),
        decipher.final(),
      ]).toString("utf8")
    },
  }
}

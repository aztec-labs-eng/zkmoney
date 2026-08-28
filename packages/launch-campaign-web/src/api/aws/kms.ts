// The deployed CryptoAdapter: AWS KMS against the rotated customer-managed key from
// iac/launch-campaign (CAMPAIGN_KMS_KEY_ID). Payloads are OAuth-provider tokens (src/api/crypto.ts),
// far under KMS's 4KB direct-encryption limit, so no envelope scheme is needed.

import { DecryptCommand, EncryptCommand, KMSClient } from "@aws-sdk/client-kms"
import type { CryptoAdapter } from "../crypto"

export const KMS_CIPHERTEXT_PREFIX = "kms.v1."

export function createKmsCrypto(keyId: string): CryptoAdapter {
  const client = new KMSClient({})
  return {
    async encrypt(plaintext) {
      const res = await client.send(
        new EncryptCommand({ KeyId: keyId, Plaintext: new TextEncoder().encode(plaintext) }),
      )
      if (!res.CiphertextBlob) throw new Error("KMS Encrypt returned no ciphertext")
      return KMS_CIPHERTEXT_PREFIX + Buffer.from(res.CiphertextBlob).toString("base64")
    },
    async decrypt(ciphertext) {
      if (!ciphertext.startsWith(KMS_CIPHERTEXT_PREFIX)) {
        throw new Error("ciphertext was not produced by the KMS crypto adapter")
      }
      const res = await client.send(
        new DecryptCommand({
          KeyId: keyId,
          CiphertextBlob: Buffer.from(ciphertext.slice(KMS_CIPHERTEXT_PREFIX.length), "base64"),
        }),
      )
      if (!res.Plaintext) throw new Error("KMS Decrypt returned no plaintext")
      return new TextDecoder().decode(res.Plaintext)
    },
  }
}

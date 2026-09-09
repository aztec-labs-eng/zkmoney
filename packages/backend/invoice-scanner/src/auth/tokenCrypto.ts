/**
 * Refresh tokens at rest.
 *
 * AES-256-GCM under the key config supplies. The tenant is the AAD, so a ciphertext lifted into
 * another tenant's row fails to open rather than handing that tenant this mailbox. The version
 * prefix is what lets a future key rotation tell old ciphertext from new.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

export const ENC_VERSION = 1

const IV_BYTES = 12
const TAG_BYTES = 16

export function sealRefreshToken(key: Buffer, tenant: string, token: string): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(Buffer.from(tenant, "utf8"))
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()])
  const packed = Buffer.concat([iv, cipher.getAuthTag(), body])
  return `v${ENC_VERSION}.${packed.toString("base64")}`
}

export function openRefreshToken(key: Buffer, tenant: string, sealed: string): string {
  const dot = sealed.indexOf(".")
  const version = dot === -1 ? "" : sealed.slice(0, dot)
  if (version !== `v${ENC_VERSION}`)
    throw new Error("unrecognised refresh-token ciphertext version")
  const packed = Buffer.from(sealed.slice(dot + 1), "base64")
  if (packed.length <= IV_BYTES + TAG_BYTES) throw new Error("truncated refresh-token ciphertext")
  const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, IV_BYTES))
  decipher.setAAD(Buffer.from(tenant, "utf8"))
  decipher.setAuthTag(packed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
  const body = packed.subarray(IV_BYTES + TAG_BYTES)
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8")
}

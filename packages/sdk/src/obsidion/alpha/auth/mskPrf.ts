import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  APPLE_ICLOUD_AAGUID,
  APPLE_ICLOUD_AAGUIDS,
  GPM_AAGUID,
  ONEPASSWORD_AAGUID,
  SECURITY_KEY_AAGUIDS,
  ZERO_AAGUID,
} from "@obsidion/core/constants"
import type { PrfSlot } from "@obsidion/core/types"

export type { PrfSlot }

export { MSK_PRF_SALT, MSK_PRF_SALT_LABEL } from "@obsidion/core/constants"
export { APPLE_ICLOUD_AAGUID, GPM_AAGUID, ONEPASSWORD_AAGUID, SECURITY_KEY_AAGUIDS, ZERO_AAGUID }

export function deriveMskFromPrfOutput(prfOutput: Uint8Array): Fr {
  if (prfOutput.length !== 32) {
    throw new Error(`PRF output must be exactly 32 bytes, got ${prfOutput.length}`)
  }
  return Fr.fromBufferReduce(Buffer.from(prfOutput))
}

export async function contextualize(canonical: Uint8Array): Promise<Uint8Array> {
  const prefix = new TextEncoder().encode("WebAuthn PRF")
  const buf = new Uint8Array(prefix.length + 1 + canonical.length)
  buf.set(prefix, 0)
  buf[prefix.length] = 0x00
  buf.set(canonical, prefix.length + 1)
  const digest = await crypto.subtle.digest("SHA-256", buf.buffer as ArrayBuffer)
  return new Uint8Array(digest)
}

export function normalizeAaguid(aaguid: string): string {
  const hex = aaguid.toLowerCase().replace(/[^0-9a-f]/g, "")
  if (hex.length !== 32) {
    throw new Error(`Malformed AAGUID: expected 32 hex digits, got ${hex.length}`)
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20,
  )}-${hex.slice(20)}`
}

export function pickPrfSlot(aaguidHex: string): PrfSlot {
  const aaguid = normalizeAaguid(aaguidHex)
  if (aaguid === ZERO_AAGUID) return "first"
  if (APPLE_ICLOUD_AAGUIDS.includes(aaguid)) return "first"
  if (SECURITY_KEY_AAGUIDS.has(aaguid)) return "first"
  if (aaguid === ONEPASSWORD_AAGUID) return "first"
  if (aaguid === GPM_AAGUID) return "second"
  throw new Error(
    `Refusing to create wallet: unrecognized passkey provider AAGUID ${aaguid}. ` +
      `PRF contextualization behavior is unverified for this provider; binding the ` +
      `MSK would risk an unrecoverable wallet.`,
  )
}

export function decodePrfOutput(value: unknown): Uint8Array | undefined {
  if (value == null) return undefined
  if (value instanceof Uint8Array) return value.length ? value : undefined
  if (value instanceof ArrayBuffer) {
    return value.byteLength ? new Uint8Array(value) : undefined
  }
  if (Array.isArray(value)) {
    return value.length ? Uint8Array.from(value as number[]) : undefined
  }
  if (typeof value === "string") {
    if (!value) return undefined
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/")
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
    const bytes = new Uint8Array(Buffer.from(padded, "base64"))
    return bytes.length ? bytes : undefined
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    const indices = Object.keys(record)
      .filter((key) => /^\d+$/.test(key))
      .sort((a, b) => Number(a) - Number(b))
    if (!indices.length) return undefined
    return Uint8Array.from(indices.map((key) => Number(record[key])))
  }
  return undefined
}

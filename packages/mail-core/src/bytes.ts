/**
 * Octet helpers. DKIM hashes octets, so every conversion here is latin-1: charCode 0..255 maps to
 * one byte and back. TextEncoder would expand anything above 0x7f into UTF-8 and change the hash.
 */

export function bytesToBinary(bytes: Uint8Array): string {
  let out = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return out
}

export function binaryToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

/** Tolerates the folding whitespace DKIM allows inside b=, bh= and p=, and missing padding. */
export function decodeBase64(value: string): Uint8Array | null {
  const compact = value.replace(/[ \t\r\n]/g, "").replace(/=+$/, "")
  if (!/^[A-Za-z0-9+/]*$/.test(compact) || compact.length % 4 === 1) return null
  try {
    return binaryToBytes(atob(compact + "=".repeat((4 - (compact.length % 4)) % 4)))
  } catch {
    return null
  }
}

export function decodeBase64Url(value: string): Uint8Array | null {
  return decodeBase64(value.replace(/-/g, "+").replace(/_/g, "/"))
}

export function encodeBase64(bytes: Uint8Array): string {
  return btoa(bytesToBinary(bytes))
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

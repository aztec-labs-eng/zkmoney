/**
 * Byte helpers shared by the MIME, XML and PDF readers.
 *
 * Browser-only surface: TextDecoder and typed arrays, no Node built-ins.
 *
 * "Binary string" here means one JS char per byte (code units 0..255). MIME and PDF structure is
 * ASCII, so scanning it as a string is convenient, and the mapping round-trips bytes exactly —
 * which decoding as latin1 through TextDecoder would not, since that label is windows-1252 and
 * remaps 0x80..0x9F.
 */

const CHUNK = 0x8000

export function bytesToBinary(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return out
}

export function binaryToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(256).fill(-1)
  for (let i = 0; i < BASE64_ALPHABET.length; i++) table[BASE64_ALPHABET.charCodeAt(i)] = i
  table["-".charCodeAt(0)] = 62
  table["_".charCodeAt(0)] = 63
  return table
})()

/** Tolerant of line breaks, stray whitespace and missing padding, as mail transports produce all three. */
export function decodeBase64(input: string): Uint8Array {
  const out = new Uint8Array(((input.length + 3) >> 2) * 3)
  let length = 0
  let accumulator = 0
  let bits = 0
  for (let i = 0; i < input.length; i++) {
    const value = BASE64_LOOKUP[input.charCodeAt(i) & 0xff] ?? -1
    if (value < 0) continue
    accumulator = (accumulator << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[length++] = (accumulator >> bits) & 0xff
    }
  }
  return out.subarray(0, length)
}

/** Unknown or unsupported charset labels fall back to UTF-8 rather than throwing. */
export function decodeText(bytes: Uint8Array, charset?: string | null): string {
  const label = charset?.trim().replace(/^["']|["']$/g, "")
  if (label) {
    try {
      return new TextDecoder(label).decode(bytes)
    } catch {
      // fall through
    }
  }
  return new TextDecoder("utf-8").decode(bytes)
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

export function startsWithBytes(bytes: Uint8Array, ascii: string): boolean {
  if (bytes.length < ascii.length) return false
  for (let i = 0; i < ascii.length; i++) {
    if (bytes[i] !== ascii.charCodeAt(i)) return false
  }
  return true
}

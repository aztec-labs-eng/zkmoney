import { OhttpError, type OhttpErrorCode } from "./errors.js"

export function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export function u16(value: number): Uint8Array {
  return Uint8Array.of(value >> 8, value & 0xff)
}

export function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

const MAX_VARINT = 2 ** 62 - 1

/** RFC 9000 §16 variable-length integer, on the shortest encoding. */
export function varint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_VARINT) {
    throw new OhttpError("bhttp.malformed", "integer out of range")
  }
  if (value < 0x40) return Uint8Array.of(value)
  if (value < 0x4000) return Uint8Array.of(0x40 | (value >> 8), value & 0xff)
  if (value < 0x40000000) {
    return Uint8Array.of(
      0x80 | (value >>> 24),
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    )
  }
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(value) | (3n << 62n))
  return out
}

/** A cursor over bytes. Every read past the end throws `code`. */
export class Reader {
  private at = 0

  constructor(private readonly bytes: Uint8Array, private readonly code: OhttpErrorCode) {}

  get remaining(): number {
    return this.bytes.length - this.at
  }

  take(length: number): Uint8Array {
    if (length > this.remaining) throw new OhttpError(this.code, "truncated")
    const out = this.bytes.subarray(this.at, this.at + length)
    this.at += length
    return out
  }

  rest(): Uint8Array {
    return this.take(this.remaining)
  }

  u8(): number {
    return this.take(1)[0]!
  }

  u16(): number {
    const b = this.take(2)
    return (b[0]! << 8) | b[1]!
  }

  varint(): number {
    const first = this.u8()
    const length = 1 << (first >> 6)
    let value = BigInt(first & 0x3f)
    for (const b of this.take(length - 1)) value = (value << 8n) | BigInt(b)
    if (value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new OhttpError(this.code, "integer too large")
    return Number(value)
  }

  /** A varint length followed by that many bytes. */
  prefixed(): Uint8Array {
    return this.take(this.varint())
  }
}

/** Hex string (no 0x prefix) -> Uint8Array */
export function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16)
  }
  return bytes
}

/** Uint8Array -> hex string (no 0x prefix) */
export function toHex(buf: Uint8Array): string {
  return Buffer.from(buf).toString("hex")
}

/** Compare two hex strings (case-insensitive) */
export function hexEqual(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/** Concat two 32-byte coords into flat 64-byte buffer */
export function pointFromXY(x: string, y: string): Buffer {
  return Buffer.concat([fromHex(x), fromHex(y)])
}

/** Split 64-byte flat buffer into {x, y} hex strings */
export function pointToXY(buf: Uint8Array): { x: string; y: string } {
  return {
    x: toHex(buf.slice(0, 32)),
    y: toHex(buf.slice(32, 64)),
  }
}

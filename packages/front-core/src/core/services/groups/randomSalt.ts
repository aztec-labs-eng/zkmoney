/**
 * Random client salt that makes an otherwise identical repeat proposal distinct. Capped below
 * 2^253 so it always parses as a field element.
 */
export function randomSalt(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32))
  bytes[0] &= 0x1f
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}

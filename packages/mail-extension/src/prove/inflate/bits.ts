/**
 * DEFLATE bit order, in the two directions the differential test needs.
 *
 * Bit `p` of a stream is bit `p % 8` of byte `p / 8`, counting from the least significant end.
 * Everything but a Huffman code is written least significant bit first; a Huffman code is written
 * most significant bit first, which `tables.reverseBits` turns back into the same convention.
 */

export class BitReader {
  /** Bits consumed so far. The token stream's witnessed offsets are copies of this. */
  position = 0

  constructor(private readonly bytes: Uint8Array) {}

  get length(): number {
    return this.bytes.length * 8
  }

  /** Read `width` bits, least significant first. Reads past the end are an error, not zeroes. */
  read(width: number): number {
    let out = 0
    for (let i = 0; i < width; i++) out |= this.bit(this.position + i) << i
    this.position += width
    return out >>> 0
  }

  /** Read at `position` without consuming, for peeking at a Huffman code of unknown length. */
  peek(width: number): number {
    let out = 0
    for (let i = 0; i < width; i++) {
      const p = this.position + i
      if (p >= this.length) break
      out |= this.bit(p) << i
    }
    return out >>> 0
  }

  bit(p: number): number {
    if (p >= this.length) throw new RangeError(`bit ${p} past end of ${this.length}`)
    return (this.bytes[p >>> 3]! >>> (p & 7)) & 1
  }

  /** Advance to the next byte boundary, as BTYPE=00 requires before its LEN field. */
  alignToByte(): void {
    this.position = (this.position + 7) & ~7
  }
}

export class BitWriter {
  private readonly bytes: number[] = []

  /** Bits written so far. */
  position = 0

  write(value: number, width: number): void {
    for (let i = 0; i < width; i++) this.writeBit((value >>> i) & 1)
  }

  writeBit(bit: number): void {
    const index = this.position >>> 3
    if (index === this.bytes.length) this.bytes.push(0)
    if (bit) this.bytes[index] |= 1 << (this.position & 7)
    this.position++
  }

  alignToByte(): void {
    while (this.position & 7) this.writeBit(0)
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.bytes)
  }
}

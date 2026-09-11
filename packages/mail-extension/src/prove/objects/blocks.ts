/**
 * `pdf_objects::blocks`, mirrored: the file as a Merkle tree of `BLOCK`-byte blocks, and the regions
 * a leaf opens against its root.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { toField } from "../tree/field"
import { BLOCK, BLOCKS_MAX, BLOCK_TAG, DEPTH } from "./constants"

const PACK = 31

export function blockHash(bytes: Uint8Array, at: number): bigint {
  const packed: bigint[] = [BLOCK_TAG]
  for (let i = 0; i * PACK < BLOCK; i++) {
    let acc = 0n
    for (let j = 0; j < PACK && i * PACK + j < BLOCK; j++) {
      acc = acc * 256n + BigInt(bytes[at + i * PACK + j] ?? 0)
    }
    packed.push(acc)
  }
  return poseidon2Hash(packed)
}

const nodeHash = (l: bigint, r: bigint): bigint => poseidon2Hash([l, r])

/** Every level of the tree over `file`, leaves first, padded with zero blocks. */
export class BlockTree {
  readonly levels: bigint[][]

  constructor(readonly file: Uint8Array) {
    const used = Math.ceil(file.length / BLOCK)
    if (used > BLOCKS_MAX) throw new Error(`${file.length} bytes is past the block tree`)
    let zero = blockHash(new Uint8Array(BLOCK), 0)
    let level = Array.from({ length: BLOCKS_MAX }, (_, i) => (i < used ? blockHash(file, i * BLOCK) : zero))
    this.levels = [level]
    // Past `live`, every node is the zero subtree's, which is one hash per level.
    let live = used
    for (let d = 0; d < DEPTH; d++) {
      const below = zero
      zero = nodeHash(below, below)
      const next: bigint[] = []
      for (let i = 0; i < level.length / 2; i++) {
        next.push(2 * i < live ? nodeHash(level[2 * i]!, level[2 * i + 1]!) : zero)
      }
      this.levels.push(next)
      level = next
      live = Math.ceil(live / 2)
    }
  }

  get root(): bigint {
    return this.levels[DEPTH]![0]!
  }

  path(index: number): bigint[] {
    const out: bigint[] = []
    for (let d = 0, i = index; d < DEPTH; d++, i >>= 1) out.push(this.levels[d]![i ^ 1]!)
    return out
  }

  /** `Region<M>` from the block holding `from`: the bytes and paths `blocks::open` checks. */
  region(from: number, blocks: number): RegionInputs {
    const first = Math.min(Math.floor(Math.max(0, from) / BLOCK), BLOCKS_MAX - blocks)
    const rows: number[][] = []
    const paths: string[][] = []
    for (let j = 0; j < blocks; j++) {
      const at = (first + j) * BLOCK
      rows.push(Array.from({ length: BLOCK }, (_, k) => this.file[at + k] ?? 0))
      paths.push(this.path(first + j).map(toField))
    }
    return { first, blocks: rows, paths }
  }
}

export interface RegionInputs {
  first: number
  blocks: number[][]
  paths: string[][]
}

/** A region no step reads: `open` is called with `live` false and checks nothing of it. */
export function idleRegion(blocks: number): RegionInputs {
  return {
    first: 0,
    blocks: Array.from({ length: blocks }, () => new Array<number>(BLOCK).fill(0)),
    paths: Array.from({ length: blocks }, () => new Array<string>(DEPTH).fill(toField(0))),
  }
}

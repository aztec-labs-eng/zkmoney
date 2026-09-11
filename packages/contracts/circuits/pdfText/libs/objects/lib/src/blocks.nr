//! The file as a Merkle tree of fixed blocks, so a leaf opens the few blocks it reads rather than
//! holding the whole file.
//!
//! A block is `BLOCK` bytes hashed as one Poseidon2 over 31-byte packs; the tree is `DEPTH` levels
//! of Poseidon2 pairs, padded with the hash of a zero block. `file_root` builds it from every byte;
//! `open` checks a run of consecutive blocks against it and hands them to the readers in `header.nr`
//! and `dict.nr` as a `Source` at the run's first byte. Bytes at or past the file's length read as
//! zero whatever the block holds, so what the tree carries past the end is never read.

use crate::source::Source;
use poseidon::poseidon2::Poseidon2;

pub global BLOCK: u32 = 256;
pub global DEPTH: u32 = 10;
/// 256 KiB. The widest corpus invoice is 148,370 bytes.
pub global BLOCKS_MAX: u32 = 1024;

global PACK: u32 = 31;
global PACKS: u32 = (BLOCK + PACK - 1) / PACK;
global BLOCK_TAG: Field = 0x626c6b; // "blk"

pub fn block_hash(b: [u8; BLOCK]) -> Field {
    let mut f: [Field; PACKS + 1] = [0; PACKS + 1];
    f[0] = BLOCK_TAG;
    for i in 0..PACKS {
        let mut acc: Field = 0;
        for j in 0..PACK {
            let k = i * PACK + j;
            if k < BLOCK {
                acc = acc * 256 + b[k] as Field;
            }
        }
        f[1 + i] = acc;
    }
    Poseidon2::hash(f, PACKS + 1)
}

pub fn node_hash(l: Field, r: Field) -> Field {
    Poseidon2::hash([l, r], 2)
}

/// The root over `file`, `F / BLOCK` blocks padded to `BLOCKS_MAX` with zero blocks.
pub fn file_root<let F: u32>(file: [u8; F]) -> Field {
    assert(F % BLOCK == 0, "file bound is not whole blocks");
    let n = F / BLOCK;
    assert(n <= BLOCKS_MAX, "file bound is past the tree");
    let mut zero = block_hash([0; BLOCK]);
    let mut level: [Field; BLOCKS_MAX] = [0; BLOCKS_MAX];
    for i in 0..BLOCKS_MAX {
        if i < n {
            let mut b: [u8; BLOCK] = [0; BLOCK];
            for k in 0..BLOCK {
                b[k] = file[i * BLOCK + k];
            }
            level[i] = block_hash(b);
        }
    }
    let mut live = n;
    for d in 0..DEPTH {
        let width = BLOCKS_MAX >> (d + 1);
        for i in 0..BLOCKS_MAX / 2 {
            if i < width {
                let l = if 2 * i < live { level[2 * i] } else { zero };
                let r = if 2 * i + 1 < live { level[2 * i + 1] } else { zero };
                level[i] = if 2 * i < live { node_hash(l, r) } else { 0 };
            }
        }
        zero = node_hash(zero, zero);
        live = (live + 1) / 2;
    }
    level[0]
}

/// Consecutive blocks from block `first`, each with its path to the root.
pub struct Region<let M: u32> {
    pub first: u32,
    pub blocks: [[u8; BLOCK]; M],
    pub paths: [[Field; DEPTH]; M],
}

/// Check the region against `root` and read it as a `Source` whose offset zero is file offset
/// `first * BLOCK`; the second value is that offset. The source's length stops at the file's end.
pub fn open<let M: u32, let N: u32>(r: Region<M>, root: Field, file_len: u32, live: bool) -> (Source<N>, u32) {
    assert(N == M * BLOCK, "region width is not its blocks");
    assert(!live | (r.first + M <= BLOCKS_MAX), "region runs past the tree");
    let mut bytes: [u8; N] = [0; N];
    for j in 0..M {
        let bits: [bool; DEPTH] = ((r.first + j) as Field).to_le_bits();
        let mut cur = block_hash(r.blocks[j]);
        for d in 0..DEPTH {
            let s = r.paths[j][d];
            let (l, rr) = if bits[d] { (s, cur) } else { (cur, s) };
            cur = node_hash(l, rr);
        }
        assert(!live | (cur == root), "block is not the file's");
        for k in 0..BLOCK {
            bytes[j * BLOCK + k] = r.blocks[j][k];
        }
    }
    let base = r.first * BLOCK;
    let rest = if file_len > base { file_len - base } else { 0 };
    (Source { bytes, len: if rest < N { rest } else { N } }, base)
}

/// Assert `[at, at + w)` lies inside the source, or the source reaches the file's end: a window cut
/// by the region's edge would read zeros that are not the file's.
pub fn covers<let N: u32>(src: Source<N>, at: u32, w: u32, live: bool) {
    assert(!live | (at + w <= N) | (src.len < N), "read runs past its region");
}

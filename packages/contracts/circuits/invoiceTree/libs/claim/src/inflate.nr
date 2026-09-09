//! The DEFLATE bit cursor, carried across chunk edges.
//!
//! A PDF invoice reaches the classifier only after its content streams are inflated, and
//! `inflate::verify` decides a stream by walking it bit by bit: a block header at some bit, then
//! tokens, then the next block's header at whatever bit the last token ended on. Bit positions are
//! therefore a chain in exactly the sense `sha_state` is one, and the seam between two chunks is
//! the same shape — the cursor leaving one range must be the cursor entering the next.
//!
//! # Why the cursor is carried and the LZ77 history is not
//!
//! `boundary.nr` prefers overlap to carry wherever a reader's reach is bounded, and DEFLATE has one
//! of each. A back-reference reaches at most 32,768 bytes into the OUTPUT, which is a bounded reach
//! and therefore a halo; the bit cursor's reach is the whole stream behind it, which no fixed halo
//! covers. So the cursor chains and the window overlaps, and `HALO_BACK` is what would have to pay
//! for the second — see `boundary.nr` for what that costs and why this tree does not spend it.
//!
//! # What a real split still owes
//!
//! A cursor alone does not resume a walk. A chunk edge inside a block also needs that block's two
//! Huffman tables, which live in its header and may be thousands of bits behind the edge, and it
//! needs the output history the next back-reference reads. Whatever carries those must be pinned
//! the way this cursor is, or a leaf resumes a block of its own choosing. Until a leaf inflates,
//! `finalize` refuses any chain that moved, so nothing downstream can read a stub as a walk.

/// Bit of the compressed stream the first chunk's walk starts at.
///
/// Zero, not sixteen: a zlib wrapper's two header bytes are the composing circuit's to skip, and a
/// tree that pinned one of the two forms here would refuse the other.
pub global INFLATE_BIT_START: u32 = 0;

/// Close the chain's far end at the root.
///
/// NOT IMPLEMENTED. The obligation is that the walk consumed the whole stream: `bit_out` lands on
/// the final block's end-of-block code and the bits between it and the byte boundary are zero,
/// which is `inflate::verify`'s own `close_stream` once a leaf runs it. Until then the only
/// honest closure is that no leaf moved the cursor.
pub fn finalize(bit_out: u32) {
    assert(bit_out == INFLATE_BIT_START, "inflate walk is not implemented");
}

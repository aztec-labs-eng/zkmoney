//! One PDF content stream, inflated by a chain of links, and bound at both ends.
//!
//! A link (`chain::verify_link`) walks a slice of the stream's tokens from the cursor its
//! predecessor left. Every link publishes the same two commitments — `compressed_commit`, which is
//! `invoice_commit::page_stream_commit` over `c`, the value the objects visit publishes over the
//! same window of the file, and `content_commit`, which is `invoice_commit::content_absorb` over the
//! whole plaintext from `CONTENT_SEED`, the state the page lane's chain of leaves has to reach —
//! and a link with a predecessor verifies that predecessor's proof and holds its claim to the same
//! stream, the same plaintext and the same key. The escrow verifies the last link alone and reads
//! `closed`, which only a link that walked to the final end-of-block code publishes; the chain
//! behind it is what that link verified.
//!
//! `link_key` is the commitment of the key every predecessor was verified against. A link cannot
//! know its own key, so each publishes the one it used and holds its predecessor to the same
//! value; the escrow pins the last link's to the key it admits, and by induction every link in the
//! chain was proved by this circuit. The first link verifies nothing and enters at the stream's
//! first block, offset zero.
//!
//! The stream is the zlib form a PDF's `/Length` delimits: a two-byte header, the DEFLATE data and
//! an adler32 the DEFLATE check already makes redundant. `c` is not sealed here. Its equality is
//! against a side that is — the objects lane's window is zero past its length — so a tail that is
//! not zero is a seam that does not close. `p` needs no sealing: the absorb binds exactly `p_len`
//! bytes.
//!
//! `C_MAX` is the seam's `PAGE_STREAM_WINDOW`, which is what makes the two commitments one type.
//! `P_MAX` bounds the whole plaintext; `LINK_TOKENS` and `LINK_BYTES` bound one link's walk, and
//! a stream needing more is more links. `MAX_BLOCKS` is the block headers one link reads, from the
//! block its cursor stands in; a link crosses at most one block edge. Measured at bb 5.2.0,
//! UltraHonk: 1,775,318 gates at these bounds, of which
//!
//!      679,600 the predecessor's verification
//!      658,000 the two commitments, the range checks over `p` and `c`, and the two block headers
//!          173 per token walked
//!           26 per plaintext byte walked
//!          4.4 per byte of `C_MAX`
//!
//! so a link is 1.34M gates before it walks anything, and the 51,200-byte plaintext and
//! 12,288-byte stream held whole are most of what is not the verification.

mod chain;
mod tests;

use chain::{Cursor, LinkWitness, verify_link};
use invoice_claim::recursion::{commit, HONK_IDENTIFIER, LEAF_PROOF_SIZE, VKEY_SIZE};
use invoice_commit::{content_absorb, CONTENT_SEED, page_stream_commit, PAGE_STREAM_WINDOW};
use std::verify_proof_with_type;

global C_MAX: u32 = PAGE_STREAM_WINDOW;
global P_MAX: u32 = 51200;
global LINK_TOKENS: u32 = 1280;
global LINK_BYTES: u32 = 8320;
global MAX_BLOCKS: u32 = 2;

/// Where the stream sits in the decoded attachment.
pub struct StreamSpan {
    /// Offset of `c[0]`.
    pub offset: u32,
    /// Bytes of the zlib stream: header, DEFLATE data and adler32. `c` past it is not the stream's.
    pub len: u32,
}

/// The public inputs, in `invoice_escrow::attachment::InflateClaim`'s order.
pub struct InflateClaim {
    pub compressed_commit: Field,
    pub compressed_offset: u32,
    pub compressed_len: u32,
    /// The content chain's final state over `p[0 .. p_len)`.
    pub content_commit: Field,
    /// The walk consumed the stream to its final end-of-block code with the padding bits zero.
    pub closed: bool,
    /// `recursion::commit` of the key this chain's links verify one another against.
    pub link_key: Field,
    /// The cursor this link leaves at: `chain::Cursor`.
    pub p_out: u32,
    pub bit_out: u32,
    pub header_bit_out: u32,
}

pub global CLAIM_FIELDS: u32 = 9;

fn main(
    witness: LinkWitness<C_MAX, P_MAX, LINK_TOKENS, MAX_BLOCKS>,
    span: StreamSpan,
    has_prev: bool,
    prev: InflateClaim,
    prev_proof: [Field; LEAF_PROOF_SIZE],
    link_vk: [Field; VKEY_SIZE],
) -> pub InflateClaim {
    assert(span.len <= C_MAX, "stream longer than PAGE_STREAM_WINDOW");
    assert(witness.start_bit == 16, "the DEFLATE data does not follow a zlib header");
    assert(witness.end_byte + 4 == span.len, "the adler32 trailer does not end the stream");
    assert_zlib_header(witness.c[0], witness.c[1]);

    let link_key = commit(link_vk);
    let compressed_commit = page_stream_commit(witness.c, span.len);
    let content_commit = content_absorb(CONTENT_SEED, witness.p, witness.p_len);

    if has_prev {
        assert(prev.compressed_commit == compressed_commit, "link continues another stream");
        assert(prev.compressed_offset == span.offset, "link continues another window");
        assert(prev.compressed_len == span.len, "link continues another window");
        assert(prev.content_commit == content_commit, "link continues another plaintext");
        assert(prev.link_key == link_key, "predecessor was verified against another key");
        assert(!prev.closed, "link continues a closed stream");
        verify_proof_with_type(link_vk, prev_proof, pack(prev), link_key, HONK_IDENTIFIER);
    }
    let entry = if has_prev {
        Cursor { bit: prev.bit_out, header_bit: prev.header_bit_out, p_off: prev.p_out }
    } else {
        Cursor { bit: 0, header_bit: witness.start_bit, p_off: 0 }
    };

    let exit = verify_link::<C_MAX, P_MAX, LINK_TOKENS, MAX_BLOCKS, LINK_BYTES>(
        witness,
        entry,
        !has_prev,
    );

    InflateClaim {
        compressed_commit,
        compressed_offset: span.offset,
        compressed_len: span.len,
        content_commit,
        closed: witness.finish,
        link_key,
        p_out: exit.p_off,
        bit_out: exit.bit,
        header_bit_out: exit.header_bit,
    }
}

/// A claim as its proof publishes it: the fields of `main`'s return, in order.
fn pack(claim: InflateClaim) -> [Field; CLAIM_FIELDS] {
    [
        claim.compressed_commit,
        claim.compressed_offset as Field,
        claim.compressed_len as Field,
        claim.content_commit,
        claim.closed as Field,
        claim.link_key,
        claim.p_out as Field,
        claim.bit_out as Field,
        claim.header_bit_out as Field,
    ]
}

/// RFC 1950: deflate, a window no wider than 32 KiB, a check that divides, and no preset dictionary.
fn assert_zlib_header(cmf: u8, flg: u8) {
    assert(cmf % 16 == 8, "zlib header names a method other than deflate");
    assert(cmf / 16 <= 7, "zlib header names a window wider than 32 KiB");
    assert((cmf as u32 * 256 + flg as u32) % 31 == 0, "zlib header check does not divide");
    assert((flg / 32) % 2 == 0, "zlib stream wants a preset dictionary");
}

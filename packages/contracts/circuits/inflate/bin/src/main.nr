//! One PDF content stream, inflated whole, and bound at both ends.
//!
//! `inflate::verify` decides that `c` inflates to `p`; this circuit says which bytes those are.
//! `compressed_commit` is `invoice_commit::decoded_commit` over `c` — the value the base64 leaf
//! publishes over the same window of its decoded bytes — and `content_commit` is
//! `invoice_commit::content_absorb` run over the whole plaintext from `CONTENT_SEED`, the state the
//! page lane's chain of leaves has to reach. The escrow holds each seam by one equality. The stream
//! is the zlib form a PDF's `/Length` delimits: a two-byte header, the DEFLATE data, and an adler32
//! the DEFLATE check already makes redundant.
//!
//! `c` is not sealed here. Its equality is against a side that is — the leaf's decode is zero past
//! its window — so a tail that is not zero is a seam that does not close, and sealing would pay for
//! the same thing twice. `p` needs no sealing: the absorb binds exactly `p_len` bytes.
//!
//! The bounds are this lane's measurement point, not a limit of the library: `verify` takes them as
//! generics, so a composing circuit picks its own. `C_MAX` is the seam's `STREAM_WINDOW`, which is
//! what makes the two commitments one type; `P_MAX` covers the Lexware invoice's 22,536-byte
//! stream, the widest of the plan's targets. A stream past either bound is refused, not split: the
//! Xero invoice's, at 11,959 bytes and 49,575 inflated, is one. Measured at bb 5.2.0, UltraHonk:
//!
//!     1,212,644 gates with `verify` alone at `P_MAX` 16,384, 74 per byte of plaintext
//!     1,437,931 `verify` alone at 24,576
//!     1,538,582 with both commitments and the header check, at 24,576
//!
//! and the marginal costs the first decomposes into:
//!
//!         24 gates per plaintext byte      the walk that expands the tokens
//!        168 gates per token               the check that they encode back to the stream
//!        3.3 gates per compressed byte
//!     53,700 gates per block slot          a header and the two code tables it derives
//!      7,000 gates fixed                   the constant lookups every check reads
//!
//! `MAX_BLOCKS` at two covers every stream in the invoice corpus. A stream that has been flushed
//! carries an extra empty stored block per flush and needs one slot more.

use inflate::InflateWitness;
use invoice_commit::{content_absorb, CONTENT_SEED, decoded_commit, STREAM_WINDOW};

global C_MAX: u32 = STREAM_WINDOW;
global P_MAX: u32 = 24576;
global MAX_TOKENS: u32 = 4096;
global MAX_BLOCKS: u32 = 2;

/// Where the stream sits in the decoded attachment, as the base64 leaf counts it.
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
    /// `verify` refuses a walk that does not, so a proof of this circuit is a proof of it.
    pub closed: bool,
}

fn main(
    witness: InflateWitness<C_MAX, P_MAX, MAX_TOKENS, MAX_BLOCKS>,
    span: StreamSpan,
) -> pub InflateClaim {
    assert(span.len <= C_MAX, "stream longer than STREAM_WINDOW");
    assert(witness.start_bit == 16, "the DEFLATE data does not follow a zlib header");
    assert(witness.end_byte + 4 == span.len, "the adler32 trailer does not end the stream");
    assert_zlib_header(witness.c[0], witness.c[1]);

    inflate::verify(witness);

    InflateClaim {
        compressed_commit: decoded_commit(witness.c, span.len),
        compressed_offset: span.offset,
        compressed_len: span.len,
        content_commit: content_absorb(CONTENT_SEED, witness.p, witness.p_len),
        closed: true,
    }
}

/// RFC 1950: deflate, a window no wider than 32 KiB, a check that divides, and no preset dictionary.
fn assert_zlib_header(cmf: u8, flg: u8) {
    assert(cmf % 16 == 8, "zlib header names a method other than deflate");
    assert(cmf / 16 <= 7, "zlib header names a window wider than 32 KiB");
    assert((cmf as u32 * 256 + flg as u32) % 31 == 0, "zlib header check does not divide");
    assert((flg / 32) % 2 == 0, "zlib stream wants a preset dictionary");
}

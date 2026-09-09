//! One block's header: which kind it is, where its data starts and ends, and its two code tables.
//!
//! A block's extent depends on where its end-of-block code sits, and that is only known once its
//! tokens have been walked. So `eob_bit` is the one thing here a prover states rather than the
//! stream deciding: the block loop takes it, and `lib::verify` makes the token walk land on it.

use crate::bitfield::{open, take, take_extra, take_fixed};
use crate::huffman::{Code, derive, identity, select};
use crate::tables::{
    CL_COPIES_PREVIOUS, CL_EXTRA_BITS, CL_LITERAL, CL_ORDER, CL_RUN_BASE, CL_SYMBOLS, DIST_SYMBOLS,
    FIXED_DIST_BITS, FIXED_LIT_BITS, LIT_SYMBOLS,
};

/// Code lengths a dynamic header can spell out: 286 literal/length plus 30 distance.
pub global CL_TOTAL: u32 = 316;

/// Code-length tokens a header can hold. Each writes at least one entry, so this is `CL_TOTAL`.
pub global MAX_CL_TOKENS: u32 = CL_TOTAL;

/// Bits of header before the code-length code lengths: BFINAL, BTYPE, HLIT, HDIST, HCLEN.
global HEADER_BITS: u32 = 17;

/// What one block claims about itself.
pub struct BlockWitness {
    /// Bit the end-of-block code sits at. A stored block has none and puts its end here.
    pub eob_bit: u32,
    /// Tokens this block owns, which for a stored block is its byte count.
    pub token_count: u32,
    /// Code-length tokens its header spends, zero unless it is dynamic.
    pub cl_token_count: u32,
    /// Code-length symbols, padded with zero so a dead entry still indexes a real symbol.
    pub cl_sym: [u32; MAX_CL_TOKENS],
}

/// A block, resolved.
pub struct Block {
    pub is_final: bool,
    /// Bit the first token starts at.
    pub data_bit: u32,
    /// Bit one past the block, which is the next block's header.
    pub end_bit: u32,
    pub lit: Code<LIT_SYMBOLS>,
    pub dist: Code<DIST_SYMBOLS>,
}

/// Read a block's header and settle its tables.
///
/// `live` is false for a block past the stream's last, whose bits are whatever the padding holds.
/// Every assertion here is guarded by it rather than branched around, because a circuit runs both
/// sides of a branch anyway.
pub fn read_block<let N: u32>(
    c: [u8; N],
    header_bit: u32,
    live: bool,
    block: BlockWitness,
) -> Block {
    let guard: Field = live as Field;
    let head = open::<N, 4>(c, header_bit);
    let (bfinal, head) = take_fixed::<1>(head);
    let (btype, head) = take_fixed::<2>(head);
    let (hlit_raw, head) = take_fixed::<5>(head);
    let (hdist_raw, head) = take_fixed::<5>(head);
    let (hclen_raw, _) = take_fixed::<4>(head);
    assert(!(live & (btype == 3)), "reserved block type");

    let stored = btype == 0;
    let dynamic = btype == 2;
    let hlit_claim = hlit_raw as u32 + 257;
    let hdist_claim = hdist_raw as u32 + 1;
    let hclen = hclen_raw as u32 + 4;
    assert(
        !(live & dynamic & ((hlit_claim > 286) | (hdist_claim > 30))),
        "header claims too many symbols",
    );
    // Clamped so a block that is not dynamic, whose five-bit fields are whatever the wire holds,
    // still indexes inside the length array. The assertion above is what makes it a no-op.
    let hlit = if hlit_claim > 286 { 286 } else { hlit_claim };
    let hdist = if hdist_claim > 30 { 30 } else { hdist_claim };

    let stored_start = stored_data_bit(header_bit);
    let stored_len = read_stored_length(c, stored_start, guard * (stored as Field));

    // Only a live dynamic block's header holds code lengths. Anywhere else those bits are token
    // data or padding, and feeding them to `derive` would abort on an alphabet that never existed.
    let coded_lengths = live & dynamic;
    let (cl_bits, cl_start) = read_cl_lengths(c, header_bit + HEADER_BITS, hclen, coded_lengths);
    let (lengths, cl_end) = read_cl_stream(
        c,
        cl_start,
        derive(cl_bits),
        hlit + hdist,
        coded_lengths,
        block,
    );

    let mut lit_bits: [u32; LIT_SYMBOLS] = [0; LIT_SYMBOLS];
    let mut inside = true;
    for symbol in 0..LIT_SYMBOLS {
        inside = inside & (symbol != hlit);
        lit_bits[symbol] = if inside { lengths[symbol] } else { 0 };
    }
    let mut dist_bits: [u32; DIST_SYMBOLS] = [0; DIST_SYMBOLS];
    for symbol in 0..DIST_SYMBOLS {
        let entry = if symbol < hdist { hlit + symbol } else { 0 };
        dist_bits[symbol] = if symbol < hdist { lengths[entry] } else { 0 };
    }

    let lit = select(
        dynamic,
        derive(lit_bits),
        select(stored, identity(), derive(FIXED_LIT_BITS)),
    );
    let dist = select(dynamic, derive(dist_bits), derive(FIXED_DIST_BITS));

    let huffman_data_bit = if dynamic { cl_end } else { header_bit + 3 };
    let data_bit = if stored {
        stored_start + 32
    } else {
        huffman_data_bit
    };
    assert(
        !(live & stored & (block.eob_bit != data_bit + 8 * stored_len)),
        "stored block does not end after its bytes",
    );
    assert(
        !(live & stored & (block.token_count != stored_len)),
        "stored block token count is not its byte count",
    );

    // A Huffman block ends on its end-of-block code, so that code has to be there. Without this the
    // prover would be free to say the block ends anywhere and start the next one there.
    let coded = live & !stored;
    assert(!(coded & (lit.bits[256] == 0)), "block has no end-of-block code");
    // Clamped so a stored or dead block, whose `eob_bit` nothing has pinned yet, still reads
    // inside the array.
    let tail_at = if coded { block.eob_bit } else { header_bit };
    let tail = open::<N, 3>(c, tail_at);
    let _ = take(
        tail,
        lit.bits[256] * coded as u32,
        lit.wire[256],
        coded as Field,
    );

    Block { is_final: bfinal == 1, data_bit, end_bit: block.eob_bit + lit.bits[256], lit, dist }
}

/// A stored block's LEN field starts at the first byte boundary after BFINAL and BTYPE.
fn stored_data_bit(header_bit: u32) -> u32 {
    (header_bit + 3 + 7) / 8 * 8
}

fn read_stored_length<let N: u32>(c: [u8; N], at: u32, guard: Field) -> u32 {
    let window = open::<N, 5>(c, at);
    let (length, window) = take_fixed::<16>(window);
    let (complement, _) = take_fixed::<16>(window);
    assert(guard * (length + complement - 65535) == 0, "stored LEN and NLEN disagree");
    length as u32
}

/// The nineteen three-bit code lengths, in the permuted order the header writes them.
///
/// Only `hclen` of them are on the wire; the rest read a zero-width field and stay zero.
fn read_cl_lengths<let N: u32>(
    c: [u8; N],
    start: u32,
    hclen: u32,
    present: bool,
) -> ([u32; CL_SYMBOLS], u32) {
    let mut bits: [u32; CL_SYMBOLS] = [0; CL_SYMBOLS];
    let mut at = start;
    for i in 0..CL_SYMBOLS {
        let width = if present & (i < hclen) { 3 } else { 0 };
        let window = open::<N, 4>(c, at);
        let (value, _) = take_extra(window, width);
        bits[CL_ORDER[i]] = value as u32;
        at += width;
    }
    (bits, at)
}

/// The code-length stream: the same encode check again, one alphabet down.
///
/// Its tokens repeat, so the lengths they spell out come from the same one-token-step-per-entry
/// walk `lib::verify` uses for the plaintext.
fn read_cl_stream<let N: u32>(
    c: [u8; N],
    start: u32,
    cl: Code<CL_SYMBOLS>,
    total: u32,
    live: bool,
    block: BlockWitness,
) -> ([u32; CL_TOTAL], u32) {
    let mut runs: [Field; MAX_CL_TOKENS] = [0; MAX_CL_TOKENS];
    let mut values: [Field; MAX_CL_TOKENS] = [0; MAX_CL_TOKENS];
    let mut copies: [Field; MAX_CL_TOKENS] = [0; MAX_CL_TOKENS];
    let mut at = start;
    let mut spelled: Field = 0;
    let mut alive = live;

    for i in 0..MAX_CL_TOKENS {
        alive = alive & (i != block.cl_token_count);
        let guard: Field = alive as Field;
        let symbol = block.cl_sym[i];
        let width = cl.bits[symbol];
        assert(!(alive & (width == 0)), "code-length symbol has no code");

        let window = open::<N, 3>(c, at);
        let rest = take(window, width, cl.wire[symbol], guard);
        let extra_bits = CL_EXTRA_BITS[symbol];
        let (extra, _) = take_extra(rest, extra_bits);

        let run = CL_RUN_BASE[symbol] + extra;
        runs[i] = if alive { run } else { (CL_TOTAL + 1) as Field };
        values[i] = CL_LITERAL[symbol];
        copies[i] = CL_COPIES_PREVIOUS[symbol];
        spelled += guard * run;
        at += if alive { width + extra_bits } else { 0 };
    }
    assert(!live | (spelled == total as Field), "code lengths do not fill the alphabet");

    let mut lengths: [u32; CL_TOTAL] = [0; CL_TOTAL];
    let mut token: u32 = 0;
    let mut done: Field = 0;
    let mut previous: Field = 0;
    for entry in 0..CL_TOTAL {
        let run = runs[token];
        let value = copies[token] * previous + values[token];
        lengths[entry] = value as u32;
        previous = value;
        let last = (done + 1) == run;
        done = if last { 0 } else { done + 1 };
        token += last as u32;
    }
    (lengths, at)
}

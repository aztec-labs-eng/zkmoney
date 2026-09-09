//! Prove that a DEFLATE stream inflates to a claimed plaintext, by proving it compresses back.
//!
//! Deciding what a stream inflates to means parsing bits, and bit parsing in a circuit is a search:
//! a Huffman code's length is not known until the code has been read. So this decides nothing. The
//! prover hands over the LZ77 token stream, and the circuit checks two things that need no parsing:
//!
//!   1. the tokens expand to the claimed plaintext, by literal copies and back-references into
//!      output already produced;
//!   2. the tokens encode back to the compressed bytes, field by field, at offsets that chain.
//!
//! A prefix code is injective, so exactly one token stream encodes to a given run of bits. Any
//! stream satisfying (2) is therefore the one an inflater would have decoded, and (1) then says
//! what it decodes to. There is no search and no ambiguity, and a lying prover has nowhere to go.
//!
//! # What has to be constrained or the argument leaks
//!
//! The code tables are **derived**, never witnessed: `huffman::derive` computes them from the code
//! lengths, and a witnessed table would let a prover choose what a run of bits means. A dynamic
//! block's lengths are themselves Huffman coded, so `header::read_cl_stream` applies the same
//! encode check one alphabet down. Every token must use a symbol whose code length is non-zero and
//! whose run is non-zero, or a token could be inserted that spends no bits or emits no bytes. And
//! the bit accounting is closed at both ends: blocks chain from `start_bit`, each block's tokens
//! land exactly on its end-of-block code, that code is checked to be there, the block flagged
//! final is the last, and the bits between its end and the byte boundary are zero.
//!
//! # What the caller still owes
//!
//! Nothing here binds `c` or `p` to anything, and that is deliberate: the compressed bytes are
//! signed somewhere upstream and the plaintext is read by something downstream, so the composing
//! circuit is the one that has to hash both and to say `start_bit` and `end_byte` are the region
//! it signed.
//!
//! Hash the **prefixes**, not the arrays. `c` past `end_byte` and `p` past `p_len` are never
//! touched here, so a prover is free to put anything in either tail. A variable-length hash over
//! `p[0..p_len]` is what closes that, and it is what the recursion tree already takes.

pub mod bitfield;
pub mod header;
pub mod huffman;
pub mod tables;
mod tests;

use bitfield::{open, take, take_extra};
use header::{Block, BlockWitness, read_block};
use tables::{
    DIST_BASE, DIST_EXTRA_BITS, DIST_SYMBOLS, IS_MATCH, LEN_EXTRA_BITS, LIT_SYMBOLS, RUN_BASE,
};

/// Slack past the stream so a window opened near its end still has seven bytes to read.
pub global C_PAD: u32 = 16;

/// Everything the prover supplies, sized by the caller.
///
/// `C` is compressed bytes, `P` plaintext bytes, `T` tokens and `B` blocks. `T` must exceed the
/// stream's token count by at least one, because the plaintext walk parks on the slot past the
/// last token once it runs out.
///
/// Padding matters. Entries past `n_tokens` and `n_blocks` are never checked, but they are still
/// read, so every symbol index must be one the tables have a slot for. Zero does.
pub struct InflateWitness<let C: u32, let P: u32, let T: u32, let B: u32> {
    pub c: [u8; C],
    /// Bit the first block's header starts at. Sixteen for a zlib-wrapped stream, zero for a raw one.
    pub start_bit: u32,
    /// Byte one past the DEFLATE stream, which is before a zlib trailer.
    pub end_byte: u32,
    /// The claimed plaintext, zero-padded.
    pub p: [u8; P],
    pub p_len: u32,
    pub n_blocks: u32,
    pub blocks: [BlockWitness; B],
    pub n_tokens: u32,
    /// Literal/length symbol per token. Below 256 it is the literal itself.
    pub tok_sym: [u32; T],
    /// Distance symbol per token, ignored for a literal.
    pub tok_dist_sym: [u32; T],
    /// Which block each token belongs to. Non-decreasing, and pinned at every block's edges.
    pub tok_block: [u32; T],
}

/// Every block's tables, laid end to end so one read reaches any block's entry for any symbol.
struct Tables<let B: u32> {
    lit_bits: [u32; B * LIT_SYMBOLS],
    lit_wire: [Field; B * LIT_SYMBOLS],
    dist_bits: [u32; B * DIST_SYMBOLS],
    dist_wire: [Field; B * DIST_SYMBOLS],
}

/// Assert `p[0..p_len]` is what `c[start_bit / 8 .. end_byte]` inflates to.
pub fn verify<let C: u32, let P: u32, let T: u32, let B: u32>(w: InflateWitness<C, P, T, B>) {
    assert(w.n_blocks > 0, "a stream has at least one block");
    assert(w.n_blocks <= B, "too many blocks");
    assert(w.n_tokens < T, "no room for the token the plaintext walk ends on");
    assert(w.p_len <= P, "plaintext longer than the circuit holds");
    assert(w.end_byte <= C, "stream longer than the circuit holds");
    assert(w.start_bit < w.end_byte * 8, "the stream is empty");

    let mut c: [u8; C + C_PAD] = [0; C + C_PAD];
    for i in 0..C {
        c[i] = w.c[i];
    }

    let (tables, data_bit, first_token, end_bit) = walk_blocks(c, w);
    let (runs, values, ends) = walk_tokens(c, w, tables, data_bit);
    close_blocks(w, data_bit, first_token, ends);
    expand(w, runs, values);
    close_stream(c, w, end_bit);
}

/// Read every block header, chaining each block's start off the last one's end.
fn walk_blocks<let C: u32, let P: u32, let T: u32, let B: u32>(
    c: [u8; C + C_PAD],
    w: InflateWitness<C, P, T, B>,
) -> (Tables<B>, [u32; B], [u32; B], u32) {
    let mut tables = Tables {
        lit_bits: [0; B * LIT_SYMBOLS],
        lit_wire: [0; B * LIT_SYMBOLS],
        dist_bits: [0; B * DIST_SYMBOLS],
        dist_wire: [0; B * DIST_SYMBOLS],
    };
    let mut data_bit: [u32; B] = [0; B];
    let mut first_token: [u32; B] = [0; B];
    let mut at = w.start_bit;
    let mut counted: u32 = 0;
    let mut end_bit = w.start_bit;

    for b in 0..B {
        let live = b < w.n_blocks;
        let last = b + 1 == w.n_blocks;
        // A dead block re-reads the stream's own first bits rather than running off the array.
        let header_bit = if live { at } else { w.start_bit };
        let block: Block = read_block(c, header_bit, live, w.blocks[b]);
        assert(!live | (block.is_final == last), "BFINAL does not mark the last block");

        for symbol in 0..LIT_SYMBOLS {
            tables.lit_bits[b * LIT_SYMBOLS + symbol] = block.lit.bits[symbol];
            tables.lit_wire[b * LIT_SYMBOLS + symbol] = block.lit.wire[symbol];
        }
        for symbol in 0..DIST_SYMBOLS {
            tables.dist_bits[b * DIST_SYMBOLS + symbol] = block.dist.bits[symbol];
            tables.dist_wire[b * DIST_SYMBOLS + symbol] = block.dist.wire[symbol];
        }

        data_bit[b] = block.data_bit;
        first_token[b] = counted;
        counted += if live { w.blocks[b].token_count } else { 0 };
        end_bit = if live { block.end_bit } else { end_bit };
        at = if live { block.end_bit } else { at };
    }
    assert(counted == w.n_tokens, "block token counts do not sum to the token count");
    (tables, data_bit, first_token, end_bit)
}

/// Check every token's fields against the stream, and record what each expands to.
fn walk_tokens<let C: u32, let P: u32, let T: u32, let B: u32>(
    c: [u8; C + C_PAD],
    w: InflateWitness<C, P, T, B>,
    tables: Tables<B>,
    data_bit: [u32; B],
) -> ([Field; T], [u32; T], [u32; T]) {
    let mut runs: [Field; T] = [0; T];
    let mut values: [u32; T] = [0; T];
    let mut ends: [u32; T] = [0; T];
    let mut alive = true;
    let mut previous_block: u32 = 0;
    let mut previous_end = w.start_bit;
    let mut spelled: Field = 0;

    for i in 0..T {
        alive = alive & (i != w.n_tokens);
        let guard: Field = alive as Field;
        // Padding holds zero, which would read as a step backwards, so a dead token stays in the
        // last live one's block. Nothing about it is checked either way.
        let block = if alive {
            w.tok_block[i]
        } else {
            previous_block
        };
        // Non-decreasing, bounded by a range check rather than a comparison. `close_blocks` pins
        // it at every block's edges, and this squeezes everything in between. The step can exceed
        // one, because a block with no tokens is skipped over rather than landed on.
        (block as Field - previous_block as Field).assert_max_bit_size::<8>();
        let opens = (i == 0) | (block != previous_block);
        let chained = if opens { data_bit[block] } else { previous_end };
        let at = if alive { chained } else { w.start_bit };

        let window = open::<C + C_PAD, 7>(c, at);
        let symbol = w.tok_sym[i];
        let bits = tables.lit_bits[block * LIT_SYMBOLS + symbol];
        assert(!(alive & (bits == 0)), "token uses a symbol the block has no code for");
        let rest = take(
            window,
            bits,
            tables.lit_wire[block * LIT_SYMBOLS + symbol],
            guard,
        );

        let len_extra_bits = LEN_EXTRA_BITS[symbol];
        let (len_extra, rest) = take_extra(rest, len_extra_bits);

        let matched = IS_MATCH[symbol];
        let is_match = matched == 1;
        let distance_symbol = w.tok_dist_sym[i];
        let slot = block * DIST_SYMBOLS + distance_symbol;
        let distance_bits = if is_match { tables.dist_bits[slot] } else { 0 };
        assert(!(alive & is_match & (distance_bits == 0)), "match uses an unused distance symbol");
        let rest = take(rest, distance_bits, matched * tables.dist_wire[slot], guard);

        let dist_extra_bits = if is_match {
            DIST_EXTRA_BITS[distance_symbol]
        } else {
            0
        };
        let (dist_extra, _) = take_extra(rest, dist_extra_bits);

        // Zero for end-of-block and for the two symbols no length uses, which is what stops a token
        // that emits nothing from parking the plaintext walk on itself.
        let run = RUN_BASE[symbol] + len_extra;
        assert(!(alive & (run == 0)), "token emits nothing");

        let distance = DIST_BASE[distance_symbol] + dist_extra as u32;
        let emitted = if is_match { distance } else { symbol };
        runs[i] = if alive { run } else { (P + 1) as Field };
        values[i] = if alive { emitted } else { 0 };
        spelled += guard * run;

        let end = at + bits + len_extra_bits + distance_bits + dist_extra_bits;
        ends[i] = end;
        previous_end = end;
        previous_block = block;
    }
    assert(spelled == w.p_len as Field, "tokens do not cover the plaintext exactly");
    (runs, values, ends)
}

/// Pin each block's token range, which is what makes the witnessed block index per token honest.
///
/// A non-decreasing index fixed at both edges of every non-empty block is squeezed to that block in
/// between, and the ranges tile the tokens because the counts sum to `n_tokens`.
fn close_blocks<let C: u32, let P: u32, let T: u32, let B: u32>(
    w: InflateWitness<C, P, T, B>,
    data_bit: [u32; B],
    first_token: [u32; B],
    ends: [u32; T],
) {
    for b in 0..B {
        let live = b < w.n_blocks;
        let stated = w.blocks[b].token_count;
        let filled = live & (stated != 0);
        // Clamped so a block with no tokens does not underflow its way to a last one. Its own
        // first index is the next block's, which is in range because the counts sum to `n_tokens`.
        let count = if filled { stated } else { 1 };
        let first = first_token[b];
        let last = first + count - 1;
        assert(!filled | (w.tok_block[first] == b), "a block's first token is not in it");
        assert(!filled | (w.tok_block[last] == b), "a block's last token is not in it");
        // An empty block ends where its data would have started, so its own bits still account.
        let reached = if filled { ends[last] } else { data_bit[b] };
        assert(!live | (reached == w.blocks[b].eob_bit), "tokens do not reach end-of-block");
    }
}

/// Walk the plaintext one byte at a time, taking one step through the tokens for each.
///
/// The token past the last is padded with a run longer than the plaintext, so the walk parks there
/// and its check falls away: a distance of zero makes the byte its own source.
fn expand<let C: u32, let P: u32, let T: u32, let B: u32>(
    w: InflateWitness<C, P, T, B>,
    runs: [Field; T],
    values: [u32; T],
) {
    let mut token: u32 = 0;
    let mut done: Field = 0;

    for offset in 0..P {
        let run = runs[token];
        let value = values[token];
        let literal = run == 1;
        let back = if literal { 0 } else { value };
        let source = offset - back;
        let expected = if literal {
            value as Field
        } else {
            w.p[source] as Field
        };
        assert(w.p[offset] as Field == expected, "plaintext byte is not what the token says");

        let last = (done + 1) == run;
        done = if last { 0 } else { done + 1 };
        token += last as u32;
    }
}

/// Close the bit accounting: the stream ends where the last block does, and its pad bits are zero.
fn close_stream<let C: u32, let P: u32, let T: u32, let B: u32>(
    c: [u8; C + C_PAD],
    w: InflateWitness<C, P, T, B>,
    end_bit: u32,
) {
    let padded = (end_bit + 7) / 8 * 8;
    assert(padded == w.end_byte * 8, "the stream does not end in its last byte");
    let window = open::<C + C_PAD, 2>(c, end_bit);
    let (pad, _) = take_extra(window, padded - end_bit);
    assert(pad == 0, "pad bits after the last block are not zero");
}

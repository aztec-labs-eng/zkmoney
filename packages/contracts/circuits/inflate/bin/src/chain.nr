//! One link of the chain that inflates a stream longer than one circuit holds.
//!
//! `inflate::verify` decides a whole stream in one circuit, and a page's content stream can be
//! more tokens and more plaintext than one circuit's gates hold. A link walks a slice of the
//! tokens instead. It enters at a `Cursor` — the bit the next token's code starts at, the header of
//! the block that token is in, and the plaintext offset it lands at — and leaves at another. Every
//! link holds the whole compressed stream and the whole plaintext, so a back-reference reaches the
//! same history `verify` gives it; what binds one link's plaintext to the next is a commitment
//! over all of it, which the composing circuit computes in every link and holds equal across the
//! seam.
//!
//! A link reads `B` block headers from the block the cursor stands in: slot 0 is that block, at
//! the cursor's header bit, and each later slot is chained off the previous slot's end-of-block
//! code, so a slot's tables come from a header the walk itself reached. A link's tokens land on
//! those codes exactly as `verify`'s do, and a link that leaves a block leaves it on its
//! end-of-block code, for the next one. A block with no tokens is crossed by `advance`, which moves
//! the cursor over slots whose data starts where it ends.
//!
//! `finish` closes the stream: the cursor stands on the final block's end-of-block code, the
//! plaintext is spelled to `p_len`, and the pad bits are zero. The composing circuit says the first
//! link entered at the stream's first block and every link entered where the last one left.

use inflate::bitfield::{open, take, take_extra};
use inflate::C_PAD;
use inflate::header::{Block, BlockWitness, read_block};
use inflate::tables::{
    DIST_BASE, DIST_EXTRA_BITS, DIST_SYMBOLS, IS_MATCH, LEN_EXTRA_BITS, LIT_SYMBOLS, RUN_BASE,
};

/// Where a link enters and leaves the walk.
pub struct Cursor {
    /// Bit the next token's code starts at; once a block's tokens are done, its end-of-block bit.
    pub bit: u32,
    /// Header bit of the block the cursor stands in.
    pub header_bit: u32,
    /// Plaintext bytes spelled so far.
    pub p_off: u32,
}

/// Everything the prover supplies for one link. `C`, `P` and `B` are as `inflate::InflateWitness`
/// has them; `T` is tokens this link walks, one more than it needs.
pub struct LinkWitness<let C: u32, let P: u32, let T: u32, let B: u32> {
    pub c: [u8; C],
    /// Bit the stream's first block header starts at. Sixteen behind a zlib header.
    pub start_bit: u32,
    /// Byte one past the DEFLATE stream, which is before a zlib trailer.
    pub end_byte: u32,
    /// The whole plaintext, zero-padded.
    pub p: [u8; P],
    pub p_len: u32,
    /// Block slots read, from the cursor's block on.
    pub n_blocks: u32,
    pub blocks: [BlockWitness; B],
    pub n_tokens: u32,
    pub tok_sym: [u32; T],
    pub tok_dist_sym: [u32; T],
    /// Slot each token is in, the cursor's block being zero. Non-decreasing.
    pub tok_block: [u32; T],
    /// Slots with no tokens the cursor moves over after the last token.
    pub advance: u32,
    /// The link closes the stream.
    pub finish: bool,
}

/// Every slot's tables and edges, laid end to end so one read reaches any slot's entry.
struct Slots<let B: u32> {
    lit_bits: [u32; B * LIT_SYMBOLS],
    lit_wire: [Field; B * LIT_SYMBOLS],
    dist_bits: [u32; B * DIST_SYMBOLS],
    dist_wire: [Field; B * DIST_SYMBOLS],
    header_bit: [u32; B],
    data_bit: [u32; B],
    eob_bit: [u32; B],
    end_bit: [u32; B],
    is_final: [bool; B],
}

/// Walk the link's tokens from `entry` and return where it leaves. `N` bounds the plaintext bytes
/// one link spells. `first` is the stream's first link, which enters at its first block's data.
pub fn verify_link<let C: u32, let P: u32, let T: u32, let B: u32, let N: u32>(
    w: LinkWitness<C, P, T, B>,
    entry: Cursor,
    first: bool,
) -> Cursor {
    assert(w.n_blocks > 0, "a link reads at least one block");
    assert(w.n_blocks <= B, "too many blocks");
    assert(w.n_tokens < T, "no room for the token the plaintext walk ends on");
    assert(w.p_len <= P, "plaintext longer than the circuit holds");
    assert(w.end_byte <= C, "stream longer than the circuit holds");
    assert(entry.header_bit < w.end_byte * 8, "the cursor is past the stream");
    assert(
        !first | ((entry.header_bit == w.start_bit) & (entry.p_off == 0)),
        "the first link does not enter at the stream's first block",
    );

    let mut c: [u8; C + C_PAD] = [0; C + C_PAD];
    for i in 0..C {
        c[i] = w.c[i];
    }

    let slots = read_slots(c, w, entry.header_bit);
    let start = if first { slots.data_bit[0] } else { entry.bit };
    let (runs, values, last_slot, bit, spelled_field) = walk_tokens(c, w, slots, start);
    // Exact: a link's runs sum to less than 2^32.
    let spelled = spelled_field as u32;

    // Advancing leaves the last token's block on its end-of-block code and crosses only blocks
    // with no tokens.
    let exit_slot = last_slot + w.advance;
    assert(exit_slot < w.n_blocks, "advance runs past the blocks read");
    assert((w.advance == 0) | (bit == slots.eob_bit[last_slot]), "tokens do not reach end-of-block");
    for s in 0..B {
        let crossed = (s > last_slot) & (s <= exit_slot);
        assert(!crossed | (slots.data_bit[s] == slots.eob_bit[s]), "an advanced-over block has tokens");
    }
    let exit_bit = if w.advance == 0 { bit } else { slots.eob_bit[exit_slot] };

    assert(entry.p_off + spelled <= w.p_len, "link spells past the plaintext");
    expand::<C, P, T, B, N>(w, runs, values, entry.p_off, spelled);
    let p_off = entry.p_off + spelled;

    if w.finish {
        assert(slots.is_final[exit_slot], "the stream does not end in a final block");
        assert(exit_bit == slots.eob_bit[exit_slot], "tokens do not reach the final end-of-block");
        assert(p_off == w.p_len, "the plaintext is not spelled to its end");
        close_stream(c, w.end_byte, slots.end_bit[exit_slot]);
    }
    Cursor { bit: exit_bit, header_bit: slots.header_bit[exit_slot], p_off }
}

/// Read every slot's header, slot 0 at the cursor's header bit and each later one off the last's end.
fn read_slots<let C: u32, let P: u32, let T: u32, let B: u32>(
    c: [u8; C + C_PAD],
    w: LinkWitness<C, P, T, B>,
    entry_header_bit: u32,
) -> Slots<B> {
    let mut slots = Slots {
        lit_bits: [0; B * LIT_SYMBOLS],
        lit_wire: [0; B * LIT_SYMBOLS],
        dist_bits: [0; B * DIST_SYMBOLS],
        dist_wire: [0; B * DIST_SYMBOLS],
        header_bit: [0; B],
        data_bit: [0; B],
        eob_bit: [0; B],
        end_bit: [0; B],
        is_final: [false; B],
    };
    let mut at = entry_header_bit;
    for b in 0..B {
        let live = b < w.n_blocks;
        // A dead slot re-reads the cursor's own header rather than running off the array.
        let header_bit = if live { at } else { entry_header_bit };
        let block: Block = read_block(c, header_bit, live, w.blocks[b]);
        assert(!(live & block.is_final) | (b + 1 == w.n_blocks), "a block is read after the final one");

        for symbol in 0..LIT_SYMBOLS {
            slots.lit_bits[b * LIT_SYMBOLS + symbol] = block.lit.bits[symbol];
            slots.lit_wire[b * LIT_SYMBOLS + symbol] = block.lit.wire[symbol];
        }
        for symbol in 0..DIST_SYMBOLS {
            slots.dist_bits[b * DIST_SYMBOLS + symbol] = block.dist.bits[symbol];
            slots.dist_wire[b * DIST_SYMBOLS + symbol] = block.dist.wire[symbol];
        }
        slots.header_bit[b] = header_bit;
        slots.data_bit[b] = block.data_bit;
        slots.eob_bit[b] = w.blocks[b].eob_bit;
        slots.end_bit[b] = block.end_bit;
        slots.is_final[b] = block.is_final;
        at = if live { block.end_bit } else { at };
    }
    slots
}

/// Check every token's fields against the stream from `start`, and record what each expands to.
/// Returns the runs and values, the last token's slot, the bit one past it, and the bytes spelled.
fn walk_tokens<let C: u32, let P: u32, let T: u32, let B: u32>(
    c: [u8; C + C_PAD],
    w: LinkWitness<C, P, T, B>,
    slots: Slots<B>,
    start: u32,
) -> ([Field; T], [u32; T], u32, u32, Field) {
    let mut runs: [Field; T] = [0; T];
    let mut values: [u32; T] = [0; T];
    let mut alive = true;
    let mut previous_slot: u32 = 0;
    let mut previous_end = start;
    let mut spelled: Field = 0;

    for i in 0..T {
        alive = alive & (i != w.n_tokens);
        let guard: Field = alive as Field;
        // Padding holds zero, which would read as a step backwards, so a dead token stays in the
        // last live one's slot. Nothing about it is checked either way.
        let slot = if alive {
            w.tok_block[i]
        } else {
            previous_slot
        };
        // A step of one at most: a block with no tokens is crossed by `advance`, never by the walk.
        (slot as Field - previous_slot as Field).assert_max_bit_size::<1>();
        let opens = slot != previous_slot;
        // Leaving a block lands on its end-of-block code.
        assert(
            !(alive & opens) | (previous_end == slots.eob_bit[previous_slot]),
            "tokens do not reach end-of-block",
        );
        let chained = if opens { slots.data_bit[slot] } else { previous_end };
        let at = if alive { chained } else { w.start_bit };

        let window = open::<C + C_PAD, 7>(c, at);
        let symbol = w.tok_sym[i];
        let bits = slots.lit_bits[slot * LIT_SYMBOLS + symbol];
        assert(!(alive & (bits == 0)), "token uses a symbol the block has no code for");
        let rest = take(window, bits, slots.lit_wire[slot * LIT_SYMBOLS + symbol], guard);

        let len_extra_bits = LEN_EXTRA_BITS[symbol];
        let (len_extra, rest) = take_extra(rest, len_extra_bits);

        let matched = IS_MATCH[symbol];
        let is_match = matched == 1;
        let distance_symbol = w.tok_dist_sym[i];
        let index = slot * DIST_SYMBOLS + distance_symbol;
        let distance_bits = if is_match { slots.dist_bits[index] } else { 0 };
        assert(!(alive & is_match & (distance_bits == 0)), "match uses an unused distance symbol");
        let rest = take(rest, distance_bits, matched * slots.dist_wire[index], guard);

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
        previous_end = if alive { end } else { previous_end };
        previous_slot = slot;
    }
    (runs, values, previous_slot, previous_end, spelled)
}

/// Walk `spelled` bytes of plaintext from `from`, one token step per byte.
///
/// The token past the last is padded with a run longer than the plaintext, so the walk parks there
/// once the live tokens are spent: a distance of zero makes each later byte its own source, so the
/// walk runs to `N` checking nothing more. The plaintext is read through a copy `N` bytes longer,
/// which is what keeps those reads inside the array wherever `from` is.
fn expand<let C: u32, let P: u32, let T: u32, let B: u32, let N: u32>(
    w: LinkWitness<C, P, T, B>,
    runs: [Field; T],
    values: [u32; T],
    from: u32,
    spelled: u32,
) {
    assert(spelled <= N, "link spells more bytes than it walks");
    let mut p: [u8; P + N] = [0; P + N];
    for i in 0..P {
        p[i] = w.p[i];
    }
    let mut token: u32 = 0;
    let mut done: Field = 0;

    for j in 0..N {
        let offset = from + j;
        let run = runs[token];
        let value = values[token];
        let literal = run == 1;
        let back = if literal { 0 } else { value };
        let source = offset - back;
        let expected = if literal {
            value as Field
        } else {
            p[source] as Field
        };
        assert(p[offset] as Field == expected, "plaintext byte is not what the token says");

        let last = (done + 1) == run;
        done = if last { 0 } else { done + 1 };
        token += last as u32;
    }
}

/// The stream ends where the final block does, and its pad bits are zero.
fn close_stream<let C: u32>(c: [u8; C + C_PAD], end_byte: u32, end_bit: u32) {
    let padded = (end_bit + 7) / 8 * 8;
    assert(padded == end_byte * 8, "the stream does not end in its last byte");
    let window = open::<C + C_PAD, 2>(c, end_bit);
    let (pad, _) = take_extra(window, padded - end_bit);
    assert(pad == 0, "pad bits after the last block are not zero");
}

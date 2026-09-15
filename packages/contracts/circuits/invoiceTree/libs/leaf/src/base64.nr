//! A chunk of the signed body proven to be base64 — so proven to hold no answer of its own — and
//! decoded, so the attachment it encodes can be read by the lanes downstream.
//!
//! The signed body of a real invoice is mostly a base64-encoded attachment, and every currency
//! figure the classifier recognises needs a `.` or a `,` — neither of which is a base64 character.
//! So a range proven to be base64 needs no sweep. It still needs the hash, because `bh=` covers
//! every byte of the body and nothing may be appended to or dropped from the preimage.
//!
//! What it holds is unreadable until decoded, and the decode is the second thing this leaf does:
//! the chunk's characters become bytes, and the claim commits to one window of those bytes — the
//! window a PDF content stream sits at — for the inflate proof to be held to. The tree therefore
//! covers the attachment and, through that one window, reads into it.
//!
//! `invoice_claim::boundary` carries the argument that skipping the sweep is the SAME verdict the
//! sweep would have reached at every offset the range owns, for figures, for payout destinations,
//! and for what the reference scanner still owes. Read it before changing the alphabet below.
//!
//! # The alphabet, exactly
//!
//! Sixty-six byte values are admitted, and each is admitted for a reason:
//!
//!     A-Z a-z 0-9 + /   the base64 alphabet of RFC 4648 §4, less its padding
//!     CR LF             MIME wraps an encoded payload at 76 characters, so a run holds line breaks
//!
//! `=` is the ONE base64 character refused, and refusing it is load-bearing rather than tidy:
//! `invoice_destination::scan` introduces a label's value with a run of `[ \t:=]`, so admitting `=`
//! would make `iban=GB29NWBK60161331926819` a payout destination read out of a range nothing swept.
//! What `=` encodes is the one or two padding bytes at the very end of a payload, so a range that
//! stops short of them costs a boundary move, and boundary moves are free. The decoder never meets
//! padding for the same reason.
//!
//! Nothing else is admitted. Not space or tab, which are in that same gap class; not `.` or `,`,
//! which every figure shape needs; not `£`, `$` or `€`; and not the zero byte, which is what a read
//! off the end of the body returns.
//!
//! The membership test is the decoder's own table read: `SEXTET` maps every byte to its sextet, to
//! `BREAK` for a line break, or to `REFUSED`, and one inequality per byte is the whole test.
//!
//! # Decoding, and where a quartet starts
//!
//! Four characters are three bytes, and a line break between them is skipped wherever it falls —
//! RFC 2045 decoders ignore every byte outside the alphabet, and a leaf reads the body as
//! transmitted, line breaks included. Each character completes at most one byte, so the walk emits
//! one byte per character at three of the four phases and none at the first, and a chunk cut
//! mid-quartet emits what its last characters determine and claims only its complete quartets.
//!
//! Which character opens a quartet is not the leaf's to know: chunk starts are block-aligned and
//! the sweep chunk before the first base64 chunk is a fixed width, so a base64 chunk begins wherever
//! the body put it, mid-line and mid-quartet. `head_skip` is the planner's answer — the bytes at
//! the chunk's head before its first quartet-aligned character, a line break among them included —
//! and the decode starts there at phase zero. A quartet split across two chunks belongs to neither.
//!
//! The leaf does not verify the skip, and cannot: alignment is counted from the payload's first
//! character, which is in another leaf's range. A wrong skip decodes bytes that are not the
//! attachment's, and no stream inflates out of them, so the planner's rule is liveness. Anchoring
//! the first decoded byte to the attachment's first byte is the object lane's obligation, and it is
//! the same obligation whether the skip is stated or the boundary moved.
//!
//! # What the decode costs
//!
//!     bb gates, bb 5.2.0-nightly.20260807, B64_CHUNK_BYTES = 13,184
//!
//!     1,378,453   alphabet test and hash, the claim's decoded block zero
//!     1,637,843   decoded, one `STREAM_WINDOW` committed
//!     2,025,247   the same at 16,448 characters, over the 1,800,718 wall
//!
//! So the decode is 19.7 gates a character over the alphabet test it replaces, and the leaf keeps
//! 162,875 to the wall at the shipped width. A chunk wide enough to hold the Xero invoice's
//! 11,959-byte stream does not fit; that stream does not fit the inflate proof either, and is
//! refused there.
//!
//! # The window the claim commits to
//!
//! `decoded_offset` and `decoded_len` name a window of this chunk's decoded bytes, `STREAM_WINDOW`
//! wide at most, sealed past its length. `decoded_commit` is `invoice_commit::decoded_commit` over
//! it — the value the inflate proof publishes as `compressed_commit` over the bytes it consumed, so
//! the escrow holds the two by one equality. The window must lie inside the complete quartets the
//! chunk decoded; a chunk that holds no stream states a zero length and publishes zeros. A stream
//! straddling two chunks has no window, and the planner keeps a stream whole by where it cuts.
//!
//! Extracting that window a byte at a time costs 84,159 gates, nearly all of it `STREAM_WINDOW`
//! reads at a witnessed offset. A leaf that also absorbs its decode has already rolled every pack of
//! those bytes, and `window_from_roll` reads the window's packs straight out of that roll for 5,876.
//! The bound leaf takes it; the plain leaf, which rolls nothing, does not.
//!
//! # What the planner owes, and what it cannot get wrong
//!
//! The alphabet is PROVEN, not witnessed, so which range is base64 is as free a choice as where a
//! boundary goes. A prover who labelled a text region as base64 would have to produce text with no
//! separator, no space and no colon in it, which is not text. So the planner is liveness only, the
//! way `plan.ts` already is — a wrong range is an unprovable leaf, never a hidden figure. MIME part
//! headers need no special handling for the same reason: `name="invoice.pdf"` carries a dot, a quote
//! and a space, and this leaf refuses all three.
//!
//! Two liveness rules follow from the alphabet covering the forward halo as well as the chunk. The
//! run must extend `HALO_FWD` bytes past the chunk's last owned byte, and the leaf can therefore
//! never be the body's last — off-body bytes read as zero, which is not admitted.

use invoice_claim::{
    B64_CHUNK_BYTES,
    boundary::{
        B64_LEAF_WINDOW, back_halo_commit, fwd_halo_commit, HALO_BACK, HALO_FWD, head_commit,
        tail_commit,
    },
    KIND_BASE64,
    RangeClaim,
    refscan::REF_STATE_FIELDS,
};
use crate::absorb::{file_absorb_carried, file_absorb_rolled, roll_of};
use invoice_commit::{Carry, DECODED_TAG, decoded_commit_fields, PACK_BYTES, STREAM_WINDOW};
use invoice_destination::DEST_NONE;
use poseidon::poseidon2::Poseidon2;
use zkemail::partial_hash::partial_sha256_var_interstitial;

/// Bytes a chunk decodes to at most: three for every four characters.
pub global DECODED_MAX: u32 = B64_CHUNK_BYTES / 4 * 3;

/// Bytes a chunk's head may skip: three characters of a quartet the previous chunk opened, and a
/// line break among them.
pub global HEAD_SKIP_MAX: u32 = 5;

/// Everything the prover supplies about one base64 chunk.
///
/// The same shape as `LeafWitness` over a wider window, plus the decode's three inputs. There is no
/// `kind`: this circuit hard-codes `KIND_BASE64`, which is also the key the escrow verifies the
/// claim against.
pub struct B64LeafWitness {
    pub window: [u8; B64_LEAF_WINDOW],
    /// Index of this chunk. The reduction cares only that the indices run contiguously from zero.
    pub first_index: u32,
    /// Body offset of the chunk's first byte.
    pub start_offset: u32,
    /// Bytes of `window` that are this chunk's. Whole SHA blocks, so a run shorter than
    /// `B64_CHUNK_BYTES` still hashes every byte it owns.
    pub byte_len: u32,
    pub sha_state_in: [u32; 8],
    pub cand_chain_in: Field,
    pub ref_state_in: [Field; REF_STATE_FIELDS],
    pub inflate_bit_in: u32,
    /// Bytes at the chunk's head before its first quartet-aligned character.
    pub head_skip: u32,
    /// The window of this chunk's decoded bytes the claim commits to. A zero length publishes none.
    pub decoded_offset: u32,
    pub decoded_len: u32,
}

global BREAK: u8 = 64;
global REFUSED: u8 = 65;

/// Each byte's sextet, `BREAK` for CR and LF, `REFUSED` for the rest.
global SEXTET: [u8; 256] = build_sextet();

/// The top two bits of each byte's sextet, and the top four. Zero where there is no sextet.
global HI4: [u8; 256] = build_hi(16);
global HI2: [u8; 256] = build_hi(4);

fn build_sextet() -> [u8; 256] {
    let mut t: [u8; 256] = [REFUSED; 256];
    for i in 0..26 {
        t[65 + i] = i as u8;
        t[97 + i] = 26 + i as u8;
    }
    for i in 0..10 {
        t[48 + i] = 52 + i as u8;
    }
    t[43] = 62;
    t[47] = 63;
    t[13] = BREAK;
    t[10] = BREAK;
    t
}

fn build_hi(unit: u32) -> [u8; 256] {
    let sextet = build_sextet();
    let mut t: [u8; 256] = [0; 256];
    for c in 0..256 {
        if sextet[c] < BREAK {
            t[c] = (sextet[c] as u32 / unit) as u8;
        }
    }
    t
}

/// One of the sixty-six byte values this leaf admits. See the module header for why each is here and
/// why `=` is not. `tests::base64` pins this against the alphabet spelled out, at all 256 values.
pub fn admitted(c: u8) -> bool {
    SEXTET[c as u32] != REFUSED
}

/// What a chunk decodes to.
pub struct Decoded<let N: u32> {
    /// The decoded bytes in order, then zeros. Slot `N` is where a character that completes no byte
    /// writes once the live bytes have all been emitted.
    pub bytes: [Field; N + 1],
    /// Bytes of complete quartets. A trailing partial quartet's bytes sit past this, unclaimed.
    pub count: u32,
}

/// Decode `chars[head_skip .. byte_len)`, line breaks skipped, with the phase one-hot.
///
/// Every character does the same work whether it decodes or not: one table read for its sextet, a
/// candidate byte for each of the three phases that emit, one write at the cursor. A line break, a
/// skipped or a dead byte writes zero there and does not move the cursor, and the next real byte
/// overwrites it — so the array holds the decoded bytes in order and zeros past them with nothing
/// sealed. Liveness is by SHA block, which is the granularity `byte_len` has.
///
/// `bytes` holds only values below 256: a candidate is two bounded parts, `prev` is only ever a
/// sextet, and a break writes zero. That bound is what `invoice_commit::decoded_commit_fields`
/// takes on trust.
pub fn decode<let N: u32>(chars: [u8; N], byte_len: u32, head_skip: u32) -> Decoded<N / 4 * 3> {
    assert(head_skip <= HEAD_SKIP_MAX, "head skip is longer than a partial quartet");
    let mut live_block: [bool; (N + 63) / 64] = [false; (N + 63) / 64];
    for b in 0..(N + 63) / 64 {
        live_block[b] = b * 64 < byte_len;
    }

    let mut out: [Field; N / 4 * 3 + 1] = [0; N / 4 * 3 + 1];
    let mut o: u32 = 0;
    let mut e0 = true;
    let mut e1 = false;
    let mut e2 = false;
    let mut e3 = false;
    let mut prev: Field = 0;
    let mut prev_lo4: Field = 0;
    let mut prev_lo2: Field = 0;

    for i in 0..N {
        let c = chars[i] as u32;
        let v = SEXTET[c];
        assert(v != REFUSED, "a base64 chunk holds a byte outside the alphabet");
        let mut live = live_block[i / 64];
        if i <= HEAD_SKIP_MAX {
            live = live & (i >= head_skip);
        }
        let is_char = live & (v != BREAK);

        let vf = v as Field;
        let hi4 = HI4[c] as Field;
        let hi2 = HI2[c] as Field;
        let byte = if e1 {
            prev * 4 + hi4
        } else if e2 {
            prev_lo4 * 16 + hi2
        } else {
            prev_lo2 * 64 + vf
        };
        let emit = is_char & !e0;
        out[o] = if emit { byte } else { 0 };
        o += emit as u32;

        prev = if is_char { vf } else { prev };
        prev_lo4 = if is_char { vf - hi4 * 16 } else { prev_lo4 };
        prev_lo2 = if is_char { vf - hi2 * 4 } else { prev_lo2 };
        let (n0, n1, n2, n3) = (e3, e0, e1, e2);
        e0 = if is_char { n0 } else { e0 };
        e1 = if is_char { n1 } else { e1 };
        e2 = if is_char { n2 } else { e2 };
        e3 = if is_char { n3 } else { e3 };
    }
    // A quartet cut short emitted one byte at phase two and two at phase three.
    let partial = (e2 as u32) + 2 * (e3 as u32);
    Decoded { bytes: out, count: o - partial }
}

/// `decoded[offset .. offset + len)`, `STREAM_WINDOW` wide, zero past `len`.
pub(crate) fn stream_window<let N: u32>(
    decoded: Decoded<N>,
    offset: u32,
    len: u32,
) -> [Field; STREAM_WINDOW] {
    assert(len <= STREAM_WINDOW, "decoded window is wider than STREAM_WINDOW");
    assert(offset + len <= decoded.count, "decoded window runs past the chunk's decoded bytes");
    let mut sub: [Field; STREAM_WINDOW] = [0; STREAM_WINDOW];
    for j in 0..STREAM_WINDOW {
        let live = j < len;
        let at = if live { offset + j } else { 0 };
        sub[j] = if live { decoded.bytes[at] } else { 0 };
    }
    sub
}

/// Packs of `STREAM_WINDOW`, which is what `invoice_commit::window_commit_fields` hashes.
global WINDOW_PACKS: u32 = (STREAM_WINDOW + PACK_BYTES - 1) / PACK_BYTES;

/// `decoded_commit_fields` over `stream_window(decoded, offset, len)`, with each whole pack read out
/// of the absorb's roll instead of the window being extracted byte by byte.
///
/// A pack of the window is a pack of the decoded bytes, which is what `roll` already holds, so only
/// the pack `len` falls inside is read byte by byte and the packs past it are zero. The window's
/// last pack is never a whole one — `STREAM_WINDOW` is not a multiple of `PACK_BYTES` — so it is
/// always the one read byte by byte. `tests::base64` pins the two constructions to each other.
pub(crate) fn window_from_roll<let N: u32>(
    decoded: Decoded<N>,
    roll: [Field; N + 1 + PACK_BYTES],
    offset: u32,
    len: u32,
) -> Field {
    assert(len <= STREAM_WINDOW, "decoded window is wider than STREAM_WINDOW");
    assert(offset + len <= decoded.count, "decoded window runs past the chunk's decoded bytes");
    let whole = len / PACK_BYTES;
    let tail_len = len % PACK_BYTES;

    // The pack `len` falls inside, packed high the way a short window's last pack is.
    let tail_at = offset + whole * PACK_BYTES;
    let mut tail: Field = 0;
    for j in 0..PACK_BYTES {
        let at = tail_at + j;
        let idx = if at < N + 1 { at } else { 0 };
        let b = if (j < tail_len) & (at < N + 1) { decoded.bytes[idx] } else { 0 };
        tail = tail * 256 + b;
    }

    let mut packed: [Field; WINDOW_PACKS + 2] = [0; WINDOW_PACKS + 2];
    packed[0] = DECODED_TAG;
    packed[1] = len as Field;
    for i in 0..WINDOW_PACKS {
        let full = i < whole;
        let at = if full { offset + i * PACK_BYTES } else { 0 };
        packed[2 + i] = if full {
            roll[at]
        } else if i == whole {
            tail
        } else {
            0
        };
    }
    Poseidon2::hash(packed, WINDOW_PACKS + 2)
}

/// A base64 chunk, hashed, proven and decoded, claiming no figure and no destination.
pub fn prove_base64(witness: B64LeafWitness) -> RangeClaim {
    let (claim, _) = base64_claim(witness);
    claim
}

/// The decode every base64 leaf makes, and the alphabet checks around it.
///
/// Split from `assemble` so the bound leaf can commit to its window out of the absorb's own roll
/// rather than extracting it a byte at a time. Both leaves publish the same commitment.
fn base64_decode(witness: B64LeafWitness) -> Decoded<DECODED_MAX> {
    assert(witness.byte_len != 0, "a base64 chunk covers no byte");
    assert(witness.byte_len <= B64_CHUNK_BYTES, "chunk longer than B64_CHUNK_BYTES");
    // Whole blocks, so the alphabet's span and the hash's agree. `partial_sha256_var_interstitial`
    // drops a trailing partial block, which would leave owned bytes unhashed but still claimed.
    assert(witness.byte_len % 64 == 0, "a base64 chunk is not a whole block run");

    // The decode is the chunk's alphabet test; the forward halo needs its own.
    let decoded = decode(
        chunk_of(witness.window),
        witness.byte_len,
        witness.head_skip,
    );
    assert_halo_alphabet(witness.window);

    assert(
        (witness.decoded_len != 0) | (witness.decoded_offset == 0),
        "a window of no bytes has no offset",
    );
    decoded
}

/// The claim, and the decode it rests on, so a bound leaf absorbs the bytes this decoded rather
/// than decoding the chunk a second time.
fn base64_claim(witness: B64LeafWitness) -> (RangeClaim, Decoded<DECODED_MAX>) {
    let decoded = base64_decode(witness);
    let window = stream_window(decoded, witness.decoded_offset, witness.decoded_len);
    (assemble(witness, decoded_commit_fields(window, witness.decoded_len)), decoded)
}

/// Everything a base64 leaf publishes, over a window it has already committed to.
fn assemble(witness: B64LeafWitness, decoded_commit: Field) -> RangeClaim {
    // Nothing is sealed. A base64 chunk cannot be the body's last — the alphabet refuses the zeros
    // a read off the end returns — so every byte of the window is a signed byte, and the forward
    // halo is the next chunk's prefix that `fold` checks against its `head_commit`.
    let sha_state_out = partial_sha256_var_interstitial(
        witness.sha_state_in,
        chunk_of(witness.window),
        witness.byte_len,
    );

    // Every chained value this leaf does not move is published as the value that entered it, and
    // every reduced one as the empty reduction. All of them are written here rather than taken from
    // the witness, so a base64 leaf cannot contribute a figure, a destination or a scanner
    // advance it has not earned — and `boundary.nr` is where each zero is argued.
    RangeClaim {
        first_index: witness.first_index,
        chunk_count: 1,
        start_offset: witness.start_offset,
        byte_len: witness.byte_len,
        sha_state_in: witness.sha_state_in,
        sha_state_out,
        kind: KIND_BASE64,
        body_digest: [0, 0],
        head_commit: head_commit(witness.window),
        fwd_halo_commit: fwd_halo_commit(witness.window, witness.byte_len),
        tail_commit: tail_commit(witness.window, witness.byte_len),
        back_halo_commit: back_halo_commit(witness.window),
        cand_chain_in: witness.cand_chain_in,
        cand_chain_out: witness.cand_chain_in,
        cand_count: 0,
        max_minor: 0,
        ref_state_in: witness.ref_state_in,
        ref_state_out: witness.ref_state_in,
        dest: DEST_NONE,
        inflate_bit_in: witness.inflate_bit_in,
        inflate_bit_out: witness.inflate_bit_in,
        sender_commit: 0,
        decoded_commit: if witness.decoded_len != 0 { decoded_commit } else { 0 },
        decoded_offset: witness.decoded_offset,
        decoded_len: witness.decoded_len,
        currency_mask: 0,
    }
}

/// Bytes the characters in a back halo decode to.
pub global BACK_DECODED_MAX: u32 = HALO_BACK / 4 * 3;

/// The payload bytes before this chunk that no earlier leaf absorbed, decoded from its back halo.
///
/// A chunk starts on a block boundary, not on the payload's, so the characters between the two are
/// in the leaf before it — a sweep leaf, which decodes nothing, or a base64 leaf, which stops at its
/// last whole quartet. Both leave those characters in this leaf's back halo, which `fold` holds to
/// the previous chunk's tail, so they are signed bytes wherever they came from.
///
/// The run ends where the quartet the chunk's own `head_skip` completes ends, so the quartet a
/// block boundary splits is absorbed here rather than by neither side.
///
/// `span` is how far back to read, and the planner picks it. Reading too little or too much is a
/// chain that covers the wrong number of bytes, which the escrow refuses against the objects root's
/// `file_len`; so the span is liveness, as the chunk boundaries themselves are.
fn back_bytes(window: [u8; B64_LEAF_WINDOW], span: u32, head_skip: u32) -> ([Field; BACK_DECODED_MAX], u32) {
    assert(span <= HALO_BACK, "a back halo is shorter than the span claimed");
    assert(head_skip <= HEAD_SKIP_MAX, "head skip is longer than a partial quartet");
    let mut out: [Field; BACK_DECODED_MAX] = [0; BACK_DECODED_MAX];
    let mut o: u32 = 0;
    let mut e0 = true;
    let mut e1 = false;
    let mut e2 = false;
    let mut e3 = false;
    let mut prev: Field = 0;
    let mut prev_lo4: Field = 0;
    let mut prev_lo2: Field = 0;
    let mut chars: u32 = 0;
    for i in 0..HALO_BACK + HEAD_SKIP_MAX {
        let live = (i >= HALO_BACK - span) & (i < HALO_BACK + head_skip);
        let c = window[i] as u32;
        let v = SEXTET[c];
        let take = live & (v != BREAK);
        assert(!take | (v != REFUSED), "a back halo holds a byte outside the alphabet");
        // Three bytes a quartet, each from the tail of one sextet and the head of the next. The
        // split comes off the same tables `decode` reads, so neither walk divides.
        let vf = v as Field;
        let hi4 = HI4[c] as Field;
        let hi2 = HI2[c] as Field;
        let byte = if e1 {
            prev * 4 + hi4
        } else if e2 {
            prev_lo4 * 16 + hi2
        } else {
            prev_lo2 * 64 + vf
        };
        let emit = take & !e0;
        out[o] = if emit { byte } else { out[o] };
        o += emit as u32;
        prev = if take { vf } else { prev };
        prev_lo4 = if take { vf - hi4 * 16 } else { prev_lo4 };
        prev_lo2 = if take { vf - hi2 * 4 } else { prev_lo2 };
        let (n0, n1, n2, n3) = (e3, e0, e1, e2);
        e0 = if take { n0 } else { e0 };
        e1 = if take { n1 } else { e1 };
        e2 = if take { n2 } else { e2 };
        e3 = if take { n3 } else { e3 };
        chars += take as u32;
    }
    assert(chars % 4 == 0, "a stranded run is not whole quartets");
    (out, o)
}

/// What a bound base64 leaf publishes beside its range claim: the decoded attachment, absorbed.
///
/// The state and the carry are `invoice_commit`'s, so the chain is a function of the attachment's
/// bytes and not of where the body was cut into chunks. The escrow flushes the last partial pack and
/// holds the result to the objects root's `file_commit`, which is what makes the glyph table the
/// page leaves read through the table of the file the supplier signed.
pub struct DecodedChain {
    pub state_in: Field,
    pub carry_in: Carry,
    pub count_in: u32,
    pub state_out: Field,
    pub carry_out: Carry,
    /// Bytes of the attachment absorbed so far. The escrow holds the last one to the file's length,
    /// so a chain that stops short of the attachment's end is a refusal rather than a silent pass.
    pub count_out: u32,
}

/// `prove_base64`, and the decoded bytes absorbed into the attachment's chain.
///
/// Only complete quartets are absorbed, which is exactly what `decode` counts: the quartet a chunk
/// boundary splits belongs to the chunk that holds its last character, so no byte is absorbed twice
/// and none is skipped.
pub fn prove_base64_bound(
    witness: B64LeafWitness,
    back_span: u32,
    state_in: Field,
    carry_in: Carry,
    count_in: u32,
) -> (RangeClaim, DecodedChain) {
    let decoded = base64_decode(witness);
    // One roll over the decoded bytes, read by both the window commitment and the absorb.
    let roll = roll_of(decoded.bytes);
    let claim = assemble(
        witness,
        window_from_roll(decoded, roll, witness.decoded_offset, witness.decoded_len),
    );
    // The bytes before this chunk that no earlier leaf absorbed, then its own whole quartets.
    let (back, back_len) = back_bytes(witness.window, back_span, witness.head_skip);
    let (state_back, carry_back) = file_absorb_carried(state_in, carry_in, back, back_len);
    let (state_out, carry_out) =
        file_absorb_rolled(state_back, carry_back, decoded.bytes, decoded.count, roll);
    let chain = DecodedChain {
        state_in,
        carry_in,
        count_in,
        state_out,
        carry_out,
        count_out: count_in + back_len + decoded.count,
    };
    (claim, chain)
}

/// The forward halo is admitted too: that is where the readers this leaf skips would look — a
/// figure's separator sits up to 11 bytes past its first digit and a payout label's value up to
/// `DEST_REACH`, both inside `HALO_FWD`. The back halo is deliberately not covered: the four bytes
/// `scan_at` reads behind an owned offset can only ever refuse a match.
///
/// A chunk shorter than `B64_CHUNK_BYTES` leaves a tail of window past its span which no reader
/// touches — not the hash, not the decode, and not any of the four commitments. `decode` asserts it
/// anyway, unconditionally, because the tail is the prover's to choose: `window.ts` pads it with `A`
/// and the assertion is free.
fn assert_halo_alphabet(window: [u8; B64_LEAF_WINDOW]) {
    for i in HALO_BACK + B64_CHUNK_BYTES..B64_LEAF_WINDOW {
        assert(admitted(window[i]), "a base64 chunk holds a byte outside the alphabet");
    }
}

fn chunk_of(window: [u8; B64_LEAF_WINDOW]) -> [u8; B64_CHUNK_BYTES] {
    let mut chunk: [u8; B64_CHUNK_BYTES] = [0; B64_CHUNK_BYTES];
    for i in 0..B64_CHUNK_BYTES {
        chunk[i] = window[HALO_BACK + i];
    }
    chunk
}

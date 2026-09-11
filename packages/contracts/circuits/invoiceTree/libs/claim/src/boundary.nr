//! The boundary rule, and why a currency figure cannot hide in a chunk edge.
//!
//! # The rule: overlap, with ownership by start offset
//!
//! A chunk covers `[s, e)`. Its leaf OWNS the start offsets in `[s, e)` — it tests every one of
//! them for the start of a currency figure — but it READS `[s - HALO_BACK, e + HALO_FWD)`. The
//! extra bytes on each side are the halo: the previous chunk's suffix and the next chunk's prefix,
//! supplied as witness and bound by `fold` to be exactly those bytes and nothing else.
//!
//! Ownership by START offset, not by span, is what makes dedup free. A figure belongs to whichever
//! chunk holds its first byte. There is exactly one such chunk, so a figure straddling `e` is
//! reported once, by the chunk on its left, which reads far enough past `e` to see all of it.
//!
//! # Why overlap and not the alternatives
//!
//! CARRY — a leaf exposing its trailing partial-match state — has to carry the classifier's whole
//! scan position: the 15-byte look-ahead, three in-flight number parses, and the 140-byte window
//! the label and emphasis features read. That is the halo, re-encoded, plus a derivation the
//! escrow cannot check without the bytes anyway. Strictly more surface for the same guarantee.
//! (The reference scanner is the one exception, and it does carry state — see `refscan.nr` — for
//! the one reason overlap cannot help it: its `\s*` runs are unbounded, so no fixed halo covers
//! them.)
//!
//! ALIGN — forcing boundaries where no figure can span — needs a byte pattern that provably
//! separates figures. The body is attacker-chosen, so no such pattern exists. Rejected.
//!
//! # What bounds the reach, derived from `zkEmail/src/classify.nr`
//!
//! FORWARD, from an owned offset `o`. Two scans read ahead, and the wider one sets the halo.
//!
//! `scan_at` evaluates `amount_at` at `o` and at the byte a leading mark's number would start on,
//! at most `o + 4` — a code, then a space. Each reads a `Look` window of `LOOK = 16` bytes from its
//! anchor, so the wider reaches `o + 19`. `amount_in`'s longest match is a grouped form at head
//! length 3 with `MAX_GROUPS = 2` groups: `999,999,999.99`, 14 bytes, ending at `after = o + 14`.
//! The trailing-mark test at `after` reads the optional space, three code bytes and the
//! word-boundary byte after them, reaching `after + 4 = o + 18`.
//!
//! `invoice_destination::scan` reaches `DEST_REACH = 72` bytes from a label's first byte: the label
//! itself, an optional `number`, the gap, and the widest run an IBAN may be written into. That is
//! the binding one, and it is what `HALO_FWD` is sized against.
//!
//! BACKWARD, from an owned offset `o`. `scan_at` reads `o - 1` to `o - 4` to refuse a number that
//! a digit touches or a mark already leads. The `label` and `emph` features read the window
//! `[o - LABEL_SPAN, o)`, and `LABEL_SPAN = min(LABEL_GAP + LABEL_MAX_LEN, LABEL_WINDOW)
//! = min(120 + 20, 220) = 140`. So the backward reach is 140 bytes before the first owned offset.
//!
//! `HALO_FWD` and `HALO_BACK` round those to 128 and 192 — whole SHA blocks, with headroom, so a
//! later widening of `MAX_GROUPS`, `LABEL_GAP` or `DEST_REACH` does not silently break the
//! argument.
//!
//! # The LZ77 window is a halo in a different byte space
//!
//! An inflate walk's back-reference reaches 32,768 bytes, which is a bounded reach and therefore a
//! halo by this file's own rule. It is not THIS halo. A back-reference indexes the walk's OUTPUT —
//! `inflate::verify`'s `p` — and the window a leaf holds is signed body bytes, which are the walk's
//! INPUT. Widening `HALO_BACK` to 32,768 hands a leaf 32 KiB more of the base64 an attachment is
//! written in, and hands the walk nothing.
//!
//! So a leaf that inflates is a leaf chunked over the plaintext, with its own halo over the
//! plaintext, and this one is unchanged. Measured, at `bb gates` on bb 5.2.0, so the second split is
//! costed rather than guessed:
//!
//!     HALO_BACK    interior leaf
//!          192      1,622,178    the halo this file sizes
//!        8,192      1,759,299    +137,121 over 8,000 bytes, so 17.14 gates per added halo byte
//!       32,768      ~2,180,000   at that slope, over the 1.8M wasm32 wall on the halo alone
//!
//! Two commitments cover the halo — `back_halo_commit` over it and `tail_commit` over the bytes the
//! right neighbour will hold — so a single halo commitment is about 8 gates a byte and a leaf pays
//! for two. That is what puts the last row over: 32 KiB of halo nothing in this leaf reads.
//!
//! Widening the CHUNK to 32 KiB instead is refused by a cheaper number.
//! `partial_sha256_var_interstitial` measures 64.15 gates a byte, so hashing a 32 KiB chunk is
//! 2,103,000 before a single byte is scanned. No leaf that hashes 32 KiB proves in a browser,
//! whatever else it does or does not do.
//!
//! # What a byte of SHA-256 costs, and why that number will not move again
//!
//! `sha256_compression` is a bb blackbox and it is the whole bill: on its own, chained against a
//! fixed block so nothing folds away, it is 61.66 gates a byte — 3,946 per 64-byte block. All a
//! hash helper adds is the cost of getting bytes into the block, and that is where the shapes
//! differ. Slopes, `bb gates` on bb 5.2.0-nightly.20260807, read between bounds of 1,024 and 4,096
//! bytes so the fixed cost cancels:
//!
//!     61.66   sha256_compression alone, the floor
//!     64.15   partial_sha256_var_interstitial
//!     66.20   partial_sha256_var_end
//!     67.66   sha256 v0.2.1 sha256_var over a whole message
//!     70.28   fixed blocks packed with a Field-to-u32 cast per word
//!     72.56   a variable-length interstitial that rebuilds each block behind a witness pointer
//!     90.27   the matching variable-length finalisation
//!
//! The last two are what a block-building loop costs: it indexes the block by a running witness
//! pointer, so all 64 reads a block are dynamic, and it re-derives from a Brillig hint what a
//! compile-time offset already knows. Reading every block at a fixed offset and letting the length
//! pick which states survive leaves 2.5 gates a byte over the blackbox, and 1.58 of that is the u8
//! range checks the message pays for being an input whether or not it is hashed.
//!
//! So the hash is within 4% of its floor and the 61.66 underneath is barretenberg's, not ours. The
//! only lever left on the tree's hash bill is the number of blocks, which is the body. There is
//! nothing further here.
//!
//! What the same numbers say a plaintext leaf costs: a 32,768-byte history that is READ and
//! committed but never swept and never hashed is ~562,000, and the inflate lane measures 74 gates
//! per plaintext byte all-in, so a leaf owning 8,192 plaintext bytes lands near 1.17M. The window
//! is affordable; paying for it here is not.
//!
//! # The completeness argument
//!
//! Claim: THERE IS NO WITNESS IN WHICH A CURRENCY FIGURE PRESENT IN THE SIGNED BODY APPEARS IN NO
//! LEAF'S CANDIDATE SET, OR A LABELLED PAYOUT ACCOUNT IN NO LEAF'S DESTINATION STATE.
//!
//! 1. The bytes are the signed bytes. Each leaf compresses its own chunk from `sha_state_in` to
//!    `sha_state_out`; `fold` forces `left.sha_state_out == right.sha_state_in`; the root forces
//!    the leftmost `sha_state_in` to be `SHA256_IV` and the finalised digest to equal the
//!    signature's `bh=`. So the concatenation of all chunks is a SHA-256 preimage of `bh=`, and
//!    producing a second one is a collision.
//!
//! 2. The ranges partition `[0, body_len)`. `fold` forces `right.start_offset ==
//!    left.start_offset + left.byte_len`; the root forces `start_offset == 0` and
//!    `start_offset + byte_len == body_len`. Adjacency rules out a gap and an overlap; the fixed
//!    left-to-right join rules out a reorder; `chunk_count` summing rules out a dropped leaf.
//!    With (1), chunk `i`'s bytes ARE `body[s_i .. e_i)`.
//!
//! 3. The halos are the neighbours' real bytes. `fold` forces
//!    `left.fwd_halo_commit == right.head_commit`, and `right.head_commit` commits to
//!    `body[s_R .. s_R + HALO_FWD)` — computed by the right leaf from bytes (1) and (2) already
//!    pinned. Symmetrically for `left.tail_commit == right.back_halo_commit`. The two open ends are
//!    pinned by the root to the all-zero halos, which is what `at` and `back_at` return off either
//!    end of the monolithic body.
//!
//! 4. So leaf `i`'s readable window is bit-for-bit `body[s_i - HALO_BACK, e_i + HALO_FWD)`, with
//!    off-body reads zero — exactly what the monolithic `Body` yields at those indices.
//!
//! 5. Every read either scan makes for an owned `o` lands in that window: `o - 4 >= s_i -
//!    HALO_BACK` and `o + 71 <= e_i - 1 + 71 < e_i + HALO_FWD`. The feature window `[o - 140, o)`
//!    and the destination scan's one byte behind the label land in it too. So the leaf's verdict at
//!    `o` EQUALS the monolithic circuit's verdict at `o`.
//!
//! 6. Every offset in `[0, body_len)` is owned by exactly one chunk (2) and tested there (5). So
//!    the union of the leaves' candidate sets is offset-for-offset the monolithic candidate set.
//!
//! The set is therefore identical whatever boundaries the prover picks, which is the point:
//! moving a boundary is free, and free moves must change nothing. The earlier break on this
//! circuit — advancing the partial-SHA split point to delete six of nine figures from the scan
//! window — is closed because a leaf's window is not truncated at its chunk edge, and because a
//! figure is owned by the chunk holding its first byte rather than by whichever chunk happens to
//! contain it whole.
//!
//! # A base64 leaf proves its range holds no figure, instead of searching it
//!
//! Step 5 above makes a leaf's verdict at an owned offset equal the monolithic circuit's by running
//! the same scan over the same bytes. A `KIND_BASE64` leaf runs no scan and reaches the same verdict
//! from the bytes themselves. Over its own range AND the forward halo it publishes, it proves every
//! byte is one of
//!
//!     A-Z   a-z   0-9   +   /   CR   LF
//!
//! and then publishes an empty candidate set, `DEST_NONE`, and every carried value unmoved. Because
//! the alphabet is proven rather than witnessed, a prover cannot present a text region as one of
//! these: text carries the bytes the argument turns on. Which region is base64 is therefore as free
//! a choice as where a boundary goes, and for the same reason.
//!
//! Why each of the three published zeros is the answer the sweep would have reached, at every offset
//! the range owns.
//!
//! FIGURES. `classify.nr`'s figure is `\d{1,3}(?:,\d{3}){1,2}\.\d{2}`,
//! `\d{1,3}(?:\.\d{3}){1,2},\d{2}` or `\d{1,9}[.,]\d{2}`, and `sweep::amount_in` is those three
//! shapes. Every one requires a `.` or a `,`, and it sits at most `3 + 4 * MAX_GROUPS = 11` bytes
//! past the figure's first digit — the widest is the two-group comma form. Neither byte is admitted,
//! and 11 is far under `HALO_FWD`, so no `amount_in` anchored at an owned offset can match.
//! `scan_at`'s other shapes lead with a symbol or a code, and each still needs a number parsed
//! within 4 bytes of the offset. So `scan_at` reports nothing at every owned offset. The bytes
//! BEHIND an owned offset need no argument: `scan_at` reads four of them, and all only ever refuse a
//! match.
//!
//! DESTINATIONS. A label can genuinely start inside the alphabet — `iban`, `acc` and `sor` are
//! alphabetic, and `a/c`'s slash is an alphabet character — so this half is not an alphabet argument
//! about the label. It is one about the value: all three of `read_at`'s slots are gated on
//! `value_start`'s `introduced`, which is a run of `[ \t:=]`. None of space, tab, colon and equals
//! is admitted, and every byte `value_start` reads lies within `DEST_REACH` of the label, which is
//! under `HALO_FWD`. So the reading is `DEST_NONE` however many labels the range opens.
//!
//! `=` is the one base64 character NOT admitted, and that gap class is why. Admit it and
//! `iban=GB29NWBK60161331926819` is a payout destination read out of a range nothing swept. What `=`
//! encodes is the one or two padding bytes at the very end of a payload, so a range that stops short
//! of them costs a boundary move.
//!
//! REFERENCES. Not argued, and not skipped. `sweep::scan_reference` returns its input untouched in
//! both leaf kinds, so today they agree by both doing nothing, and a base64 leaf asserts the
//! pass-through rather than omitting the field. They will NOT agree when the real scanner lands:
//! `\b(invoice|inv|receipt|bill|statement)\s*(no\.|no|number|#|:)\s*(token)` matches inside this
//! alphabet — every byte of `+invoiceno1234` is admitted — so a base64 leaf will then either run the
//! real scanner at the same per-byte cost a sweep leaf pays, or the design will have to accept that
//! a reference printed inside a base64 payload goes unfound. `refscan.nr` is where that is owed.
//!
//! Nothing else about the argument moves. The SHA chain, the two halo seams, the range partition and
//! ownership by start offset are the same rules over the same fields, and `fold` cannot tell the
//! kinds apart.
//!
//! # What is NOT closed here
//!
//! The leaf's obligation. Each of `sha_state_out`, `head_commit`, `tail_commit`,
//! `fwd_halo_commit`, `back_halo_commit` and `cand_chain_out` must be the honest function of the
//! leaf's window. `fold` checks that they AGREE across the seam; only the leaf circuit makes them
//! TRUE. A leaf that computes `head_commit` over the wrong bytes breaks the whole chain, and
//! nothing above it can see that.

use poseidon::poseidon2::Poseidon2;

/// Bytes before its own start a leaf reads. At least `LABEL_SPAN = 140`, the reach of the label
/// and emphasis features; rounded to three SHA blocks.
///
/// Sized from the readers this leaf actually has. An inflate walk's 32,768-byte back-reference is
/// not one of them, and would not be served by this halo if it were — see the module header.
pub global HALO_BACK: u32 = 192;

/// Bytes past its own end a leaf reads. At least 71, the reach of the destination scan past the
/// last owned offset; rounded to two SHA blocks.
pub global HALO_FWD: u32 = 128;

/// Bytes a leaf holds in total: its chunk plus both halos.
pub global LEAF_WINDOW: u32 = HALO_BACK + super::CHUNK_BYTES + HALO_FWD;

/// The same for a base64 leaf, whose chunk is wider because it sweeps nothing.
///
/// Both halos are the sweep leaf's, unchanged: `fold` compares a leaf's halo commitment against its
/// neighbour's commitment over the same bytes, so the two kinds could not fold at all if either
/// halo were a different width.
pub global B64_LEAF_WINDOW: u32 = HALO_BACK + super::B64_CHUNK_BYTES + HALO_FWD;

/// Bytes per field in a halo commitment. 31 keeps the packing injective under BN254.
global PACK_BYTES: u32 = 31;

/// Domain tag for halo commitments, so a halo hash can never collide with a candidate-chain hash.
global HALO_TAG: Field = 0x686f6c61; // "hola"

/// Commit to a halo window.
///
/// Bytes are packed big-endian, `PACK_BYTES` to a field, and the length is fixed by `N` rather than
/// by any witness — two windows of different lengths are different types, so a short window cannot
/// be presented as a long one.
pub fn halo_commit<let N: u32>(bytes: [u8; N]) -> Field {
    let fields = (N + PACK_BYTES - 1) / PACK_BYTES;
    let mut packed: [Field; (N + PACK_BYTES - 1) / PACK_BYTES] =
        [0; (N + PACK_BYTES - 1) / PACK_BYTES];
    for i in 0..fields {
        let mut acc: Field = 0;
        for j in 0..PACK_BYTES {
            let k = i * PACK_BYTES + j;
            let b = if k < N { bytes[k] } else { 0 };
            acc = acc * 256 + b as Field;
        }
        packed[i] = acc;
    }
    Poseidon2::hash([HALO_TAG, poseidon_over(packed)], 2)
}

fn poseidon_over<let N: u32>(fields: [Field; N]) -> Field {
    Poseidon2::hash(fields, N)
}

// ---------------------------------------------------------------------------------------------
// the four commitments a leaf publishes about its edges
// ---------------------------------------------------------------------------------------------
//
// Generic over the window width so both leaf kinds share one definition of each. `fold` compares
// these across a seam and cannot tell which kind produced one, so a second copy of any of them
// would be a way for the kinds to disagree about the same bytes.

/// `H(range[0 .. HALO_FWD))` — what a left neighbour must have read as its forward halo.
///
/// Reaches into this range's own forward halo when the range is shorter than `HALO_FWD`. That is
/// correct: the bytes there are still the body's.
pub fn head_commit<let N: u32>(window: [u8; N]) -> Field {
    let mut head: [u8; HALO_FWD] = [0; HALO_FWD];
    for i in 0..HALO_FWD {
        head[i] = window[HALO_BACK + i];
    }
    halo_commit(head)
}

/// `H` of the `HALO_BACK` bytes this range read before its own start.
pub fn back_halo_commit<let N: u32>(window: [u8; N]) -> Field {
    let mut halo: [u8; HALO_BACK] = [0; HALO_BACK];
    for i in 0..HALO_BACK {
        halo[i] = window[i];
    }
    halo_commit(halo)
}

/// `H` of the `HALO_FWD` bytes this range read past its own end.
pub fn fwd_halo_commit<let N: u32>(window: [u8; N], byte_len: u32) -> Field {
    let mut halo: [u8; HALO_FWD] = [0; HALO_FWD];
    for i in 0..HALO_FWD {
        halo[i] = window[HALO_BACK + byte_len + i];
    }
    halo_commit(halo)
}

/// `H(body[end - HALO_BACK .. end))` — what a right neighbour must have read as its back halo.
///
/// Reaches into this range's own back halo when the range is shorter than `HALO_BACK`, for the same
/// reason `head_commit` reaches forward. Window index `byte_len + i` is body offset
/// `start + byte_len - HALO_BACK + i`.
pub fn tail_commit<let N: u32>(window: [u8; N], byte_len: u32) -> Field {
    let mut tail: [u8; HALO_BACK] = [0; HALO_BACK];
    for i in 0..HALO_BACK {
        tail[i] = window[byte_len + i];
    }
    halo_commit(tail)
}

/// The commitment a leaf publishes when its forward halo runs off the end of the body. The root
/// pins the rightmost leaf to this, which is what forces the last chunk to have read zeros past
/// `body_len` rather than bytes of the prover's choosing.
pub fn zero_fwd_halo() -> Field {
    halo_commit::<HALO_FWD>([0; HALO_FWD])
}

/// The same for the back halo of the chunk that starts at offset zero.
pub fn zero_back_halo() -> Field {
    halo_commit::<HALO_BACK>([0; HALO_BACK])
}

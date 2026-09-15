//! The seam three lanes build against: what a chunk of the signed body claims, and the rules that
//! fold two such claims into one.
//!
//! The monolithic invoice circuit cannot prove in a browser — 1.8M gates is the wasm32 ceiling and
//! the circuit is 8.98M. This splits the body scan into per-chunk leaves, each its own standalone
//! UltraHonk proof, so a body of any size proves in bounded memory.
//!
//! One struct, `RangeClaim`, is a leaf's public output and the unit `reduce` works in. `fold` joins
//! two adjacent claims and `assert_root_shape` closes the two ends the joins cannot reach; the
//! escrow's private function runs both over every leaf of an invoice at once.
//!
//! The security property the whole design exists to keep is completeness over the whole body: the
//! reported amount is the highest-scoring currency figure over a set proven to contain EVERY
//! currency figure in the signed body, and the payout account is the only one the body names under
//! a label. `boundary.nr` carries that argument for both.

pub mod boundary;
pub mod bound;
pub mod candidate;
pub mod currency;
pub mod inflate;
pub mod refscan;
mod tests;
pub mod recursion;
pub mod reduce;

use candidate::CAND_CHAIN_SEED;
use currency::MASK_END;
use inflate::INFLATE_BIT_START;
use invoice_destination::{
    DEST_STATE_FIELDS, DestState, merge as merge_dest, pack as pack_dest, unpack as unpack_dest,
};
use refscan::{REF_STATE_FIELDS, REF_STATE_START};

/// Body bytes one leaf owns.
///
/// The lever on the tree's total cost, and the only one that pays twice: a leaf avoided is a whole
/// circuit avoided AND the fold above it. So this is set as wide as the wall allows rather than as
/// narrow as the sweeps are comfortable with.
///
///     bb gates, bb 5.2.0-nightly.20260807, bounds at 48/16/16
///
///     CHUNK_BYTES   interior leaf   final leaf   to the 1.8M wall
///         4,096       1,429,826     1,482,884        317,116
///         5,120       1,622,178     1,685,584        114,416
///         5,632             —       1,786,934         13,066
///
/// The final leaf is the binding one — it finishes the hash, and `partial_sha256_var_end` is 2 gates
/// a byte dearer than the interstitial. Sizing against the interior leaf overstates what fits by
/// about 63,000 gates.
///
/// The chunk moves the final leaf 197.95 gates a byte and the interior leaf 187.84.
///
/// 5,632 is where an eleven-leaf body would become an eight-leaf one, and it is measured rather than
/// projected: 13,066 gates under the wall is not margin, so it is refused. 5,120 makes the same body
/// nine leaves and keeps 114,416.
///
/// CLASSIFY-PARITY DOES NOT FIT, AT THIS WIDTH OR ANY OTHER. Porting `mail-core`'s 61-label table
/// into `features.nr` was estimated at 90,858 gates and MEASURED at 361,516, on both leaves alike:
/// the final leaf goes to 2,047,181, which is 246,463 OVER the 1.8M wall rather than under it.
///
/// The chunk cannot pay for it. Label extraction scales with `MAX_CHUNK_CANDIDATES`, not with
/// `CHUNK_BYTES`, so narrowing the chunk buys only its own 197.95 gates a byte — 3,840 bytes would
/// land at about 1,794,000, six thousand under the wall, which is not a margin. Nor does the window
/// narrowing help: `LABEL_SPAN` falls from 140 to 136 because the longest reference label is 16
/// bytes rather than 20, but the scan compares at `LABEL_GAP + 1` positions either way, so the
/// dominant term does not move.
///
/// What costs is the fan-out: one Field equality per label per position per candidate, 121 x 61 x 16
/// against 121 x 16 x 16, and a Field equality is about 4.3 gates rather than the 1 the estimate
/// assumed. Landing parity means restructuring that comparison, not finding the gates elsewhere.
///
/// A multiple of 64 because `partial_sha256_var_interstitial` compresses whole blocks and refuses a
/// length that is not a run of them.
///
/// `sweep::scan_reference` is still a placeholder the design costs at 90 gates a byte — 461,000 over
/// a chunk this wide, which does not fit in what is left. It did not fit at 4,096 either. Landing it
/// means finding those gates elsewhere, not narrowing this back.
///
/// An 85 KiB body is 87,040 bytes: 17 chunks exactly, so 17 leaf proofs and nothing else.
pub global CHUNK_BYTES: u32 = 5120;

/// Body bytes one BASE64 leaf owns.
///
/// Wider than `CHUNK_BYTES` because the only per-byte work is the hash and an alphabet membership
/// test. Measured with `bb gates` on bb 5.2.0, at two widths so slope and fixed cost are separated:
///
///     B64_CHUNK_BYTES   invoice_leaf_b64
///          4,096            472,114
///          8,192            932,370
///         13,184          1,493,307      the shipped width
///
/// 112.37 gates per owned byte and 11,847 fixed, which reproduces all three rows to eleven gates. Of
/// the slope, 72.8 is `partial_sha256_var_interstitial` and 39.6 the alphabet test over the chunk and
/// its forward halo. Against a sweep leaf's 197.95, so one slot holds 3.2 times the bytes.
///
/// The width is what puts the leaf just inside the 1.5M working ceiling — the same discipline that put
/// `CHUNK_BYTES` where it is — and 306,693 under the 1.8M wasm32 wall. The wall alone would allow 15,872,
/// which leaves 4,617 gates of headroom and is not worth 2,688 bytes.
///
/// A multiple of 64, for `partial_sha256_var_interstitial`'s whole blocks. Every chunk but the body's
/// last is, so every start offset is block-aligned too, and the alphabet's span and the hash's cannot
/// drift apart.
pub global B64_CHUNK_BYTES: u32 = 13184;

/// Currency figures one leaf may own. A chunk holding more has no valid witness, so such a body is
/// refused rather than scored over a truncated set: a liveness bound, never a soundness one.
///
/// It can never usefully exceed `MAX_CANDIDATES`, because `fold` refuses a body carrying more than
/// that in total and no admissible body can put more than all of them in one chunk.
///
/// KNOWN SHORT OF WHAT REAL INVOICES REACH, AND NOT BY A LITTLE. Swept over 526 bodies built from
/// the 263-PDF corpus — each document as a base64 attachment, and again with its own extracted text
/// printed above it — the worst chunk of a body the root would admit holds 31 figures, nearly twice
/// this.
///
/// The chunk width is not what put it there. That 31 is the same at 4,096, 5,120, 5,632 and 6,144: a
/// real invoice's dense region already sits inside one chunk at any of those widths, and what a
/// wider chunk absorbs is base64, which yields no figures.
///
/// Covering the corpus means 32 — the same as `MAX_CANDIDATES`, since that is the most an admissible
/// body can put anywhere. At 23,489 a slot, which is `features::local` reading 140 bytes per figure,
/// that is 375,824 gates, and it does not fit at any chunk width this leaf has had. The per-figure
/// cost is the blocker, not the chunk, so it is the classify-parity and feature work that has to
/// answer for it.
pub global MAX_CHUNK_CANDIDATES: u32 = 16;

/// Currency figures the whole body may hold.
///
/// LOWER than `zkEmail`'s 64. Global feature extraction is cubic in this bound — `pair_sum` is a
/// `q` loop inside a `p` loop inside the per-candidate loop — and it runs in the escrow's private
/// function beside every leaf verification and the DKIM check. Measured as an Ultra circuit,
/// scoring alone: 1,134,672 gates at 64, 495,356 at 48, 159,144 at 32, 73,982 at 24.
///
///     64 candidates   1,134,672 gates    root totals 2,017,466 — over the 1.8M browser ceiling
///     48 candidates     495,356 gates    root totals 1,378,150
///     32 candidates     159,144 gates    root totals 1,041,938
///     24 candidates      73,982 gates    root totals   956,776
///
/// So 64 is not provable in a browser however the body is split: splitting bounds the per-byte cost
/// and does nothing about the per-candidate one. A body with more figures than this is unprovable
/// rather than scored over a truncated set — `zkEmail`'s rule, at a lower number.
///
/// ALREADY SHORT. The sweep admits a bare figure, as `mail-core`'s classifier does against a
/// document-level currency: over the 263 corpus documents it reads a median of 6, a p90 of 24 and
/// a maximum of 187, and 19 of them carry more than 32 and have no witness.
pub global MAX_CANDIDATES: u32 = 32;

/// One more than the largest amount the classifier's parse can produce: nine whole digits and two
/// decimals. Every `minor` is checked against it so a `Field -> u64` cast cannot wrap and make a
/// small figure look maximal.
pub global MINOR_MAX: Field = 100_000_000_000;

/// SHA-256 initial state, FIPS 180-4 5.3.3. `assert_root_shape` asserts the first chunk starts here.
pub global SHA256_IV: [u32; 8] =
    [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];

/// Payout labels one chunk may hold. A chunk naming more makes the body unprovable rather than
/// scanned in part, so this is liveness, never soundness.
/// Which circuit proved a leaf, and therefore which key the escrow verifies it against.
///
/// One discriminant rather than a flag per kind: `recursion::verify_leaf` selects a key from it, so
/// a claim that could name two kinds at once, or none, would be a claim with no key or a choice of
/// them. `deserialize` holds it to this range and every leaf circuit hard-codes its own value, so it
/// is never the prover's to pick.
///
/// A join carries its RIGHT operand's kind, which is what makes `KIND_FINAL` mean "this range ends
/// at the body's last byte" on a joined claim as well as on a leaf. Nothing above `fold` reads the
/// other two.
pub global KIND_INTERIOR: u32 = 0;
pub global KIND_FINAL: u32 = 1;
pub global KIND_BASE64: u32 = 2;
pub global LEAF_KINDS: u32 = 3;

/// Payout labels one chunk may hold.
///
/// The one bound with no body-wide cap above it, so it is the one that genuinely scales with
/// `CHUNK_BYTES` and the one to re-measure before widening the chunk again. Over the corpus bodies
/// the root would admit, the worst chunk names 11 at every width from 4,096 to 6,144 — a remittance
/// block and its prose sit inside one chunk at all of them. Counting the bodies the root refuses for
/// their figure count as well, the worst reaches 15 at 5,120 against 10 at 4,096, which is the shape
/// a body dense in labels end to end would have. Sixteen holds; a wider chunk is what would stop it
/// holding. Raising it costs 11,387 gates a slot, which is `invoice_destination`'s per-label parse.
pub global MAX_CHUNK_LABELS: u32 = 16;

/// Where each block of a serialized claim begins. Named rather than spelled out at every use, so a
/// block that grows moves the ones after it and nothing has to be renumbered by hand.
///
/// New blocks go on the end. Every index here is mirrored on the TypeScript side, which reads a
/// leaf's public inputs back off its proof; the two must move together.
pub global DEST_START: u32 = 47;
pub global INFLATE_START: u32 = DEST_START + DEST_STATE_FIELDS;
pub global DECODED_START: u32 = INFLATE_START + 2;
pub global SENDER_START: u32 = DECODED_START + 3;
pub global CURRENCY_START: u32 = SENDER_START + 1;

/// Public inputs of a `RangeClaim`, flattened. Keep in lockstep with `serialize`.
pub global CLAIM_FIELDS: u32 = CURRENCY_START + 1;

/// What one contiguous range of the signed body claims.
///
/// A leaf publishes this over its own chunk. `fold` produces the same struct over the union of two
/// adjacent ranges, so the reduction reads one shape from its first join to its last.
///
/// Every field is checked: `fold` for everything with a neighbour to check it against,
/// `assert_root_shape` for the ends. A field nobody checks is a field the prover picks freely, so
/// there are none.
pub struct RangeClaim {
    /// Index of the leftmost leaf chunk in this range. Redundant with `start_offset` for locating
    /// bytes, but it is what a dropped leaf shows up as.
    pub first_index: u32,
    /// Leaf chunks under this claim. One for a leaf, the sum of both for a join.
    pub chunk_count: u32,
    /// First body byte this range covers.
    pub start_offset: u32,
    /// Bytes covered. `start_offset + byte_len` is the first byte past the range.
    pub byte_len: u32,
    /// SHA-256 midstate before this range's bytes.
    pub sha_state_in: [u32; 8],
    /// SHA-256 midstate after them. Zeroed when `KIND_FINAL`, where the digest replaces it.
    pub sha_state_out: [u32; 8],
    /// Which leaf circuit made this claim, or for a join, which one made its rightmost leaf.
    /// `KIND_FINAL` is also what says the range ends at the body's last byte.
    pub kind: u32,
    /// The finished body digest, 16 bytes big-endian per field. Zeroed unless `KIND_FINAL`.
    pub body_digest: [Field; 2],
    /// `H(body[start_offset .. start_offset + HALO_FWD))`. What a left neighbour must have read as
    /// its forward halo.
    pub head_commit: Field,
    /// `H` of the `HALO_FWD` bytes this range read past its own end.
    pub fwd_halo_commit: Field,
    /// `H(body[end - HALO_BACK .. end))`. What a right neighbour must have read as its back halo.
    pub tail_commit: Field,
    /// `H` of the `HALO_BACK` bytes this range read before its own start.
    pub back_halo_commit: Field,
    /// Candidate chain accumulator entering this range.
    pub cand_chain_in: Field,
    /// Accumulator after absorbing this range's candidates in strictly increasing offset order.
    pub cand_chain_out: Field,
    /// Currency figures this range holds.
    pub cand_count: u32,
    /// Largest candidate value in this range, zero when it holds none. Folds as a max, which is
    /// what gives the root `is_max` without opening the list twice.
    pub max_minor: Field,
    /// Reference-scanner state entering this range.
    pub ref_state_in: [Field; REF_STATE_FIELDS],
    /// Reference-scanner state after this range's bytes.
    pub ref_state_out: [Field; REF_STATE_FIELDS],
    /// Where this range says to pay.
    ///
    /// Folded rather than chained, because the answer is a set of size one: order does not matter
    /// to it, and a label two ranges both read the same way is not a disagreement. `fold` merges
    /// the two and `invoice_destination::finalize` reduces the result to the escrow's `iban_hash`.
    pub dest: DestState,
    /// Bit of the compressed stream the inflate walk stands at entering this range.
    pub inflate_bit_in: u32,
    /// Bit it stands at after this range's bytes. Chained rather than covered by a halo, because a
    /// bit position's reach is every bit behind it — see `inflate.nr`.
    pub inflate_bit_out: u32,
    /// Commitment over the decoded bytes at `[decoded_offset, decoded_offset + decoded_len)` of this
    /// range's base64 payload, or zero when this range publishes none. At most one range in a body
    /// may: the window is a PDF content stream, and the attachment lanes are held to this value.
    pub decoded_commit: Field,
    pub decoded_offset: u32,
    pub decoded_len: u32,
    /// `invoice_dkim::payee_field` over a domain printed after an '@' in this range, or zero when
    /// the range points at none. The escrow holds the whole body's to the DKIM From domain, so an
    /// invoice that does not name its own sender funds nothing.
    pub sender_commit: Field,
    /// `currency::MASK_*` bits for every mark this range prints on a word boundary, beside a
    /// figure or not. Folds as a union; the escrow reads a bare figure's currency from it.
    pub currency_mask: u8,
}

/// The claim's public inputs in proof order.
///
/// MUST match the order Noir flattens the struct into a `pub` return value, which is declaration
/// order with arrays in index order. The verifier passes this array to `verify_proof_with_type`, so
/// a field reordered here and not there verifies a proof about different numbers, and nothing in
/// the type system catches it.
///
/// Check it against the compiler rather than by eye: `abi.return_type` in
/// `leaf/target/invoice_leaf.json` flattens to these names in this order.
pub fn serialize(c: RangeClaim) -> [Field; CLAIM_FIELDS] {
    let mut out: [Field; CLAIM_FIELDS] = [0; CLAIM_FIELDS];
    out[0] = c.first_index as Field;
    out[1] = c.chunk_count as Field;
    out[2] = c.start_offset as Field;
    out[3] = c.byte_len as Field;
    for i in 0..8 {
        out[4 + i] = c.sha_state_in[i] as Field;
        out[12 + i] = c.sha_state_out[i] as Field;
    }
    out[20] = c.kind as Field;
    out[21] = c.body_digest[0];
    out[22] = c.body_digest[1];
    out[23] = c.head_commit;
    out[24] = c.fwd_halo_commit;
    out[25] = c.tail_commit;
    out[26] = c.back_halo_commit;
    out[27] = c.cand_chain_in;
    out[28] = c.cand_chain_out;
    out[29] = c.cand_count as Field;
    out[30] = c.max_minor;
    for i in 0..REF_STATE_FIELDS {
        out[31 + i] = c.ref_state_in[i];
        out[31 + REF_STATE_FIELDS + i] = c.ref_state_out[i];
    }
    let dest = pack_dest(c.dest);
    for i in 0..DEST_STATE_FIELDS {
        out[DEST_START + i] = dest[i];
    }
    out[INFLATE_START] = c.inflate_bit_in as Field;
    out[INFLATE_START + 1] = c.inflate_bit_out as Field;
    out[DECODED_START] = c.decoded_commit;
    out[DECODED_START + 1] = c.decoded_offset as Field;
    out[DECODED_START + 2] = c.decoded_len as Field;
    out[SENDER_START] = c.sender_commit;
    out[CURRENCY_START] = c.currency_mask as Field;
    out
}

/// A claim as it crosses into the escrow: `CLAIM_FIELDS` fields, `serialize`'s order.
///
/// The inverse of `serialize` over canonical inputs. A field the caller widens past its type is not
/// a hazard: it truncates here, `serialize` writes the truncated value back, and that is what
/// `verify_leaf` holds against a real leaf proof — so the caller reaches only values a leaf could
/// have published.
pub fn deserialize(f: [Field; CLAIM_FIELDS]) -> RangeClaim {
    let mut sha_state_in: [u32; 8] = [0; 8];
    let mut sha_state_out: [u32; 8] = [0; 8];
    for i in 0..8 {
        sha_state_in[i] = f[4 + i] as u32;
        sha_state_out[i] = f[12 + i] as u32;
    }
    let mut ref_state_in: [Field; REF_STATE_FIELDS] = [0; REF_STATE_FIELDS];
    let mut ref_state_out: [Field; REF_STATE_FIELDS] = [0; REF_STATE_FIELDS];
    for i in 0..REF_STATE_FIELDS {
        ref_state_in[i] = f[31 + i];
        ref_state_out[i] = f[31 + REF_STATE_FIELDS + i];
    }
    let mut dest: [Field; DEST_STATE_FIELDS] = [0; DEST_STATE_FIELDS];
    for i in 0..DEST_STATE_FIELDS {
        dest[i] = f[DEST_START + i];
    }

    // A kind outside the range names no key, so it is refused at the door rather than defaulted to
    // one. `f[20] as u32` alone would truncate a wide field into a valid kind.
    let kind = f[20] as u32;
    assert(kind as Field == f[20], "leaf kind is not a u32");
    assert(kind < LEAF_KINDS, "leaf kind names no leaf circuit");
    let currency_mask = f[CURRENCY_START] as u8;
    assert(currency_mask as Field == f[CURRENCY_START], "currency mask is not a u8");
    assert(currency_mask < MASK_END, "currency mask names no currency");

    RangeClaim {
        first_index: f[0] as u32,
        chunk_count: f[1] as u32,
        start_offset: f[2] as u32,
        byte_len: f[3] as u32,
        sha_state_in,
        sha_state_out,
        kind,
        body_digest: [f[21], f[22]],
        head_commit: f[23],
        fwd_halo_commit: f[24],
        tail_commit: f[25],
        back_halo_commit: f[26],
        cand_chain_in: f[27],
        cand_chain_out: f[28],
        cand_count: f[29] as u32,
        max_minor: f[30],
        ref_state_in,
        ref_state_out,
        dest: unpack_dest(dest),
        inflate_bit_in: f[INFLATE_START] as u32,
        inflate_bit_out: f[INFLATE_START + 1] as u32,
        decoded_commit: f[DECODED_START],
        decoded_offset: decoded_u32(f[DECODED_START + 1], "decoded offset"),
        decoded_len: decoded_u32(f[DECODED_START + 2], "decoded length"),
        sender_commit: f[SENDER_START],
        currency_mask,
    }
}

/// A window bound as a u32, refusing a field that only truncates into one.
fn decoded_u32<let N: u32>(f: Field, what: str<N>) -> u32 {
    let v = f as u32;
    assert(v as Field == f, what);
    v
}

/// Fold two adjacent claims into one covering both.
///
/// This function is half the reduction's soundness; `assert_root_shape` is the other half. Every
/// chain the design relies on is closed in one of the two, and nowhere else:
///
///   ranges      `left` ends exactly where `right` begins, and the chunk indices agree, so the two
///               ranges are adjacent with no gap, no overlap and no reordering;
///   sha         `left.sha_state_out == right.sha_state_in`, so the compressed bytes concatenate;
///   halos       `left.fwd_halo_commit == right.head_commit` and
///               `left.tail_commit == right.back_halo_commit`, so each side read its neighbour's
///               real bytes and not bytes of its choosing;
///   candidates  `left.cand_chain_out == right.cand_chain_in`, so the candidate list concatenates
///               in offset order with nothing dropped or inserted between;
///   reference   the scanner state chains the same way, and so does the inflate bit cursor;
///   payout      the two destinations merge, and disagree loudly when they are not the same;
///   currency    the two masks union, so the root names every currency the body prints.
///
/// The result is indistinguishable from a leaf claim: the same fields, with every chained value
/// taken from the end it belongs to.
pub fn fold(left: RangeClaim, right: RangeClaim) -> RangeClaim {
    assert(left.chunk_count != 0, "left covers no chunk");
    assert(right.chunk_count != 0, "right covers no chunk");
    assert(
        right.first_index == left.first_index + left.chunk_count,
        "chunk indices are not adjacent",
    );
    assert(right.start_offset == left.start_offset + left.byte_len, "ranges are not adjacent");

    // Only the last chunk of the body finalises its hash, so it can only ever be the right side.
    assert(left.kind != KIND_FINAL, "a left range cannot be the final one");
    assert(left.sha_state_out == right.sha_state_in, "sha state does not chain");

    assert(
        left.fwd_halo_commit == right.head_commit,
        "left read a forward halo that is not right's prefix",
    );
    assert(
        left.tail_commit == right.back_halo_commit,
        "right read a back halo that is not left's suffix",
    );

    assert(left.cand_chain_out == right.cand_chain_in, "candidate chain does not join");
    let cand_count = left.cand_count + right.cand_count;
    assert(cand_count <= MAX_CANDIDATES, "body carries more currency figures than MAX_CANDIDATES");

    assert(left.ref_state_out == right.ref_state_in, "reference scanner state does not chain");
    assert(left.inflate_bit_out == right.inflate_bit_in, "inflate bit cursor does not chain");

    // One stream per body: a second window would be a second total with nothing choosing between.
    assert(
        (left.decoded_commit == 0) | (right.decoded_commit == 0),
        "two ranges publish a decoded window",
    );
    let decoded_left = left.decoded_commit != 0;

    RangeClaim {
        first_index: left.first_index,
        chunk_count: left.chunk_count + right.chunk_count,
        start_offset: left.start_offset,
        byte_len: left.byte_len + right.byte_len,
        sha_state_in: left.sha_state_in,
        sha_state_out: right.sha_state_out,
        kind: right.kind,
        body_digest: right.body_digest,
        // The joined range starts where left starts and ends where right ends, so the head and
        // tail windows are the outer ones'. Each leaf computed its own over a window that already
        // reaches into its halo, so a chunk shorter than the halo is still correct.
        head_commit: left.head_commit,
        fwd_halo_commit: right.fwd_halo_commit,
        tail_commit: right.tail_commit,
        back_halo_commit: left.back_halo_commit,
        cand_chain_in: left.cand_chain_in,
        cand_chain_out: right.cand_chain_out,
        cand_count,
        max_minor: max_minor(left.max_minor, right.max_minor),
        ref_state_in: left.ref_state_in,
        ref_state_out: right.ref_state_out,
        dest: merge_dest(left.dest, right.dest),
        inflate_bit_in: left.inflate_bit_in,
        inflate_bit_out: right.inflate_bit_out,
        decoded_commit: if decoded_left { left.decoded_commit } else { right.decoded_commit },
        decoded_offset: if decoded_left { left.decoded_offset } else { right.decoded_offset },
        decoded_len: if decoded_left { left.decoded_len } else { right.decoded_len },
        // Any range's finding stands: each is a domain proved printed in signed bytes, and the
        // escrow holds the one carried to the From domain.
        sender_commit: if left.sender_commit != 0 { left.sender_commit } else { right.sender_commit },
        currency_mask: left.currency_mask | right.currency_mask,
    }
}

/// The larger of two candidate values.
///
/// Amounts are ordered as `u64`, which is only injective while both are under `MINOR_MAX` — so
/// that is checked rather than assumed. Without it a prover publishes a `max_minor` above the
/// modulus boundary and every real figure reads as smaller than it.
pub fn max_minor(a: Field, b: Field) -> Field {
    let x = bounded_minor(a);
    let y = bounded_minor(b);
    if x >= y {
        a
    } else {
        b
    }
}

/// `minor` as a `u64`, rejecting anything the parse could not have produced. The round trip is what
/// rules out a value that truncates into range.
pub fn bounded_minor(minor: Field) -> u64 {
    let m = minor as u64;
    assert(m as Field == minor, "amount is not a u64");
    assert(bounded_lt(minor, MINOR_MAX), "amount exceeds MINOR_MAX");
    m
}

/// `a < b` for values already known to fit in a `u64`.
fn bounded_lt(a: Field, b: Field) -> bool {
    (a as u64) < (b as u64)
}

/// Close the two open ends of the reduction, and report the body length the digest covers.
///
/// Everything `fold` could not check because there was no neighbour to check it against is checked
/// here, once, on the single claim covering the whole body:
///
///   the range starts at chunk zero, byte zero, and is non-empty;
///   its SHA begins at the initialisation vector and was finalised, so `body_digest` is a real
///     digest over `byte_len` bytes rather than a midstate;
///   the halos that ran off each end of the body are the all-zero halos, which is what the
///     monolithic scan reads there;
///   the candidate chain begins at the seed, so the replay covers every candidate;
///   the reference scanner began in its start state, and the inflate walk at the stream's first
///     bit.
///
/// The destination needs nothing here. It is not a chain, so it has no open end: `finalize` is what
/// refuses a body that named none or named two, and it runs on the merged state.
///
/// `head_commit` and `tail_commit` are deliberately unchecked: they exist for a neighbour, and the
/// whole-body range has none on either side. Nothing reads them above this point.
///
/// Which circuits made the proofs is not checked here. `reduce` pins that per leaf, against the two
/// key hashes the escrow holds to its proof-tier registry.
pub fn assert_root_shape(claim: RangeClaim) -> u32 {
    let body_len = root_checks(claim);
    assert(claim.cand_count != 0, "body carries no currency figure");
    assert(claim.decoded_commit == 0, "body publishes a decoded window it does not read");
    body_len
}

/// The same, for a body whose figures live in an attachment: the signed text carries none, and
/// exactly one range published the decoded window the attachment lanes read. A body that printed
/// figures of its own AND carries a stream is refused, since nothing would choose between the two
/// sets.
pub fn assert_root_shape_attached(claim: RangeClaim) -> u32 {
    let body_len = root_checks(claim);
    assert(claim.cand_count == 0, "body carries figures of its own beside an attachment");
    assert(claim.decoded_commit != 0, "no range published a decoded window");
    assert(claim.decoded_len != 0, "the decoded window is empty");
    body_len
}

fn root_checks(claim: RangeClaim) -> u32 {
    assert(claim.first_index == 0, "the body does not start at chunk zero");
    assert(claim.start_offset == 0, "the body does not start at byte zero");
    assert(claim.chunk_count != 0, "the body covers no chunk");
    assert(claim.byte_len != 0, "the body covers no byte");

    assert(claim.sha_state_in == SHA256_IV, "the hash does not start at the SHA-256 IV");
    assert(claim.kind == KIND_FINAL, "the leaves do not reach the end of the body");

    assert(
        claim.back_halo_commit == boundary::zero_back_halo(),
        "first chunk read a non-zero back halo",
    );
    assert(
        claim.fwd_halo_commit == boundary::zero_fwd_halo(),
        "last chunk read a non-zero forward halo",
    );

    assert(claim.cand_chain_in == CAND_CHAIN_SEED, "candidate chain does not start at the seed");
    assert(
        claim.cand_count <= MAX_CANDIDATES,
        "body carries more currency figures than MAX_CANDIDATES",
    );

    assert(claim.ref_state_in == REF_STATE_START, "reference scanner does not start clean");
    assert(
        claim.inflate_bit_in == INFLATE_BIT_START,
        "inflate walk does not start at the stream's first bit",
    );

    claim.byte_len
}

/// The 32-byte body hash from `bh=`, packed the way a claim carries it: 16 bytes big-endian per
/// field. Two fields because 32 bytes do not fit in one.
pub fn pack_digest(digest: [u8; 32]) -> [Field; 2] {
    let mut out: [Field; 2] = [0, 0];
    for h in 0..2 {
        let mut acc: Field = 0;
        for i in 0..16 {
            acc = acc * 256 + digest[h * 16 + i] as Field;
        }
        out[h] = acc;
    }
    out
}

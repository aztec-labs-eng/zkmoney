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
pub mod candidate;
pub mod inflate;
pub mod refscan;
mod tests;
pub mod recursion;
pub mod reduce;

use candidate::CAND_CHAIN_SEED;
use inflate::INFLATE_BIT_START;
use invoice_destination::{
    DEST_STATE_FIELDS,
    DestState,
    merge as merge_dest,
    pack as pack_dest,
    unpack as unpack_dest,
};
use refscan::{REF_STATE_FIELDS, REF_STATE_START};

/// Body bytes one leaf owns.
///
/// Measured at this size, with the classifier sweeps still stubbed: the interior leaf is 302,030
/// gates and the final leaf 419,562, of which 298,247 and 380,018 are the hash. Adding the
/// classifier's estimated 76 g/byte sweep and 90 g/byte reference scan puts an interior leaf at
/// ~982,000 and a final leaf at ~1,099,500 — 400k to 520k under the 1.5M working ceiling, 700k to
/// 820k under the 1.8M wall.
///
/// That headroom is the reason not to go wider. The final leaf busts 1.5M once the sweeps exceed
/// 263 g/byte against their 166 g/byte estimate — a 59% overrun allowance. At 5,120 the allowance
/// falls to 14% and at 6,144 the estimate alone already busts it. The sweeps are another lane's
/// number, so the allowance is the point.
///
/// A multiple of 64 because `partial_sha256_var_interstitial` compresses whole blocks and drops a
/// partial one without complaint.
///
/// An 85 KiB body is 87,040 bytes: 21 full chunks and one of 1,024, so 22 leaf proofs and nothing
/// else.
pub global CHUNK_BYTES: u32 = 4096;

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
/// `CHUNK_BYTES` at 4,096 — and 306,693 under the 1.8M wasm32 wall. The wall alone would allow 15,872,
/// which leaves 4,617 gates of headroom and is not worth 2,688 bytes.
///
/// A multiple of 64, for `partial_sha256_var_interstitial`'s whole blocks. Every chunk but the body's
/// last is, so every start offset is block-aligned too, and the alphabet's span and the hash's cannot
/// drift apart.
pub global B64_CHUNK_BYTES: u32 = 13184;

/// Currency figures one leaf may own. A chunk holding more has no valid witness, and the answer is
/// to split it — boundary placement is free and changes nothing else, so this is a liveness bound
/// on the prover, never a soundness one.
pub global MAX_CHUNK_CANDIDATES: u32 = 16;

/// Currency figures the whole body may hold.
///
/// LOWER than `zkEmail`'s 64. Global feature extraction is cubic in this bound — `pair_sum` is a
/// `q` loop inside a `p` loop inside the per-candidate loop — and it runs in the escrow's private
/// function beside every leaf verification and the DKIM check. Measured as an Ultra circuit,
/// scoring alone: 1,134,672 gates at 64, 495,356 at 48, 159,144 at 32, 73,982 at 24.
///
/// A body with more figures than this is unprovable rather than scored over a truncated set —
/// `zkEmail`'s rule, at a lower number.
pub global MAX_CANDIDATES: u32 = 32;

/// One more than the largest amount the classifier's parse can produce: nine whole digits and two
/// decimals. Every `minor` is checked against it so a `Field -> u64` cast cannot wrap and make a
/// small figure look maximal.
pub global MINOR_MAX: Field = 100_000_000_000;

/// SHA-256 initial state, FIPS 180-4 5.3.3. `assert_root_shape` asserts the first chunk starts here.
pub global SHA256_IV: [u32; 8] =
    [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];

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
/// Unlike the candidate bound this cannot be worked around by moving a boundary: an interior chunk
/// is exactly `CHUNK_BYTES`, so a chunk holding more labels than this makes the whole body
/// unprovable. Sixteen is what a remittance block plus the prose around it comes to; the cost of
/// raising it is `invoice_destination`'s per-label parse, measured at 11,378 gates.
pub global MAX_CHUNK_LABELS: u32 = 16;

/// Where each block of a serialized claim begins. Named rather than spelled out at every use, so a
/// block that grows moves the ones after it and nothing has to be renumbered by hand.
///
/// New blocks go on the end. Every index here is mirrored on the TypeScript side, which reads a
/// leaf's public inputs back off its proof; the two must move together.
pub global DEST_START: u32 = 47;
pub global INFLATE_START: u32 = DEST_START + DEST_STATE_FIELDS;

/// Public inputs of a `RangeClaim`, flattened. Keep in lockstep with `serialize`.
pub global CLAIM_FIELDS: u32 = INFLATE_START + 2;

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
    }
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
///   payout      the two destinations merge, and disagree loudly when they are not the same.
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
    assert(claim.cand_count != 0, "body carries no currency figure");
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

//! The seam three lanes build against: what a chunk of the signed body claims, and the rules that
//! fold two such claims into one.
//!
//! The monolithic invoice circuit cannot prove in a browser — 1.8M gates is the wasm32 ceiling and
//! the circuit is 8.98M. This splits the body scan into per-chunk leaves and folds them with a
//! binary UltraHonk recursion tree, so a body of any size proves in bounded memory.
//!
//! One struct, `RangeClaim`, is the public output of every circuit in the tree. A leaf and an
//! aggregation node publish the same `CLAIM_FIELDS` fields in the same order, which is what lets a
//! parent verify either without knowing which it got, and what lets the tree take any shape the
//! prover finds convenient.
//!
//! The security property the whole design exists to keep is completeness over the whole body: the
//! reported amount is the highest-scoring currency figure over a set proven to contain EVERY
//! currency figure in the signed body, and the payout account is the only one the body names under
//! a label. `boundary.nr` carries that argument for both.

pub mod boundary;
pub mod candidate;
pub mod inflate;
pub mod refscan;
pub mod recursion;

use candidate::CAND_CHAIN_SEED;
use inflate::INFLATE_BIT_START;
use invoice_destination::{DEST_STATE_FIELDS, DestState, merge as merge_dest, pack as pack_dest};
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
/// The chunk moves the final leaf 197.95 gates a byte and the interior leaf 187.84, and a fold does
/// not move with it at all: `invoice_node` is 1,430,157 and the root 691,756 at either width. So the
/// whole gain of a wider chunk is the leaves and folds it deletes.
///
/// 5,632 is where an eleven-leaf body would become an eight-leaf one, and it is measured rather than
/// projected: 13,066 gates under the wall is not margin, so it is refused. 5,120 makes the same body
/// nine leaves and keeps 114,416.
///
/// THIS WIDTH AND CLASSIFY-PARITY DO NOT BOTH FIT. Bringing the sweep level with `mail-core`'s
/// classifier is costed at 90,858 gates on the final leaf, which would leave 23,558 here — thinner
/// than anything else in this tree runs on. Whichever lands second owns the arithmetic, and it is
/// 197.95 gates a chunk byte: paying parity out of the chunk means about 4,672 bytes, which is ten
/// leaves for the same body rather than nine, and 4,096 would leave 226,258. Nothing here is broken
/// by parity landing — 1,776,442 still proves — but the margin stops being one.
///
/// A multiple of 64 because `partial_sha256_var_interstitial` compresses whole blocks and refuses a
/// length that is not a run of them.
///
/// `sweep::scan_reference` is still a placeholder the design costs at 90 gates a byte — 461,000 over
/// a chunk this wide, which does not fit in what is left. It did not fit at 4,096 either. Landing it
/// means finding those gates elsewhere, not narrowing this back.
///
/// An 85 KiB body is 87,040 bytes: 17 chunks exactly, so 17 leaves, 16 aggregation nodes, depth 5,
/// and 34 proofs including the root.
pub global CHUNK_BYTES: u32 = 5120;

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
/// LOWER than `zkEmail`'s 64, and the split is what forces it down. The root's global feature
/// extraction is cubic in this bound — `pair_sum` is a `q` loop inside a `p` loop inside the
/// per-candidate loop — and the root must also carry a recursive verification and the DKIM check.
/// Measured, scoring alone:
///
///     64 candidates   1,134,672 gates    root totals 2,017,466 — over the 1.8M browser ceiling
///     48 candidates     495,356 gates    root totals 1,378,150
///     32 candidates     159,144 gates    root totals 1,041,938
///     24 candidates      73,982 gates    root totals   956,776
///
/// So 64 is not provable in a browser however the body is split: the tree bounds the per-byte cost
/// and does nothing about the per-candidate one. 32 leaves the root ~460k under the working
/// ceiling, which is the same margin the leaves carry. A body with more figures than this is
/// unprovable rather than scored over a truncated set — `zkEmail`'s rule, at a lower number.
///
/// ALREADY SHORT, AND MUCH SHORTER ONCE THE SWEEP CATCHES UP. As `sweep.nr` stands — a figure needs
/// a symbol lead or a trailing ISO code — 8 of the 526 corpus bodies carry more than 32 figures and
/// have no witness. `mail-core`'s classifier, which the sweep is being brought level with, also
/// admits a bare figure against a document-level currency: over the 263 documents it reads a median
/// of 6, a p90 of 24 and a maximum of 187, and 19 of them carry more than 32. This bound, not the
/// per-chunk one, is what that work has to answer for.
pub global MAX_CANDIDATES: u32 = 32;

/// One more than the largest amount the classifier's parse can produce: nine whole digits and two
/// decimals. Every `minor` is checked against it so a `Field -> u64` cast cannot wrap and make a
/// small figure look maximal.
pub global MINOR_MAX: Field = 100_000_000_000;

/// SHA-256 initial state, FIPS 180-4 5.3.3. The root asserts the first chunk starts here.
pub global SHA256_IV: [u32; 8] =
    [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];

/// Payout labels one chunk may hold. A chunk naming more makes the body unprovable rather than
/// scanned in part, so this is liveness, never soundness.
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
/// The first fifty are the tree's original inputs and their indices do not move: a consumer that
/// reads a claim positionally — `paylink_note` does — would otherwise be reading a different field
/// after every widening. New blocks go on the end.
pub global DEST_START: u32 = 50;
pub global INFLATE_START: u32 = DEST_START + DEST_STATE_FIELDS;

/// Public inputs of a `RangeClaim`, flattened. Keep in lockstep with `serialize`.
pub global CLAIM_FIELDS: u32 = INFLATE_START + 2;

/// What one contiguous range of the signed body claims.
///
/// A leaf publishes this over its own chunk; a node publishes it over the union of its two
/// children. The two are byte-identical in shape, so a parent cannot tell them apart and does not
/// need to.
///
/// Every field is checked by whatever consumes this claim — a parent for all but the chained ends,
/// the root for those. A field nobody checks is a field the prover picks freely, so there are none.
pub struct RangeClaim {
    /// Index of the leftmost leaf chunk in this range. Redundant with `start_offset` for locating
    /// bytes, but it bounds the tree and catches a fold that dropped a subtree.
    pub first_index: u32,
    /// Leaf chunks under this claim. One for a leaf, the sum of its children for a node.
    pub chunk_count: u32,
    /// First body byte this range covers.
    pub start_offset: u32,
    /// Bytes covered. `start_offset + byte_len` is the first byte past the range.
    pub byte_len: u32,
    /// SHA-256 midstate before this range's bytes.
    pub sha_state_in: [u32; 8],
    /// SHA-256 midstate after them. Zeroed when `is_final`, where the digest replaces it.
    pub sha_state_out: [u32; 8],
    /// This range ends at the body's last byte, so its SHA was finalised rather than chained.
    pub is_final: bool,
    /// The finished body digest, 16 bytes big-endian per field. Zeroed unless `is_final`.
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
    /// The interior-leaf circuit's verification key hash, carried rather than compiled in.
    ///
    /// A node cannot hold its own key hash — the hash would depend on the circuit that contains it
    /// — so the admissible set travels up as public input and the root, which is outside the set,
    /// pins all three against constants. Without this a parent verifies whatever circuit the
    /// prover hands it.
    pub leaf_vk_hash: Field,
    /// The final-leaf circuit's verification key hash. Same argument.
    pub final_leaf_vk_hash: Field,
    /// The aggregation node circuit's verification key hash. Same argument.
    pub node_vk_hash: Field,
    /// Where this range says to pay.
    ///
    /// Folded rather than chained, because the answer is a set of size one: order does not matter
    /// to it, and a label two ranges both read the same way is not a disagreement. `fold` merges
    /// the two and the root reduces the result to the escrow's `iban_hash`.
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
/// order with arrays in index order. A parent passes this array to `verify_proof_with_type`, so a
/// field reordered here and not there verifies a proof about different numbers, and nothing in the
/// type system catches it.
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
    out[20] = c.is_final as Field;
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
    out[47] = c.leaf_vk_hash;
    out[48] = c.final_leaf_vk_hash;
    out[49] = c.node_vk_hash;
    let dest = pack_dest(c.dest);
    for i in 0..DEST_STATE_FIELDS {
        out[DEST_START + i] = dest[i];
    }
    out[INFLATE_START] = c.inflate_bit_in as Field;
    out[INFLATE_START + 1] = c.inflate_bit_out as Field;
    out
}

/// Fold two adjacent claims into one covering both.
///
/// This function is the tree's whole soundness. Every chain the design relies on is closed here or
/// at the root, and nowhere else:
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
///   keys        both children were made by circuits the same set of key hashes admits.
///
/// The result is indistinguishable from a leaf claim: the same 50 fields, with every chained value
/// taken from the end it belongs to.
pub fn fold(left: RangeClaim, right: RangeClaim) -> RangeClaim {
    assert(left.leaf_vk_hash == right.leaf_vk_hash, "children disagree on the leaf key");
    assert(left.final_leaf_vk_hash == right.final_leaf_vk_hash, "children disagree on the final leaf key");
    assert(left.node_vk_hash == right.node_vk_hash, "children disagree on the node key");

    assert(left.chunk_count != 0, "left covers no chunk");
    assert(right.chunk_count != 0, "right covers no chunk");
    assert(right.first_index == left.first_index + left.chunk_count, "chunk indices are not adjacent");
    assert(right.start_offset == left.start_offset + left.byte_len, "ranges are not adjacent");

    // Only the last chunk of the body finalises its hash, and it can only ever be the right child.
    assert(!left.is_final, "a left child cannot be the final range");
    assert(left.sha_state_out == right.sha_state_in, "sha state does not chain");

    assert(left.fwd_halo_commit == right.head_commit, "left read a forward halo that is not right's prefix");
    assert(left.tail_commit == right.back_halo_commit, "right read a back halo that is not left's suffix");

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
        is_final: right.is_final,
        body_digest: right.body_digest,
        // The joined range starts where left starts and ends where right ends, so the head and
        // tail windows are the outer children's. Each child computed its own over a window that
        // already reaches into its halo, so a child shorter than the halo is still correct.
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
        leaf_vk_hash: left.leaf_vk_hash,
        final_leaf_vk_hash: left.final_leaf_vk_hash,
        node_vk_hash: left.node_vk_hash,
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

/// Close the two open ends of the tree, and hand the root the body length the digest covers.
///
/// Everything `fold` could not check because there was no neighbour to check it against is checked
/// here, once, on the single claim covering the whole body:
///
///   the range starts at chunk zero, byte zero, and is non-empty;
///   its SHA begins at the initialisation vector and was finalised, so `body_digest` is a real
///     digest over `byte_len` bytes rather than a midstate;
///   the halos that ran off each end of the body are the all-zero halos, which is what the
///     monolithic scan reads there;
///   the candidate chain begins at the seed, so the root's replay covers every candidate;
///   the reference scanner began in its start state, and the inflate walk at the stream's first
///     bit;
///   the leaf and node key hashes the tree carried are the ones this root admits.
///
/// The destination needs nothing here. It is not a chain, so it has no open end: `finalize` is what
/// refuses a body that named none or named two, and it runs on the merged state at the root.
///
/// `head_commit` and `tail_commit` are deliberately unchecked: they exist for a neighbour, and the
/// whole-body range has none on either side. Nothing reads them above this point.
///
/// Returns the body length the digest covers.
pub fn assert_root_shape(
    claim: RangeClaim,
    leaf_vk_hash: Field,
    final_leaf_vk_hash: Field,
    node_vk_hash: Field,
) -> u32 {
    assert(claim.leaf_vk_hash == leaf_vk_hash, "tree carries the wrong leaf key");
    assert(claim.final_leaf_vk_hash == final_leaf_vk_hash, "tree carries the wrong final leaf key");
    assert(claim.node_vk_hash == node_vk_hash, "tree carries the wrong node key");

    assert(claim.first_index == 0, "tree does not start at chunk zero");
    assert(claim.start_offset == 0, "tree does not start at byte zero");
    assert(claim.chunk_count != 0, "tree covers no chunk");
    assert(claim.byte_len != 0, "tree covers no byte");

    assert(claim.sha_state_in == SHA256_IV, "tree does not start at the SHA-256 IV");
    assert(claim.is_final, "tree does not reach the end of the body");

    assert(claim.back_halo_commit == boundary::zero_back_halo(), "first chunk read a non-zero back halo");
    assert(claim.fwd_halo_commit == boundary::zero_fwd_halo(), "last chunk read a non-zero forward halo");

    assert(claim.cand_chain_in == CAND_CHAIN_SEED, "candidate chain does not start at the seed");
    assert(claim.cand_count != 0, "body carries no currency figure");
    assert(claim.cand_count <= MAX_CANDIDATES, "body carries more currency figures than MAX_CANDIDATES");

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

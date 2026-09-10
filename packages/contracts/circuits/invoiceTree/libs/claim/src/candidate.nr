//! The candidate list, chained across the seams and opened once by the escrow.
//!
//! Scoring cannot happen in a leaf. Four of the classifier's six features — `repeats`, `is_max`,
//! `pair_sum`, `all_sum` — are properties of the WHOLE candidate set, so a leaf that scored its own
//! candidates would score them against a set it cannot see. The two that are local, `label` and
//! `emph`, read at most 140 bytes behind the figure and are therefore inside the leaf's window;
//! those the leaf computes and carries.
//!
//! So a leaf publishes candidates, not scores. Each record is absorbed into a running accumulator
//! in increasing offset order, and the accumulator chains across the seam exactly as the SHA state
//! does. The escrow witnesses the flat list, replays the chain from `CAND_CHAIN_SEED`, and is then
//! holding the whole set — at which point the global features are one pass of ordinary work.
//!
//! A chain rather than a hash over a shape: the accumulator depends only on the order of the
//! offsets, so the escrow replays a flat list and never has to know where the prover cut.

use super::MINOR_MAX;
use poseidon::poseidon2::Poseidon2;

/// Empty accumulator. Domain-separated so a chain value can never be read as a halo commitment.
pub global CAND_CHAIN_SEED: Field = 0x63616e64; // "cand"

/// Added to a label weight before it is carried, so the transported value is unsigned. Weights are
/// `-3 ..= 3` in `classify.nr`, so a biased weight is `5 ..= 11`.
pub global LABEL_BIAS: u8 = 8;

/// Largest label weight in magnitude the chain will carry.
///
/// 8 because that is the reference's top band — the weight it gives a label that names the payable
/// and nothing else, which has to outrank every arithmetic signal at once. At 3 the chain could not
/// carry that band at all, so an invoice with a prepayment had no witness for the figure it names.
/// The bias is 8 too, so the carried value stays in `0 ..= 16` and unsigned.
pub global LABEL_WEIGHT_MAX: u8 = 8;

/// Place value `emph` takes where the two local features share one field of the chain.
///
/// A power of two above every biased weight, so the packed number reads as a 4-bit weight under a
/// 1-bit flag and no `(label, emph)` pair collides with another. Any stride above 11 is injective
/// over the admitted range; 16 is the one that leaves the weight room to widen without moving the
/// flag. `absorb` range-checks the weight, which is what makes the range the packing assumes true.
global EMPH_PLACE: Field = 16;

/// One currency figure, with everything about it that is local to its own chunk.
///
/// `offset`, `minor` and `currency` are `classify.nr`'s `Candidate` unchanged. `label_biased` and
/// `emph` are the two features whose windows fit inside a leaf, extracted where the bytes are.
pub struct CandidateRecord {
    /// Byte offset in the whole body, not in the chunk.
    pub offset: u32,
    /// Value in minor units.
    pub minor: Field,
    /// ISO-4217 code packed big-endian.
    pub currency: Field,
    /// `classify.nr`'s `label` feature plus `LABEL_BIAS`.
    pub label_biased: u8,
    /// `classify.nr`'s `emph` feature.
    pub emph: bool,
}

pub global NO_CANDIDATE: CandidateRecord =
    CandidateRecord { offset: 0, minor: 0, currency: 0, label_biased: LABEL_BIAS, emph: false };

/// Fields one record flattens to. Keep in lockstep with `pack` and `unpack`.
pub global CAND_RECORD_FIELDS: u32 = 5;

/// Absorb one record into the chain.
///
/// The only definition of the chain step. The leaf builds with it and the escrow replays with it,
/// so the two cannot drift; a second copy of this arithmetic anywhere would be a way for them to.
///
/// `label_biased` and `emph` are separate elements. Summing them would let a prover move a figure's
/// emphasis into its label weight for the same chain value, and the two carry different scoring
/// weight.
///
/// `minor` is range-checked here rather than trusted, because `max_minor` orders amounts as `u64`
/// and a value above `MINOR_MAX` would truncate into a small one. `label_biased` is checked for the
/// same kind of reason: it shares a field with `emph`, and a weight outside the table's range packs
/// to the same number as a smaller weight carrying the other bit.
pub fn absorb(chain: Field, record: CandidateRecord) -> Field {
    let m = record.minor as u64;
    assert(m as Field == record.minor, "candidate amount is not a u64");
    assert((record.minor as u64) < (MINOR_MAX as u64), "candidate amount exceeds MINOR_MAX");
    assert(
        (record.label_biased >= LABEL_BIAS - LABEL_WEIGHT_MAX)
            & (record.label_biased <= LABEL_BIAS + LABEL_WEIGHT_MAX),
        "candidate label weight is out of range",
    );

    Poseidon2::hash(
        [
            chain,
            record.offset as Field,
            record.minor,
            record.currency,
            record.label_biased as Field,
            record.emph as Field,
        ],
        6,
    )
}

/// A record as the escrow's caller supplies it: five fields, in declaration order.
pub fn unpack(fields: [Field; CAND_RECORD_FIELDS]) -> CandidateRecord {
    let label_biased = fields[3] as u8;
    assert(label_biased as Field == fields[3], "candidate label weight is not a u8");
    let emph = fields[4] != 0;
    assert(fields[4] * (fields[4] - 1) == 0, "candidate emphasis is not a bool");
    CandidateRecord {
        offset: fields[0] as u32,
        minor: fields[1],
        currency: fields[2],
        label_biased,
        emph,
    }
}

/// Replay a list into the chain, in the order given.
///
/// `count` entries are absorbed; the rest of the array is ignored, so the caller must have zeroed
/// or otherwise sealed it. Offsets are asserted strictly increasing, which is what makes the chain
/// value a function of the SET rather than of a prover-chosen ordering, and what stops one figure
/// being absorbed twice to inflate `repeats`.
pub fn replay<let N: u32>(seed: Field, list: [CandidateRecord; N], count: u32) -> Field {
    assert(count <= N, "candidate count exceeds the list");
    let mut chain = seed;
    let mut previous: u32 = 0;
    let mut seen = false;
    for i in 0..N {
        if i < count {
            assert(!seen | (list[i].offset > previous), "candidate offsets are not increasing");
            previous = list[i].offset;
            seen = true;
            chain = absorb(chain, list[i]);
        }
    }
    chain
}

// ---------------------------------------------------------------------------------------------

mod tests {
    use super::{absorb, CAND_CHAIN_SEED, CandidateRecord, LABEL_BIAS, LABEL_WEIGHT_MAX, replay};

    /// Weights the range admits, and every (weight, flag) pair over them.
    global WEIGHT_SPAN: u32 = 2 * LABEL_WEIGHT_MAX as u32 + 1;
    global PAIR_SPACE: u32 = 2 * WEIGHT_SPAN;

    fn record(offset: u32, label: i32, emph: bool) -> CandidateRecord {
        CandidateRecord {
            offset,
            minor: 1234,
            currency: 0x474250,
            label_biased: (label + LABEL_BIAS as i32) as u8,
            emph,
        }
    }

    /// The root reads `label` and `emph` back out of a witnessed list and scores on both, so the
    /// chain has to tell every pair apart. Packed against a place value inside the weight range, a
    /// discouraging label carrying emphasis absorbs to the same value as a milder one without it,
    /// and the root can be handed a figure the leaves never read.
    #[test]
    fn a_discouraged_emphasised_figure_is_not_a_milder_plain_one() {
        assert(
            absorb(CAND_CHAIN_SEED, record(9, -3, true))
                != absorb(CAND_CHAIN_SEED, record(9, -1, false)),
        );
    }

    /// Every admissible pair against every other: every weight the range admits, both flags, no two
    /// alike. Sized from `LABEL_WEIGHT_MAX` so widening the range widens the test with it.
    #[test]
    fn no_two_local_feature_pairs_absorb_alike() {
        let mut seen: [Field; PAIR_SPACE] = [0; PAIR_SPACE];
        for i in 0..PAIR_SPACE {
            let label = (i % WEIGHT_SPAN) as i32 - LABEL_WEIGHT_MAX as i32;
            seen[i] = absorb(CAND_CHAIN_SEED, record(9, label, i >= WEIGHT_SPAN));
        }
        for i in 0..PAIR_SPACE {
            for j in 0..PAIR_SPACE {
                assert(!((i < j) & (seen[i] == seen[j])), "two feature pairs absorb to one value");
            }
        }
    }

    /// A weight the range refuses has no witness, so `score` reads the table's own range back.
    #[test(should_fail_with = "candidate label weight is out of range")]
    fn a_weight_outside_the_table_is_refused() {
        let mut forged = record(9, 0, false);
        forged.label_biased = LABEL_BIAS + LABEL_WEIGHT_MAX + 1;
        let _ = absorb(CAND_CHAIN_SEED, forged);
    }

    /// Offsets order the chain, so a set cannot be replayed with one figure absorbed twice to
    /// inflate its `repeats`.
    #[test(should_fail_with = "candidate offsets are not increasing")]
    fn a_repeated_offset_is_refused() {
        let _ = replay(
            CAND_CHAIN_SEED,
            [record(9, 0, false), record(9, 0, false)],
            2,
        );
    }
}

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
/// `-3 ..= 3` in `classify.nr`.
pub global LABEL_BIAS: u8 = 8;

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
/// and a value above `MINOR_MAX` would truncate into a small one.
pub fn absorb(chain: Field, record: CandidateRecord) -> Field {
    let m = record.minor as u64;
    assert(m as Field == record.minor, "candidate amount is not a u64");
    assert((record.minor as u64) < (MINOR_MAX as u64), "candidate amount exceeds MINOR_MAX");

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

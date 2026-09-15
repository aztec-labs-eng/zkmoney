//! The classifier lane's escrow-side half: the four features that are global, and the pick.
//!
//! `repeats`, `is_max`, `pair_sum` and `all_sum` are properties of the WHOLE candidate set, so they
//! cannot be computed in a leaf that sees one chunk. `label` and `emph` ride up in each record,
//! extracted where their 140-byte windows were in reach. What is here is the quadratic part of
//! `classify.nr`'s `features`, the weighted sum, and the margin.
//!
//! `max_minor` arrives already folded across the leaves, so `is_max` is a comparison rather than a
//! second pass. It is also a check ON the list: the largest value in `candidates` must equal it, or
//! the two disagree about a set they both describe.
//!
//! # The features are over DISTINCT amounts
//!
//! `pair_sum` and `all_sum` add up the OTHER amounts, and the reference takes each distinct value
//! once: a figure printed twice is one number the invoice states twice, not two numbers that happen
//! to be equal, and adding it twice would make "subtotal + tax" true of bodies where it is not. So a
//! slot counts as an operand only where it is the FIRST occurrence of its value.

mod tests;

use invoice_claim::{candidate::{CandidateRecord, LABEL_BIAS}, currency::single_currency, MAX_CANDIDATES};

/// `classify.ts`'s `WEIGHTS`, in the order it declares them, and `classify.nr`'s. Hundredths, so the
/// score is an integer and a tie is a tie.
pub global W_REPEATS: i32 = 160;
pub global W_LABEL: i32 = 140;
pub global W_IS_MAX: i32 = 120;
pub global W_PAIR_SUM: i32 = 400;
pub global W_ALL_SUM: i32 = 60;
pub global W_EMPH: i32 = 50;

/// Most a repeat count contributes. Matches `classify.nr`.
pub global REPEATS_CAP: u32 = 4;

pub struct Picked {
    pub amount: Field,
    /// The mark beside the figure, or zero for a bare one; `settle_currency` reads the document's.
    pub currency: Field,
    /// Score gap to the best DIFFERENT amount, in the same hundredths as the weights.
    pub margin: i32,
}

/// Score every candidate and return the winner.
///
/// Identical to `classify.nr`'s scoring over the same set: the same weights, the same feature
/// definitions, the same first-wins tie-break, and the same "best DIFFERENT amount" rule for the
/// margin. The set is the union of every leaf's, which `invoice_claim::boundary` proves is every
/// currency figure in the signed body.
///
/// A body naming one amount has no rival and the gap is taken against zero, so the winner's own
/// score stands in for a gap and `MIN_MARGIN` reads as a floor under it.
pub fn pick(candidates: [CandidateRecord; MAX_CANDIDATES], count: u32, max_minor: Field) -> Picked {
    assert(count != 0, "body carries no currency figure");
    assert(count <= MAX_CANDIDATES, "more candidates than the escrow scores");

    let mut live: [bool; MAX_CANDIDATES] = [false; MAX_CANDIDATES];
    let mut minor: [u64; MAX_CANDIDATES] = [0; MAX_CANDIDATES];
    for i in 0..MAX_CANDIDATES {
        live[i] = i < count;
        // `absorb` held every one of these below MINOR_MAX, so the cast cannot wrap.
        minor[i] = candidates[i].minor as u64;
    }

    // First occurrence of a value, and how many slots share it. One pass decides both.
    let mut first: [bool; MAX_CANDIDATES] = [false; MAX_CANDIDATES];
    let mut repeats: [u32; MAX_CANDIDATES] = [0; MAX_CANDIDATES];
    let mut largest: u64 = 0;
    for i in 0..MAX_CANDIDATES {
        let mut earlier = false;
        let mut same: u32 = 0;
        for j in 0..MAX_CANDIDATES {
            let equal = live[j] & (minor[j] == minor[i]);
            if equal {
                same += 1;
                if j < i {
                    earlier = true;
                }
            }
        }
        if live[i] {
            first[i] = !earlier;
            repeats[i] = if same > REPEATS_CAP {
                REPEATS_CAP
            } else {
                same
            };
            if minor[i] > largest {
                largest = minor[i];
            }
        }
    }
    assert(largest as Field == max_minor, "candidate list disagrees with the folded maximum");

    // The sum of the distinct OTHER amounts, per candidate. `all_sum` compares against it, and it is
    // cheaper here than inside the pair search.
    let mut others_total: [u64; MAX_CANDIDATES] = [0; MAX_CANDIDATES];
    for i in 0..MAX_CANDIDATES {
        let mut total: u64 = 0;
        for j in 0..MAX_CANDIDATES {
            if first[j] & (minor[j] != minor[i]) {
                total += minor[j];
            }
        }
        others_total[i] = total;
    }

    let mut best: i32 = 0;
    let mut best_at: u32 = 0;
    let mut found_best = false;
    let mut scores: [i32; MAX_CANDIDATES] = [0; MAX_CANDIDATES];
    for i in 0..MAX_CANDIDATES {
        // Subtotal + tax = total is the sharpest signal here, and a fraudster cannot dodge it
        // without making the invoice fail to add up.
        let mut pair = false;
        for a in 0..MAX_CANDIDATES {
            for b in 0..MAX_CANDIDATES {
                let usable =
                    first[a] & first[b] & (a < b) & (minor[a] != minor[i]) & (minor[b] != minor[i]);
                pair = pair | (usable & (minor[a] + minor[b] == minor[i]));
            }
        }

        let label: i32 = candidates[i].label_biased as i32 - LABEL_BIAS as i32;
        let score = W_REPEATS * repeats[i] as i32
            + W_LABEL * label
            + W_IS_MAX * if minor[i] == largest { 1 } else { 0 }
            + W_PAIR_SUM * if pair { 1 } else { 0 }
            + W_ALL_SUM * if others_total[i] == minor[i] { 1 } else { 0 }
            + W_EMPH * if candidates[i].emph { 1 } else { 0 };
        scores[i] = score;

        // Strictly greater, so an equal score leaves the earlier slot standing. The records are in
        // increasing offset order, which `replay` enforces, so that IS the reference's tie-break.
        if live[i] & (!found_best | (score > best)) {
            best = score;
            best_at = i;
            found_best = true;
        }
    }

    // Against the best DIFFERENT amount: the same figure repeated is agreement, not ambiguity.
    let winner = minor[best_at];
    let mut rival: i32 = 0;
    let mut found_rival = false;
    for i in 0..MAX_CANDIDATES {
        let different = live[i] & (minor[i] != winner);
        if different & (!found_rival | (scores[i] > rival)) {
            rival = scores[i];
            found_rival = true;
        }
    }

    Picked {
        amount: candidates[best_at].minor,
        currency: candidates[best_at].currency,
        margin: best - if found_rival { rival } else { 0 },
    }
}

/// The currency a pick settles in: the figure's own mark, or for a bare figure the one currency
/// the whole document names, as `mail-core`'s `documentCurrency` reads it. A bare figure under
/// none or several has no witness.
pub fn settle_currency(picked: Field, document_mask: u8) -> Field {
    let document = single_currency(document_mask);
    assert((picked != 0) | (document != 0), "bare figure under no single document currency");
    if picked != 0 {
        picked
    } else {
        document
    }
}

//! `pick` against the reference's own arithmetic, worked out by hand.
//!
//! Every expected score below is `classify.ts`'s weighted sum over the same features, so a weight
//! moved on one side and not the other fails here.

use crate::score::{
    pick, REPEATS_CAP, settle_currency, W_ALL_SUM, W_EMPH, W_IS_MAX, W_LABEL, W_PAIR_SUM, W_REPEATS,
};
use invoice_claim::{
    candidate::{CandidateRecord, LABEL_BIAS, NO_CANDIDATE},
    currency::{CUR_EUR, CUR_USD, MASK_EUR, MASK_GBP, MASK_USD},
    MAX_CANDIDATES,
};

/// One figure. `offset` only has to increase across the list; `replay` is what enforces that.
fn figure(offset: u32, minor: u64, label: i8, emph: bool) -> CandidateRecord {
    CandidateRecord {
        offset,
        minor: minor as Field,
        currency: 0x474250, // "GBP"
        label_biased: (LABEL_BIAS as i8 + label) as u8,
        emph,
    }
}

fn list<let N: u32>(given: [CandidateRecord; N]) -> [CandidateRecord; MAX_CANDIDATES] {
    let mut out = [NO_CANDIDATE; MAX_CANDIDATES];
    for i in 0..N {
        out[i] = given[i];
    }
    out
}

/// Net, tax and the total they add to. The total takes `is_max`, `pair_sum` and `all_sum` at once,
/// which is the arithmetic the reference calls its sharpest signal.
#[test]
fn the_summing_total_wins_on_arithmetic_alone() {
    let set = list([
        figure(0, 30000, 0, false),
        figure(10, 6000, 0, false),
        figure(20, 36000, 0, false),
    ]);
    let picked = pick(set, 3, 36000);

    assert_eq(picked.amount, 36000);
    let winner = W_REPEATS + W_IS_MAX + W_PAIR_SUM + W_ALL_SUM;
    assert_eq(picked.margin, winner - W_REPEATS);
}

/// The same set with a labelled remainder. THIS IS WHERE THE CIRCUIT AND THE REFERENCE PART: the
/// reference weights "amount due" at 8 and picks the 50, and the chain can only carry 3, at which
/// the arithmetic on the 360 still wins. Raising what the chain carries is what closes it; this pins
/// where the boundary currently is rather than pretending it is elsewhere.
#[test]
fn a_labelled_remainder_loses_to_the_sums_at_the_weight_the_chain_carries() {
    let set = list([
        figure(0, 5000, 3, false),
        figure(10, 30000, 0, false),
        figure(20, 6000, 0, false),
        figure(30, 36000, 0, false),
    ]);
    let picked = pick(set, 4, 36000);

    assert_eq(picked.amount, 36000);
    assert_eq(picked.margin, (W_REPEATS + W_IS_MAX + W_PAIR_SUM) - (W_REPEATS + 3 * W_LABEL));
}

/// At a weight the reference actually uses, the label does outrank every arithmetic signal at once.
#[test]
fn a_named_payable_outranks_the_sums_at_the_reference_weight() {
    let set = list([
        figure(0, 5000, 8, false),
        figure(10, 30000, 0, false),
        figure(20, 6000, 0, false),
        figure(30, 36000, 0, false),
    ]);
    assert_eq(pick(set, 4, 36000).amount, 5000);
}

/// A figure the invoice prints twice is one number stated twice. Counting it as two operands would
/// make "subtotal + tax" true of a body where it is false.
#[test]
fn a_repeated_amount_is_one_operand_and_not_two() {
    let set = list([
        figure(0, 18000, 0, false),
        figure(10, 18000, 0, false),
        figure(20, 36000, 0, false),
    ]);
    let picked = pick(set, 3, 36000);

    // Counted twice, 180 + 180 would give the 360 both pair_sum and all_sum and it would win by a
    // distance. It does not win at all: the 180 takes it on two repeats against the 360's is_max.
    assert_eq(picked.amount, 18000);
    assert_eq(picked.margin, 2 * W_REPEATS - (W_REPEATS + W_IS_MAX));
}

#[test]
fn repeats_stop_at_the_cap() {
    let mut given = [NO_CANDIDATE; 6];
    for i in 0..5 {
        given[i] = figure(i * 10, 7500, 0, false);
    }
    given[5] = figure(50, 20000, 0, false);
    let picked = pick(list(given), 6, 20000);

    assert_eq(picked.amount, 7500);
    assert_eq(picked.margin, REPEATS_CAP as i32 * W_REPEATS - (W_REPEATS + W_IS_MAX));
}

/// The same figure repeated is agreement, not ambiguity, so it is not its own rival.
#[test]
fn the_margin_is_taken_against_a_different_amount() {
    let set = list([figure(0, 7500, 1, false), figure(10, 7500, 1, false)]);
    let picked = pick(set, 2, 7500);

    assert_eq(picked.amount, 7500);
    assert_eq(picked.margin, 2 * W_REPEATS + W_LABEL + W_IS_MAX);
}

#[test]
fn emphasis_is_scored() {
    let plain = pick(list([figure(0, 7500, 0, false)]), 1, 7500);
    let bold = pick(list([figure(0, 7500, 0, true)]), 1, 7500);
    assert_eq(bold.margin - plain.margin, W_EMPH);
}

/// An equal score leaves the earlier figure standing, which is the reference's first-wins rule.
#[test]
fn a_tie_goes_to_the_earlier_figure() {
    let set = list([
        figure(0, 7500, 0, false),
        figure(10, 7500, 0, false),
        figure(20, 7500, 0, false),
    ]);
    assert_eq(pick(set, 3, 7500).amount, 7500);
}

#[test(should_fail_with = "candidate list disagrees with the folded maximum")]
fn a_maximum_the_leaves_did_not_fold_is_rejected() {
    let set = list([figure(0, 30000, 0, false), figure(10, 36000, 0, false)]);
    let _ = pick(set, 2, 30000);
}

#[test(should_fail_with = "body carries no currency figure")]
fn an_empty_set_is_rejected() {
    let _ = pick(list([figure(0, 7500, 0, false)]), 0, 7500);
}

/// A bare figure competes like any other and is picked with no currency of its own; the document's
/// one currency is what it settles in.
#[test]
fn a_bare_pick_takes_the_one_document_currency() {
    let mut bare = figure(20, 36000, 0, false);
    bare.currency = 0;
    let picked = pick(list([figure(0, 30000, 0, false), figure(10, 6000, 0, false), bare]), 3, 36000);
    assert_eq(picked.amount, 36000);
    assert_eq(picked.currency, 0);
    assert_eq(settle_currency(picked.currency, MASK_EUR), CUR_EUR);
}

#[test]
fn a_marked_pick_keeps_its_mark_under_another_document_currency() {
    assert_eq(settle_currency(CUR_USD, MASK_EUR), CUR_USD);
    assert_eq(settle_currency(CUR_USD, MASK_EUR | MASK_USD), CUR_USD);
}

#[test(should_fail_with = "bare figure under no single document currency")]
fn a_bare_pick_under_two_currencies_is_refused() {
    let _ = settle_currency(0, MASK_EUR | MASK_GBP);
}

#[test(should_fail_with = "bare figure under no single document currency")]
fn a_bare_pick_under_no_currency_is_refused() {
    let _ = settle_currency(0, 0);
}

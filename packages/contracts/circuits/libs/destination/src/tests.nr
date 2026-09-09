//! The layout pinned against the service, and the uniqueness rule pinned against a body.
//!
//! The two hash vectors are the seam with `pay/payoutAttestation.ts`: a circuit and a service that
//! pack one account into different slots produce two numbers the escrow reports as a proof mismatch
//! and nothing else, so the agreement is asserted rather than assumed.

use crate::{
    DEST_NONE,
    DestState,
    IBAN_MAX_LEN,
    finalize,
    hash::{iban_hash, pack_le, uk_account_hash},
    iban::{country_length, iban_of, mod97},
    merge,
    scan::scan,
};

/// `ibanHash("GB33BUKB20201555555555")` as the service computes it today.
global GB_HASH: Field = 0x0cdb71961b3d82f7c9f928bbdb583c3da1a655c86cf7d6441dbea4d6ca7ff70d;
/// `ibanHash("DE89370400440532013000")`.
global DE_HASH: Field = 0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945;
/// `ukAccountHash({ accountNumber: "12345678", sortCode: "20-00-00" })`.
global UK_HASH: Field = 0x2824983a57f291ba1500a04e02ad191f7d690455a5574336be04ad2e1913f148;

fn packed_iban<let N: u32>(text: str<N>) -> [u8; IBAN_MAX_LEN] {
    let bytes = text.as_bytes();
    let mut out: [u8; IBAN_MAX_LEN] = [0; IBAN_MAX_LEN];
    for i in 0..N {
        out[i] = bytes[i];
    }
    out
}

fn read<let N: u32>(body: str<N>) -> DestState {
    scan::<N, 0, N, 32>(body.as_bytes())
}

// ---------------------------------------------------------------------------------------------
// the layout
// ---------------------------------------------------------------------------------------------

/// The bound, not the value, fixes the field count, so a value and its padded twin pack alike and
/// the length is what separates them.
#[test]
fn the_iban_layout_is_the_services() {
    assert_eq((IBAN_MAX_LEN + 30) / 31, 2);

    let packed = pack_le(packed_iban("GB33BUKB20201555555555"));
    assert_eq(packed[0], 0x3535353535353535353130323032424b554233334247);
    assert_eq(packed[1], 0);
    assert_eq(iban_hash(packed_iban("GB33BUKB20201555555555"), 22), GB_HASH);
    assert_eq(iban_hash(packed_iban("DE89370400440532013000"), 22), DE_HASH);
}

/// A UK pair hashes under its own tag, so a Faster Payments destination can never be read as an
/// IBAN by a payout proof that only knows how to attest one.
#[test]
fn the_uk_layout_is_the_services() {
    let account = pack_le("12345678".as_bytes())[0];
    let sort = pack_le("20-00-00".as_bytes())[0];
    assert_eq(account, 0x3837363534333231);
    assert_eq(sort, 0x30302d30302d3032);
    assert_eq(uk_account_hash(account, sort), UK_HASH);
    assert(UK_HASH != GB_HASH);
}

#[test]
fn the_check_digits_are_the_reference_s() {
    assert_eq(mod97(packed_iban("GB33BUKB20201555555555"), 22), 1);
    assert_eq(mod97(packed_iban("DE89370400440532013000"), 22), 1);
    // One digit moved is one remainder that is not one.
    assert(mod97(packed_iban("GB34BUKB20201555555555"), 22) != 1);
}

#[test]
fn a_country_outside_the_rail_has_no_length() {
    let (known, len) = country_length(71, 66); // "GB"
    assert(known);
    assert_eq(len, 22);
    let (unknown, _) = country_length(88, 88); // "XX"
    assert(!unknown);
}

/// The country's own length is what ends a number written into a line of prose. Without it the
/// longest run whose check digits happen to hold sends money to an account one letter longer.
#[test]
fn the_country_length_ends_the_number() {
    let mut run = packed_iban("GB33BUKB20201555555555Z");
    assert_eq(iban_of(run, 23), GB_HASH);
    run = packed_iban("GB33BUKB2020155555555");
    assert_eq(iban_of(run, 21), 0);
}

// ---------------------------------------------------------------------------------------------
// reading a body
// ---------------------------------------------------------------------------------------------

#[test]
fn an_iban_under_its_label_is_the_destination() {
    let state = read("Please pay\r\nIBAN: GB33BUKB20201555555555\r\nThank you\r\n");
    assert_eq(state.iban, GB_HASH);
    assert(!state.iban_split);
    assert_eq(finalize(state), GB_HASH);
}

/// Written the way a human checks one against a bank statement, and in whichever case the invoice
/// printed it.
#[test]
fn spacing_and_case_do_not_change_the_account() {
    let state = read("Account Number: gb33 bukb 2020 1555 5555 55\r\n");
    assert_eq(finalize(state), GB_HASH);
    let hyphenated = read("iban = GB33-BUKB-2020-1555-5555-55\r\n");
    assert_eq(finalize(hyphenated), GB_HASH);
}

/// The whole security property. A label answered twice with different values is a body that says
/// two things, so it says nothing.
#[test(should_fail_with = "signed body names no unambiguous payout destination")]
fn a_second_different_account_refuses() {
    let state = read(
        "IBAN: GB33BUKB20201555555555\r\nIBAN: DE89370400440532013000\r\n",
    );
    assert(state.iban_split);
    let _ = finalize(state);
}

/// The same account under the same label twice is one answer, not two. An invoice repeats its
/// remittance block in a footer and that must not refuse it.
#[test]
fn the_same_account_twice_is_one_answer() {
    let state = read(
        "IBAN: GB33BUKB20201555555555\r\nBank IBAN: GB33 BUKB 2020 1555 5555 55\r\n",
    );
    assert(!state.iban_split);
    assert_eq(finalize(state), GB_HASH);
}

/// A run that is not an account under a label is not a destination, which is what the check digits
/// buy: a misread refuses instead of paying.
#[test(should_fail_with = "signed body names no unambiguous payout destination")]
fn a_broken_check_digit_is_not_a_destination() {
    let _ = finalize(read("IBAN: GB34BUKB20201555555555\r\n"));
}

#[test(should_fail_with = "signed body names no unambiguous payout destination")]
fn a_label_introducing_nothing_names_nothing() {
    let _ = finalize(read("Our IBAN is printed overleaf. Sort code follows.\r\n"));
}

/// An account named with no label is an account the body merely contains. A quoted reply or an
/// attachment contains anything the sender likes.
#[test(should_fail_with = "signed body names no unambiguous payout destination")]
fn an_unlabelled_account_is_not_named() {
    let _ = finalize(read("Transfer to GB33BUKB20201555555555 by Friday please.\r\n"));
}

// ---------------------------------------------------------------------------------------------
// the UK pair
// ---------------------------------------------------------------------------------------------

#[test]
fn a_uk_pair_is_read_from_its_two_labels() {
    let state = read("Sort code 20-00-00\r\nAccount number 12345678\r\n");
    assert_eq(state.iban, 0);
    assert_eq(finalize(state), UK_HASH);
}

/// Both or neither: a sort code alone routes to a branch and an account number alone means nothing.
#[test(should_fail_with = "signed body names no unambiguous payout destination")]
fn half_a_uk_destination_is_not_a_destination() {
    let state = read("Sort code: 20-00-00\r\n");
    assert(state.sort != 0);
    assert_eq(state.account, 0);
    let _ = finalize(state);
}

/// The IBAN wins when the body prints both, which is the rail's rule: a payout provider's account
/// object takes an IBAN, and the pair belongs on Faster Payments.
#[test]
fn an_iban_outranks_the_pair_it_is_printed_beside() {
    let state = read(
        "IBAN: GB33BUKB20201555555555\r\nSort code: 20-00-00\r\nAccount no: 12345678\r\n",
    );
    assert_eq(finalize(state), GB_HASH);
}

/// Six and seven digit numbers are real; the banks pad them to eight, and so does everything
/// downstream, so the padding keeps one form on the wire.
#[test]
fn a_short_account_number_is_padded_the_way_the_banks_pad_it() {
    let padded = read("Sort code: 20-00-00\r\nAccount number: 345678\r\n");
    let written = read("Sort code: 20-00-00\r\nAccount number: 00345678\r\n");
    assert_eq(finalize(padded), finalize(written));
}

/// A nine digit run is not an account number, and taking its first eight would pay a stranger.
#[test(should_fail_with = "signed body names no unambiguous payout destination")]
fn a_longer_run_is_not_an_account_number() {
    let _ = finalize(read("Sort code: 20-00-00\r\nAccount number: 123456789\r\n"));
}

// ---------------------------------------------------------------------------------------------
// folding
// ---------------------------------------------------------------------------------------------

/// The tree's prover picks the boundaries, and a free move must change nothing. Merging the halves
/// of a body is the whole body's answer, whichever way it was cut.
#[test]
fn the_state_folds_to_the_same_answer_however_the_body_is_split() {
    let whole = read("IBAN: GB33BUKB20201555555555\r\nSort code: 20-00-00\r\n");
    let left = read("IBAN: GB33BUKB20201555555555\r\n");
    let right = read("Sort code: 20-00-00\r\n");
    let folded = merge(left, right);
    assert_eq(folded.iban, whole.iban);
    assert_eq(folded.sort, whole.sort);
    assert_eq(merge(right, left).iban, whole.iban);
    assert_eq(merge(whole, DEST_NONE).iban, whole.iban);
}

/// A disagreement is sticky: it cannot be folded away by a sibling that saw only one of the two.
#[test]
fn a_disagreement_survives_the_fold() {
    let split = read("IBAN: GB33BUKB20201555555555\r\nIBAN: DE89370400440532013000\r\n");
    let clean = read("IBAN: GB33BUKB20201555555555\r\n");
    assert(merge(split, clean).iban_split);
    assert(merge(clean, split).iban_split);
    // Two ranges that each saw one of the two disagree just as loudly.
    let other = read("IBAN: DE89370400440532013000\r\n");
    assert(merge(clean, other).iban_split);
}

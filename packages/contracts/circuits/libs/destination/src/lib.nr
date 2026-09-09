//! Where the invoice says to pay, read out of the bytes its own signature covers.
//!
//! The escrow releases to a deposit address, and a payout proof says that address funds one bank
//! account. That chain is only worth the weakest link in it, and the weakest link was this end: the
//! account came in as a prover-chosen witness, so "the escrow paid the account the invoice named"
//! reduced to "the escrow paid the account the prover named". This crate is what removes the
//! prover from that sentence.
//!
//! # What is proven
//!
//! The destination is read the way `packages/mail-core/src/payout.ts` reads one — under its printed
//! label, validated by its own check digits — and the label is answered ONCE. A body that answers a
//! label twice with different values says two things, so it says nothing: `merge` records the
//! disagreement and `finalize` refuses. That is the whole security property. A destination the body
//! merely contains is not enough, because an attachment or a quoted reply contains anything the
//! sender likes; a destination under a label the body prints exactly once is what a human reading
//! the same page would pay.
//!
//! # Why the state folds
//!
//! `DestState` is per-label `(value, answered twice)`, and merging two of them is associative and
//! idempotent. That is what lets the same code serve the monolithic `zkEmail` circuit, which scans
//! one window, and the recursion tree, where each leaf scans its own chunk and `invoice_claim::fold`
//! merges the results pairwise. The tree needs no chain and no replay for this: order does not
//! matter to a set of size one, and a label seen twice by two different leaves with the same value
//! is not a disagreement.
//!
//! # The seam with the service
//!
//! `pay/payoutAttestation.ts` in invoice-scanner computes the same hashes over the same strings, and
//! the escrow compares the two numbers. Two sides packing one account into different slots produce
//! two numbers and no explanation, so `tests.nr` pins both layouts on worked vectors rather than
//! leaving them to agree by inspection.

pub mod bytes;
pub mod hash;
pub mod iban;
pub mod scan;
mod tests;

/// Longest IBAN the hash covers, and therefore the packed field count under it. ISO 13616 caps an
/// IBAN at 34; widening this moves every hash on both sides of the seam.
pub global IBAN_MAX_LEN: u32 = 34;
pub global IBAN_FIELDS: u32 = (IBAN_MAX_LEN + 30) / 31;

/// A UK destination as it is printed and filed: eight account digits, and a sort code hyphenated
/// `NN-NN-NN`. Both are one field, so both are one packed value.
pub global UK_ACCOUNT_LEN: u32 = 8;
pub global UK_SORT_LEN: u32 = 8;

/// `DestState` flattened. Keep in lockstep with `pack`.
pub global DEST_STATE_FIELDS: u32 = 6;

/// What one range of the signed body says about where to pay.
///
/// Three slots, because that is how many labels name a destination: `payout.ts` reads an IBAN under
/// an IBAN or account label, and a UK pair under a sort-code label and an account-number one. Each
/// slot holds the one value its label was answered with, or zero for none, plus whether it was
/// answered twice with different values.
///
/// A value is stored in the form it is hashed in rather than as bytes: an account is a whole
/// `iban_hash`, and a UK half is its printed string packed little-endian. Both are non-zero for any
/// real value, so zero is free to mean "the body named none", and both are injective, so comparing
/// two of them compares the accounts they came from.
pub struct DestState {
    pub iban: Field,
    pub iban_split: bool,
    pub sort: Field,
    pub sort_split: bool,
    pub account: Field,
    pub account_split: bool,
}

/// A range that named nothing. The state before the body's first byte, and what an empty merge
/// returns.
pub global DEST_NONE: DestState =
    DestState { iban: 0, iban_split: false, sort: 0, sort_split: false, account: 0, account_split: false };

/// The state's public inputs in proof order. MUST match the order Noir flattens the struct, which
/// is declaration order.
pub fn pack(state: DestState) -> [Field; DEST_STATE_FIELDS] {
    [
        state.iban,
        state.iban_split as Field,
        state.sort,
        state.sort_split as Field,
        state.account,
        state.account_split as Field,
    ]
}

pub fn unpack(fields: [Field; DEST_STATE_FIELDS]) -> DestState {
    DestState {
        iban: fields[0],
        iban_split: fields[1] != 0,
        sort: fields[2],
        sort_split: fields[3] != 0,
        account: fields[4],
        account_split: fields[5] != 0,
    }
}

/// Everything two ranges of the body say about the destination, together.
///
/// Associative, commutative and idempotent, which is what a tree needs: the prover picks the
/// boundaries and the shape, and neither may change the verdict. Two ranges naming the same account
/// agree; two naming different ones disagree, and the disagreement is sticky.
pub fn merge(left: DestState, right: DestState) -> DestState {
    let (iban, iban_split) = merge_slot(left.iban, left.iban_split, right.iban, right.iban_split);
    let (sort, sort_split) = merge_slot(left.sort, left.sort_split, right.sort, right.sort_split);
    let (account, account_split) =
        merge_slot(left.account, left.account_split, right.account, right.account_split);
    DestState { iban, iban_split, sort, sort_split, account, account_split }
}

fn merge_slot(a: Field, a_split: bool, b: Field, b_split: bool) -> (Field, bool) {
    let both = (a != 0) & (b != 0);
    let value = if a != 0 { a } else { b };
    (value, a_split | b_split | (both & (a != b)))
}

/// Absorb one reading of one label into a slot.
pub fn absorb(state: DestState, reading: DestState) -> DestState {
    merge(state, reading)
}

/// Reduce a finished scan to the one field the escrow holds a payout proof against.
///
/// The IBAN wins when the body named one, which is `completePayout`'s rule and the rail's: a payout
/// provider's account object takes an IBAN, and a UK pair belongs on Faster Payments, which is a
/// different filing. A slot answered twice is treated as unanswered, so an ambiguous IBAN falls
/// through to the pair exactly as `payoutInBody` does.
///
/// A UK pair hashes under its own domain tag, so it can never be read as an IBAN. The escrow will
/// find no payout proof matching one until a Faster Payments attestation exists, which is the
/// honest outcome: the invoice is still proven, and the last hop is still unproven.
pub fn finalize(state: DestState) -> Field {
    let iban_ok = (state.iban != 0) & !state.iban_split;
    // Both or neither. A sort code alone routes to a branch and an account number alone means
    // nothing, so half a destination is not a destination.
    let uk_ok = (state.sort != 0)
        & !state.sort_split
        & (state.account != 0)
        & !state.account_split;

    assert(iban_ok | uk_ok, "signed body names no unambiguous payout destination");

    if iban_ok {
        state.iban
    } else {
        hash::uk_account_hash(state.account, state.sort)
    }
}

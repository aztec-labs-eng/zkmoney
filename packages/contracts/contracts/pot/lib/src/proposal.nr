use crate::{DOM_SEP__POT_PROPOSAL, MAX_MEMBERS, MAX_PAYMENTS};
use aztec::protocol::{
    address::AztecAddress,
    hash::poseidon2_hash_with_separator,
    traits::{Deserialize, Serialize, ToField},
};

/// One member's balance change: `new = old + credit - debit`.
#[derive(Deserialize, Eq, Serialize)]
pub struct Change {
    pub account: AztecAddress,
    pub credit: u128,
    pub debit: u128,
}

/// A payment to an outsider, funded by the debits.
#[derive(Deserialize, Eq, Serialize)]
pub struct Payment {
    pub recipient: AztecAddress,
    pub amount: u128,
}

/// Moves balance between members, pays outsiders from it, or closes the pot. Changes are deltas,
/// so a contribution that lands between approval and run leaves it valid.
#[derive(Deserialize, Eq, Serialize)]
pub struct Proposal {
    /// A new salt is a new proposal.
    pub salt: Field,
    /// No run lands from this unix time.
    pub valid_until: u64,
    pub close: bool,
    /// By strictly increasing account, zero-padded.
    pub changes: [Change; MAX_MEMBERS],
    pub payments: [Payment; MAX_PAYMENTS],
}

global PROPOSAL_FIELDS: u32 = 3 + 3 * MAX_MEMBERS + 2 * MAX_PAYMENTS;

impl Proposal {
    /// Hashes the accounts, then the credits, then the debits, then the recipients and amounts.
    pub fn hash(self) -> Field {
        let mut fields = [0; PROPOSAL_FIELDS];
        fields[0] = self.salt;
        fields[1] = self.valid_until as Field;
        fields[2] = self.close as Field;
        for i in 0..MAX_MEMBERS {
            let change = self.changes[i];
            fields[3 + i] = change.account.to_field();
            fields[3 + MAX_MEMBERS + i] = change.credit as Field;
            fields[3 + 2 * MAX_MEMBERS + i] = change.debit as Field;
        }
        for i in 0..MAX_PAYMENTS {
            let payment = self.payments[i];
            fields[3 + 3 * MAX_MEMBERS + i] = payment.recipient.to_field();
            fields[3 + 3 * MAX_MEMBERS + MAX_PAYMENTS + i] = payment.amount as Field;
        }
        poseidon2_hash_with_separator(fields, DOM_SEP__POT_PROPOSAL)
    }
}

/// A proposal never creates or destroys balance, lists each changed member once, padding last,
/// and pairs each payment's recipient with its amount. A payment to `pot` itself would strand the
/// debited funds in no balance. Sums are fields, so no input overflows them.
pub fn check_proposal(proposal: Proposal, pot: AztecAddress) {
    let mut credited: Field = 0;
    let mut debited: Field = 0;
    for i in 0..MAX_MEMBERS {
        let change = proposal.changes[i];
        if change.account.is_zero() {
            assert((change.credit == 0) & (change.debit == 0), "padding carries no change");
        }
        if i + 1 < MAX_MEMBERS {
            let next = proposal.changes[i + 1].account;
            if !next.is_zero() {
                assert(!change.account.is_zero(), "changes come before padding");
                assert(
                    change.account.to_field().lt(next.to_field()),
                    "changed accounts must be strictly increasing",
                );
            }
        }
        credited += change.credit as Field;
        debited += change.debit as Field;
    }

    let mut paid: Field = 0;
    for i in 0..MAX_PAYMENTS {
        let payment = proposal.payments[i];
        assert(
            payment.recipient.is_zero() == (payment.amount == 0),
            "a payment needs a recipient and an amount",
        );
        assert(payment.recipient != pot, "the pot cannot pay itself");
        paid += payment.amount as Field;
    }

    assert(debited == credited + paid, "proposal must preserve the sum of balances");
}

mod test {
    use crate::{DOM_SEP__POT_PROPOSAL, MAX_MEMBERS};
    use super::{check_proposal, Proposal};
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    global POT: AztecAddress = AztecAddress { inner: 0x907 };

    fn addr(n: Field) -> AztecAddress {
        AztecAddress::from_field(n)
    }

    fn empty(close: bool) -> Proposal {
        Proposal {
            salt: 1,
            valid_until: 1_800_000_000,
            close,
            changes: std::mem::zeroed(),
            payments: std::mem::zeroed(),
        }
    }

    // A +25, B -5, C -20, close.
    fn settlement() -> Proposal {
        let mut p = empty(true);
        p.changes[0].account = addr(0xa);
        p.changes[1].account = addr(0xb);
        p.changes[2].account = addr(0xc);
        p.changes[0].credit = 25;
        p.changes[1].debit = 5;
        p.changes[2].debit = 20;
        p
    }

    #[test]
    fn separator_spells_its_name() {
        assert_eq(DOM_SEP__POT_PROPOSAL, 0x504f5450);
    }

    #[test]
    fn accepts_a_settlement() {
        check_proposal(settlement(), POT);
    }

    #[test]
    fn accepts_refund_everyone() {
        check_proposal(empty(true), POT);
    }

    #[test]
    fn accepts_a_payment_from_debits() {
        let mut p = empty(false);
        p.changes[0].account = addr(0xa);
        p.changes[1].account = addr(0xb);
        p.changes[0].debit = 15;
        p.changes[1].debit = 15;
        p.payments[1].recipient = addr(0xba5);
        p.payments[1].amount = 30;
        check_proposal(p, POT);
    }

    #[test]
    fn accepts_sixteen_changes() {
        let mut p = empty(true);
        for i in 0..MAX_MEMBERS {
            p.changes[i].account = addr(0x10 + i as Field);
            if i == 0 {
                p.changes[i].credit = 15;
            } else {
                p.changes[i].debit = 1;
            }
        }
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "proposal must preserve the sum of balances")]
    fn rejects_created_balance() {
        let mut p = settlement();
        p.changes[2].debit = 0;
        p.changes[2].account = AztecAddress::zero();
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "proposal must preserve the sum of balances")]
    fn rejects_a_payment_without_matching_debits() {
        let mut p = empty(false);
        p.changes[0].account = addr(0xa);
        p.changes[0].debit = 20;
        p.payments[0].recipient = addr(0xba5);
        p.payments[0].amount = 30;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "changed accounts must be strictly increasing")]
    fn rejects_unordered_accounts() {
        let mut p = settlement();
        p.changes[0].account = addr(0xb);
        p.changes[1].account = addr(0xa);
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "changed accounts must be strictly increasing")]
    fn rejects_a_repeated_account() {
        let mut p = settlement();
        p.changes[1].account = addr(0xa);
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "changes come before padding")]
    fn rejects_a_gap() {
        let mut p = settlement();
        p.changes[1].account = AztecAddress::zero();
        p.changes[1].debit = 0;
        p.changes[0].credit = 20;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "padding carries no change")]
    fn rejects_a_change_in_padding() {
        let mut p = settlement();
        p.changes[5].credit = 1;
        p.changes[0].credit = 24;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "a payment needs a recipient and an amount")]
    fn rejects_a_payment_without_recipient() {
        let mut p = empty(false);
        p.changes[0].account = addr(0xa);
        p.changes[0].debit = 30;
        p.payments[0].amount = 30;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "the pot cannot pay itself")]
    fn rejects_a_payment_to_the_pot() {
        let mut p = empty(false);
        p.changes[0].account = addr(0xa);
        p.changes[0].debit = 30;
        p.payments[0].recipient = POT;
        p.payments[0].amount = 30;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "a payment needs a recipient and an amount")]
    fn rejects_a_recipient_without_amount() {
        let mut p = empty(false);
        p.payments[0].recipient = addr(0xba5);
        check_proposal(p, POT);
    }

    #[test]
    fn hash_binds_every_field() {
        let base = settlement().hash();
        let mut p = settlement();
        p.salt = 2;
        assert(p.hash() != base);
        p = settlement();
        p.valid_until += 1;
        assert(p.hash() != base);
        p = settlement();
        p.close = false;
        assert(p.hash() != base);
        p = settlement();
        p.changes[0].credit = 24;
        p.changes[2].debit = 19;
        assert(p.hash() != base);
        p = settlement();
        p.payments[0].recipient = addr(0xba5);
        assert(p.hash() != base);
        p = settlement();
        p.payments[1].amount = 1;
        assert(p.hash() != base);
    }

    // The sdk's pot hashing pins the same vector.
    #[test]
    fn hash_vector() {
        let mut p = settlement();
        p.payments[0].recipient = addr(0xba5);
        p.payments[0].amount = 7;
        p.changes[0].debit = 7;
        assert_eq(p.hash(), 0x1e075b317c6dfdbb42388844f482992a100e661dd7e074a03fd9d77e14092b6d);
    }
}

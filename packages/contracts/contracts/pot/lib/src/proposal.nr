use crate::{DOM_SEP__POT_PROPOSAL, MAX_MEMBERS, MAX_PAYMENTS};
use aztec::protocol::{
    address::AztecAddress,
    hash::poseidon2_hash_with_separator,
    traits::{Deserialize, Serialize, ToField},
};

/// Moves balance between members, pays outsiders from it, or closes the pot. Changes are deltas,
/// so a contribution that lands between approval and run leaves it valid.
#[derive(Deserialize, Eq, Serialize)]
pub struct Proposal {
    /// A new salt is a new proposal.
    pub salt: Field,
    /// No run lands from this unix time.
    pub valid_until: u64,
    pub close: bool,
    /// Members whose balance changes, strictly increasing, zero-padded.
    pub accounts: [AztecAddress; MAX_MEMBERS],
    pub credits: [u128; MAX_MEMBERS],
    pub debits: [u128; MAX_MEMBERS],
    pub recipients: [AztecAddress; MAX_PAYMENTS],
    pub amounts: [u128; MAX_PAYMENTS],
}

global PROPOSAL_FIELDS: u32 = 3 + 3 * MAX_MEMBERS + 2 * MAX_PAYMENTS;

impl Proposal {
    pub fn hash(self) -> Field {
        let mut fields = [0; PROPOSAL_FIELDS];
        fields[0] = self.salt;
        fields[1] = self.valid_until as Field;
        fields[2] = self.close as Field;
        for i in 0..MAX_MEMBERS {
            fields[3 + i] = self.accounts[i].to_field();
            fields[3 + MAX_MEMBERS + i] = self.credits[i] as Field;
            fields[3 + 2 * MAX_MEMBERS + i] = self.debits[i] as Field;
        }
        for i in 0..MAX_PAYMENTS {
            fields[3 + 3 * MAX_MEMBERS + i] = self.recipients[i].to_field();
            fields[3 + 3 * MAX_MEMBERS + MAX_PAYMENTS + i] = self.amounts[i] as Field;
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
        let account = proposal.accounts[i];
        if account.is_zero() {
            assert(
                (proposal.credits[i] == 0) & (proposal.debits[i] == 0),
                "padding carries no change",
            );
        }
        if i + 1 < MAX_MEMBERS {
            let next = proposal.accounts[i + 1];
            if !next.is_zero() {
                assert(!account.is_zero(), "changes come before padding");
                assert(
                    account.to_field().lt(next.to_field()),
                    "changed accounts must be strictly increasing",
                );
            }
        }
        credited += proposal.credits[i] as Field;
        debited += proposal.debits[i] as Field;
    }

    let mut paid: Field = 0;
    for i in 0..MAX_PAYMENTS {
        assert(
            proposal.recipients[i].is_zero() == (proposal.amounts[i] == 0),
            "a payment needs a recipient and an amount",
        );
        assert(proposal.recipients[i] != pot, "the pot cannot pay itself");
        paid += proposal.amounts[i] as Field;
    }

    assert(debited == credited + paid, "proposal must preserve the sum of balances");
}

mod test {
    use crate::{DOM_SEP__POT_PROPOSAL, MAX_MEMBERS, MAX_PAYMENTS};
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
            accounts: [AztecAddress::zero(); MAX_MEMBERS],
            credits: [0; MAX_MEMBERS],
            debits: [0; MAX_MEMBERS],
            recipients: [AztecAddress::zero(); MAX_PAYMENTS],
            amounts: [0; MAX_PAYMENTS],
        }
    }

    // A +25, B -5, C -20, close.
    fn settlement() -> Proposal {
        let mut p = empty(true);
        p.accounts[0] = addr(0xa);
        p.accounts[1] = addr(0xb);
        p.accounts[2] = addr(0xc);
        p.credits[0] = 25;
        p.debits[1] = 5;
        p.debits[2] = 20;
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
        p.accounts[0] = addr(0xa);
        p.accounts[1] = addr(0xb);
        p.debits[0] = 15;
        p.debits[1] = 15;
        p.recipients[1] = addr(0xba5);
        p.amounts[1] = 30;
        check_proposal(p, POT);
    }

    #[test]
    fn accepts_sixteen_changes() {
        let mut p = empty(true);
        for i in 0..MAX_MEMBERS {
            p.accounts[i] = addr(0x10 + i as Field);
            if i == 0 {
                p.credits[i] = 15;
            } else {
                p.debits[i] = 1;
            }
        }
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "proposal must preserve the sum of balances")]
    fn rejects_created_balance() {
        let mut p = settlement();
        p.debits[2] = 0;
        p.accounts[2] = AztecAddress::zero();
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "proposal must preserve the sum of balances")]
    fn rejects_a_payment_without_matching_debits() {
        let mut p = empty(false);
        p.accounts[0] = addr(0xa);
        p.debits[0] = 20;
        p.recipients[0] = addr(0xba5);
        p.amounts[0] = 30;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "changed accounts must be strictly increasing")]
    fn rejects_unordered_accounts() {
        let mut p = settlement();
        p.accounts[0] = addr(0xb);
        p.accounts[1] = addr(0xa);
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "changed accounts must be strictly increasing")]
    fn rejects_a_repeated_account() {
        let mut p = settlement();
        p.accounts[1] = addr(0xa);
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "changes come before padding")]
    fn rejects_a_gap() {
        let mut p = settlement();
        p.accounts[1] = AztecAddress::zero();
        p.debits[1] = 0;
        p.credits[0] = 20;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "padding carries no change")]
    fn rejects_a_change_in_padding() {
        let mut p = settlement();
        p.credits[5] = 1;
        p.credits[0] = 24;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "a payment needs a recipient and an amount")]
    fn rejects_a_payment_without_recipient() {
        let mut p = empty(false);
        p.accounts[0] = addr(0xa);
        p.debits[0] = 30;
        p.amounts[0] = 30;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "the pot cannot pay itself")]
    fn rejects_a_payment_to_the_pot() {
        let mut p = empty(false);
        p.accounts[0] = addr(0xa);
        p.debits[0] = 30;
        p.recipients[0] = POT;
        p.amounts[0] = 30;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "a payment needs a recipient and an amount")]
    fn rejects_a_recipient_without_amount() {
        let mut p = empty(false);
        p.recipients[0] = addr(0xba5);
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
        p.credits[0] = 24;
        p.debits[2] = 19;
        assert(p.hash() != base);
        p = settlement();
        p.recipients[0] = addr(0xba5);
        assert(p.hash() != base);
        p = settlement();
        p.amounts[1] = 1;
        assert(p.hash() != base);
    }

    // The sdk's pot hashing pins the same vector.
    #[test]
    fn hash_vector() {
        let mut p = settlement();
        p.recipients[0] = addr(0xba5);
        p.amounts[0] = 7;
        p.debits[0] = 7;
        assert_eq(p.hash(), 0x1e075b317c6dfdbb42388844f482992a100e661dd7e074a03fd9d77e14092b6d);
    }
}

use crate::{DOM_SEP__POT_PROPOSAL, MAX_PAYMENTS};
use aztec::protocol::{
    address::AztecAddress,
    hash::poseidon2_hash_with_separator,
    traits::{Deserialize, Serialize},
};

/// A payment out of the pot as a whole. No member's shares change, so every refund shrinks in
/// proportion.
#[derive(Deserialize, Eq, Serialize)]
pub struct Payment {
    pub recipient: AztecAddress,
    pub amount: u128,
}

/// Pays from the pot, closes it, or both.
#[derive(Deserialize, Eq, Serialize)]
pub struct Proposal {
    /// A new salt is a new proposal.
    pub salt: Field,
    /// No run lands from this unix time.
    pub valid_until: u64,
    pub close: bool,
    pub payments: [Payment; MAX_PAYMENTS],
}

impl Proposal {
    pub fn hash(self) -> Field {
        poseidon2_hash_with_separator(self.serialize(), DOM_SEP__POT_PROPOSAL)
    }
}

/// Pairs each payment's recipient with its amount, and returns their sum. A payment to `pot`
/// itself would strand the paid amount outside the balance.
pub fn check_proposal(proposal: Proposal, pot: AztecAddress) -> u128 {
    let mut paid: u128 = 0;
    for i in 0..MAX_PAYMENTS {
        let payment = proposal.payments[i];
        assert(
            payment.recipient.is_zero() == (payment.amount == 0),
            "a payment needs a recipient and an amount",
        );
        assert(payment.recipient != pot, "the pot cannot pay itself");
        paid += payment.amount;
    }
    paid
}

mod test {
    use crate::DOM_SEP__POT_PROPOSAL;
    use super::{check_proposal, Proposal};
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    global POT: AztecAddress = AztecAddress { inner: 0x907 };

    fn addr(n: Field) -> AztecAddress {
        AztecAddress::from_field(n)
    }

    fn empty(close: bool) -> Proposal {
        Proposal { salt: 1, valid_until: 1_800_000_000, close, payments: std::mem::zeroed() }
    }

    // Pay 0xba5 7 and close.
    fn pay_and_close() -> Proposal {
        let mut p = empty(true);
        p.payments[0].recipient = addr(0xba5);
        p.payments[0].amount = 7;
        p
    }

    #[test]
    fn separator_spells_its_name() {
        assert_eq(DOM_SEP__POT_PROPOSAL, 0x504f5450);
    }

    #[test]
    fn refund_everyone_pays_nothing() {
        assert_eq(check_proposal(empty(true), POT), 0);
    }

    #[test]
    fn sums_the_payments() {
        let mut p = pay_and_close();
        p.payments[1].recipient = addr(0xa);
        p.payments[1].amount = 30;
        assert_eq(check_proposal(p, POT), 37);
    }

    #[test(should_fail_with = "a payment needs a recipient and an amount")]
    fn rejects_a_payment_without_recipient() {
        let mut p = empty(false);
        p.payments[0].amount = 30;
        let _ = check_proposal(p, POT);
    }

    #[test(should_fail_with = "a payment needs a recipient and an amount")]
    fn rejects_a_recipient_without_amount() {
        let mut p = empty(false);
        p.payments[0].recipient = addr(0xba5);
        let _ = check_proposal(p, POT);
    }

    #[test(should_fail_with = "the pot cannot pay itself")]
    fn rejects_a_payment_to_the_pot() {
        let mut p = empty(false);
        p.payments[0].recipient = POT;
        p.payments[0].amount = 30;
        let _ = check_proposal(p, POT);
    }

    #[test]
    fn hash_binds_every_field() {
        let base = pay_and_close().hash();
        let mut p = pay_and_close();
        p.salt = 2;
        assert(p.hash() != base);
        p = pay_and_close();
        p.valid_until += 1;
        assert(p.hash() != base);
        p = pay_and_close();
        p.close = false;
        assert(p.hash() != base);
        p = pay_and_close();
        p.payments[0].recipient = addr(0xba6);
        assert(p.hash() != base);
        p = pay_and_close();
        p.payments[0].amount = 8;
        assert(p.hash() != base);
        p = pay_and_close();
        p.payments[1] = p.payments[0];
        p.payments[0] = std::mem::zeroed();
        assert(p.hash() != base);
    }

    // The sdk's pot hashing pins the same vector.
    #[test]
    fn hash_vector() {
        assert_eq(
            pay_and_close().hash(),
            0x28b328474ae5d1f53324f9dddabec2905f89b7fc6ddecb224920b5ea18ff4a1a,
        );
    }
}

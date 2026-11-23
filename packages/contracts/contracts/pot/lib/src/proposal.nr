use crate::DOM_SEP__POT_PROPOSAL;
use aztec::protocol::{
    address::AztecAddress,
    hash::poseidon2_hash_with_separator,
    traits::{Deserialize, Serialize},
};

/// The fields of a proposal's label.
pub global LABEL_LEN: u32 = 2;

/// A payment out of the pot as a whole. No member's shares change, so every refund shrinks in
/// proportion.
#[derive(Deserialize, Eq, Serialize)]
pub struct Proposal {
    /// A new salt is a new proposal.
    pub salt: Field,
    /// No run lands from this unix time.
    pub valid_until: u64,
    pub recipient: AztecAddress,
    pub amount: u128,
    /// What the payment is for: UTF-8, 31 bytes to a field, zero-padded at the end. The pot never
    /// reads it; hashed with the rest, so an approval covers it.
    pub label: [Field; LABEL_LEN],
}

impl Proposal {
    pub fn hash(self) -> Field {
        poseidon2_hash_with_separator(self.serialize(), DOM_SEP__POT_PROPOSAL)
    }
}

/// A payment to `pot` itself would strand the paid amount outside the balance.
pub fn check_proposal(proposal: Proposal, pot: AztecAddress) {
    assert(
        !proposal.recipient.is_zero() & (proposal.amount > 0),
        "a payment needs a recipient and an amount",
    );
    assert(proposal.recipient != pot, "the pot cannot pay itself");
}

mod test {
    use crate::DOM_SEP__POT_PROPOSAL;
    use super::{check_proposal, Proposal};
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    global POT: AztecAddress = AztecAddress { inner: 0x907 };

    // Pay 0xba5 7 for "Dinner at Luigi's on Friday night".
    fn pay_7() -> Proposal {
        Proposal {
            salt: 1,
            valid_until: 1_800_000_000,
            recipient: AztecAddress::from_field(0xba5),
            amount: 7,
            label: [
                0x44696e6e6572206174204c756967692773206f6e20467269646179206e6967,
                0x68740000000000000000000000000000000000000000000000000000000000,
            ],
        }
    }

    #[test]
    fn separator_spells_its_name() {
        assert_eq(DOM_SEP__POT_PROPOSAL, 0x504f5450);
    }

    #[test]
    fn accepts_a_payment() {
        check_proposal(pay_7(), POT);
    }

    #[test(should_fail_with = "a payment needs a recipient and an amount")]
    fn rejects_a_payment_without_recipient() {
        let mut p = pay_7();
        p.recipient = AztecAddress::zero();
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "a payment needs a recipient and an amount")]
    fn rejects_a_payment_without_amount() {
        let mut p = pay_7();
        p.amount = 0;
        check_proposal(p, POT);
    }

    #[test(should_fail_with = "the pot cannot pay itself")]
    fn rejects_a_payment_to_the_pot() {
        let mut p = pay_7();
        p.recipient = POT;
        check_proposal(p, POT);
    }

    // The sdk's pot hashing pins the same vector.
    #[test]
    fn hash_vector() {
        assert_eq(
            pay_7().hash(),
            0x2c740a2adaaf9c2b240e69a71f4e9207339a0f5c3857d32a625ab91d880696b7,
        );
    }
}

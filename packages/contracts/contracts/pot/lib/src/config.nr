use crate::{DOM_SEP__POT_LINK, MAX_MEMBERS, shares::MAX_MEMBER_SHARES};
use aztec::{
    macros::notes::note,
    protocol::{
        address::AztecAddress,
        hash::poseidon2_hash_with_separator,
        traits::{Deserialize, Packable, Serialize},
    },
};

/// The pot's terms.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct PotConfig {
    pub token: AztecAddress,
    /// The token's `max_note_amount`, the most one transfer moves. Caps each member's shares, so
    /// one transfer refunds them.
    // TODO(benesjan): read it from the token's `get_tx_amount_cap`:
    // https://linear.app/aztec-labs/issue/OX-2425
    pub transfer_cap: u128,
    pub min_contribution: u128,
    pub threshold: u8,
    /// One per invite.
    pub max_members: u8,
    /// From this unix time the pot only refunds. Should be set far enough before the network is
    /// migrated for every member to take their refund.
    pub expires_at: u64,
}

/// An invite's invitee: only the holder of its link knows the secret.
pub fn compute_link_invitee(invite_secret: Field) -> Field {
    poseidon2_hash_with_separator([invite_secret], DOM_SEP__POT_LINK)
}

/// The rules `open` checks once. The expiry's check against the anchor block is the contract's.
pub fn check_config(config: PotConfig, invites: [Field; MAX_MEMBERS]) {
    assert(!config.token.is_zero(), "token required");
    assert(config.transfer_cap > 0, "transfer cap required");
    assert(config.transfer_cap <= MAX_MEMBER_SHARES, "transfer cap above the share cap");
    assert(config.min_contribution > 0, "minimum contribution required");
    assert(
        config.min_contribution <= config.transfer_cap,
        "minimum contribution above the transfer cap",
    );
    assert(config.threshold >= 2, "threshold must be at least two");
    assert(config.threshold <= config.max_members, "threshold above the member cap");
    assert(config.max_members as u32 <= MAX_MEMBERS, "member cap above 8");

    let count = config.max_members as u32;
    for i in 0..MAX_MEMBERS {
        if i < count {
            assert(invites[i] != 0, "missing invite");
            for j in 0..i {
                assert(invites[j] != invites[i], "repeated invite");
            }
        } else {
            assert(invites[i] == 0, "invite past the member cap");
        }
    }
}

mod test {
    use crate::{DOM_SEP__POT_LINK, MAX_MEMBERS, shares::MAX_MEMBER_SHARES};
    use super::{check_config, compute_link_invitee, PotConfig};
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    fn invites(count: u32) -> [Field; MAX_MEMBERS] {
        let mut invites = [0; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if i < count {
                invites[i] = 0x100 + i as Field;
            }
        }
        invites
    }

    fn config(threshold: u8, max_members: u8) -> PotConfig {
        PotConfig {
            token: AztecAddress::from_field(0x70c),
            transfer_cap: 1000,
            min_contribution: 20,
            threshold,
            max_members,
            expires_at: 1_800_000_000,
        }
    }

    #[test]
    fn separator_spells_its_name() {
        assert_eq(DOM_SEP__POT_LINK, 0x504f544c);
    }

    #[test]
    fn accepts_two_of_five() {
        check_config(config(2, 5), invites(5));
    }

    #[test]
    fn accepts_eight_of_eight() {
        check_config(config(8, 8), invites(8));
    }

    #[test(should_fail_with = "threshold must be at least two")]
    fn rejects_threshold_one() {
        check_config(config(1, 5), invites(5));
    }

    #[test(should_fail_with = "threshold above the member cap")]
    fn rejects_threshold_above_cap() {
        check_config(config(6, 5), invites(5));
    }

    #[test(should_fail_with = "member cap above 8")]
    fn rejects_cap_above_eight() {
        check_config(config(2, 9), invites(8));
    }

    #[test(should_fail_with = "minimum contribution required")]
    fn rejects_zero_minimum() {
        let mut c = config(2, 5);
        c.min_contribution = 0;
        check_config(c, invites(5));
    }

    #[test(should_fail_with = "token required")]
    fn rejects_zero_token() {
        let mut c = config(2, 5);
        c.token = AztecAddress::zero();
        check_config(c, invites(5));
    }

    // Nobody could join.
    #[test(should_fail_with = "transfer cap required")]
    fn rejects_zero_transfer_cap() {
        let mut c = config(2, 5);
        c.transfer_cap = 0;
        check_config(c, invites(5));
    }

    #[test]
    fn accepts_a_minimum_of_the_transfer_cap() {
        let mut c = config(2, 5);
        c.min_contribution = c.transfer_cap;
        check_config(c, invites(5));
    }

    // Nobody could join.
    #[test(should_fail_with = "minimum contribution above the transfer cap")]
    fn rejects_a_minimum_above_the_transfer_cap() {
        let mut c = config(2, 5);
        c.min_contribution = c.transfer_cap + 1;
        check_config(c, invites(5));
    }

    #[test]
    fn accepts_the_share_cap_as_transfer_cap() {
        let mut c = config(2, 5);
        c.transfer_cap = MAX_MEMBER_SHARES;
        check_config(c, invites(5));
    }

    #[test(should_fail_with = "transfer cap above the share cap")]
    fn rejects_a_transfer_cap_above_the_share_cap() {
        let mut c = config(2, 5);
        c.transfer_cap = MAX_MEMBER_SHARES + 1;
        check_config(c, invites(5));
    }

    #[test(should_fail_with = "missing invite")]
    fn rejects_too_few_invites() {
        check_config(config(2, 5), invites(4));
    }

    #[test(should_fail_with = "invite past the member cap")]
    fn rejects_too_many_invites() {
        check_config(config(2, 5), invites(6));
    }

    #[test(should_fail_with = "repeated invite")]
    fn rejects_a_repeated_invite() {
        let mut invites = invites(5);
        invites[3] = invites[1];
        check_config(config(2, 5), invites);
    }

    // The sdk's pot hashing pins the same vector.
    #[test]
    fn link_vector() {
        assert_eq(
            compute_link_invitee(7),
            0x0ce32087dbbe408032f015ec587f6b0b5c858138537c09dc3152ca367a0ce6b0,
        );
    }
}

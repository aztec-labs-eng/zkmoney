use crate::{DOM_SEP__POT_INVITES, DOM_SEP__POT_LINK, MAX_INVITES, MAX_MEMBERS};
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
    pub creator: AztecAddress,
    pub token: AztecAddress,
    pub min_contribution: u128,
    pub threshold: u8,
    /// The creator plus one per invite.
    pub max_members: u8,
    /// From this unix time the pot only refunds. Every pot expires, so its funds are out before
    /// the network is migrated.
    pub expires_at: u64,
    pub invites_hash: Field,
}

/// Over the invitees, each a `compute_link_invitee`, zero-padded.
pub fn compute_invites_hash(invites: [Field; MAX_INVITES]) -> Field {
    poseidon2_hash_with_separator(invites, DOM_SEP__POT_INVITES)
}

/// An invite's invitee: only the holder of its link knows the secret.
pub fn compute_link_invitee(invite_secret: Field) -> Field {
    poseidon2_hash_with_separator([invite_secret], DOM_SEP__POT_LINK)
}

/// The rules `open` checks once. The expiry's check against the anchor block is the contract's.
pub fn check_config(config: PotConfig, invites: [Field; MAX_INVITES]) {
    assert(!config.creator.is_zero(), "creator required");
    assert(!config.token.is_zero(), "token required");
    assert(config.min_contribution > 0, "minimum contribution required");
    assert(config.threshold >= 2, "threshold must be at least two");
    assert(config.threshold <= config.max_members, "threshold above the member cap");
    assert(config.max_members as u32 <= MAX_MEMBERS, "member cap above 11");

    let count = config.max_members as u32 - 1;
    for i in 0..MAX_INVITES {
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
    use crate::{DOM_SEP__POT_INVITES, DOM_SEP__POT_LINK, MAX_INVITES};
    use super::{check_config, compute_invites_hash, compute_link_invitee, PotConfig};
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    fn invites(count: u32) -> [Field; MAX_INVITES] {
        let mut invites = [0; MAX_INVITES];
        for i in 0..MAX_INVITES {
            if i < count {
                invites[i] = 0x100 + i as Field;
            }
        }
        invites
    }

    fn config(threshold: u8, max_members: u8) -> PotConfig {
        PotConfig {
            creator: AztecAddress::from_field(0xa11ce),
            token: AztecAddress::from_field(0x70c),
            min_contribution: 20,
            threshold,
            max_members,
            expires_at: 1_800_000_000,
            invites_hash: compute_invites_hash(invites(max_members as u32 - 1)),
        }
    }

    #[test]
    fn separators_spell_their_names() {
        assert_eq(DOM_SEP__POT_INVITES, 0x504f5449);
        assert_eq(DOM_SEP__POT_LINK, 0x504f544c);
    }

    #[test]
    fn accepts_two_of_five() {
        check_config(config(2, 5), invites(4));
    }

    #[test]
    fn accepts_eleven_of_eleven() {
        check_config(config(11, 11), invites(10));
    }

    #[test(should_fail_with = "threshold must be at least two")]
    fn rejects_threshold_one() {
        check_config(config(1, 5), invites(4));
    }

    #[test(should_fail_with = "threshold above the member cap")]
    fn rejects_threshold_above_cap() {
        check_config(config(6, 5), invites(4));
    }

    #[test(should_fail_with = "member cap above 11")]
    fn rejects_cap_above_eleven() {
        check_config(config(2, 12), invites(10));
    }

    #[test(should_fail_with = "minimum contribution required")]
    fn rejects_zero_minimum() {
        let mut c = config(2, 5);
        c.min_contribution = 0;
        check_config(c, invites(4));
    }

    #[test(should_fail_with = "token required")]
    fn rejects_zero_token() {
        let mut c = config(2, 5);
        c.token = AztecAddress::zero();
        check_config(c, invites(4));
    }

    #[test(should_fail_with = "missing invite")]
    fn rejects_too_few_invites() {
        check_config(config(2, 5), invites(3));
    }

    #[test(should_fail_with = "invite past the member cap")]
    fn rejects_too_many_invites() {
        check_config(config(2, 5), invites(5));
    }

    #[test(should_fail_with = "repeated invite")]
    fn rejects_a_repeated_invite() {
        let mut invites = invites(4);
        invites[3] = invites[1];
        check_config(config(2, 5), invites);
    }

    // The sdk's pot hashing pins the same vectors.
    #[test]
    fn hash_vectors() {
        assert_eq(
            compute_invites_hash(invites(4)),
            0x19cee9273aec75b3f3234e665de5c338b93e353f822d25eb1859a07a5f79f832,
        );
        assert_eq(
            compute_link_invitee(7),
            0x0ce32087dbbe408032f015ec587f6b0b5c858138537c09dc3152ca367a0ce6b0,
        );
    }
}

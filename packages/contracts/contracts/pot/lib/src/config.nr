use crate::{DOM_SEP__POT_CONFIG, DOM_SEP__POT_INVITES, DOM_SEP__POT_LINK, MAX_INVITES, MAX_MEMBERS};
use aztec::{
    macros::notes::note,
    protocol::{
        address::AztecAddress,
        hash::poseidon2_hash_with_separator,
        traits::{Deserialize, Packable, Serialize, ToField},
    },
};

/// The pot's terms. Its hash is the instance's `immutables_hash`, so the address commits to it.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct PotConfig {
    pub creator: AztecAddress,
    pub token: AztecAddress,
    pub min_contribution: u128,
    pub threshold: u8,
    /// The creator plus one per invite.
    pub max_members: u8,
    /// From this unix time only withdrawals land.
    pub refund_at: u64,
    pub invites_hash: Field,
}

impl PotConfig {
    pub fn hash(self) -> Field {
        poseidon2_hash_with_separator(
            [
                self.creator.to_field(),
                self.token.to_field(),
                self.min_contribution as Field,
                self.threshold as Field,
                self.max_members as Field,
                self.refund_at as Field,
                self.invites_hash,
            ],
            DOM_SEP__POT_CONFIG,
        )
    }
}

/// An invite is an invitee and a label, hashed invite by invite.
pub fn compute_invites_hash(invitees: [Field; MAX_INVITES], labels: [Field; MAX_INVITES]) -> Field {
    let mut fields = [0; 2 * MAX_INVITES];
    for i in 0..MAX_INVITES {
        fields[2 * i] = invitees[i];
        fields[2 * i + 1] = labels[i];
    }
    poseidon2_hash_with_separator(fields, DOM_SEP__POT_INVITES)
}

/// A link invite's invitee: only the holder of its link knows the secret.
pub fn compute_link_invitee(invite_secret: Field) -> Field {
    poseidon2_hash_with_separator([invite_secret], DOM_SEP__POT_LINK)
}

/// The rules `open` checks once. The refund date's check against the anchor block is the
/// contract's.
pub fn check_config(
    config: PotConfig,
    invitees: [Field; MAX_INVITES],
    labels: [Field; MAX_INVITES],
) {
    assert(!config.creator.is_zero(), "creator required");
    assert(!config.token.is_zero(), "token required");
    assert(config.min_contribution > 0, "minimum contribution required");
    assert(config.threshold >= 2, "threshold must be at least two");
    assert(config.threshold <= config.max_members, "threshold above the member cap");
    assert(config.max_members as u32 <= MAX_MEMBERS, "member cap above 16");

    let invites = config.max_members as u32 - 1;
    for i in 0..MAX_INVITES {
        if i < invites {
            assert(invitees[i] != 0, "missing invite");
            assert(invitees[i] != config.creator.to_field(), "the creator needs no invite");
            for j in 0..i {
                assert(invitees[j] != invitees[i], "repeated invite");
            }
        } else {
            assert((invitees[i] == 0) & (labels[i] == 0), "invite past the member cap");
        }
    }
}

mod test {
    use crate::{DOM_SEP__POT_CONFIG, DOM_SEP__POT_INVITES, DOM_SEP__POT_LINK, MAX_INVITES};
    use super::{check_config, compute_invites_hash, compute_link_invitee, PotConfig};
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    fn invites(count: u32) -> ([Field; MAX_INVITES], [Field; MAX_INVITES]) {
        let mut invitees = [0; MAX_INVITES];
        let mut labels = [0; MAX_INVITES];
        for i in 0..MAX_INVITES {
            if i < count {
                invitees[i] = 0x100 + i as Field;
                labels[i] = 0x200 + i as Field;
            }
        }
        (invitees, labels)
    }

    fn config(threshold: u8, max_members: u8) -> PotConfig {
        let (invitees, labels) = invites(max_members as u32 - 1);
        PotConfig {
            creator: AztecAddress::from_field(0xa11ce),
            token: AztecAddress::from_field(0x70c),
            min_contribution: 20,
            threshold,
            max_members,
            refund_at: 1_800_000_000,
            invites_hash: compute_invites_hash(invitees, labels),
        }
    }

    #[test]
    fn separators_spell_their_names() {
        assert_eq(DOM_SEP__POT_CONFIG, 0x504f5443);
        assert_eq(DOM_SEP__POT_INVITES, 0x504f5449);
        assert_eq(DOM_SEP__POT_LINK, 0x504f544c);
    }

    #[test]
    fn accepts_two_of_five() {
        let (invitees, labels) = invites(4);
        check_config(config(2, 5), invitees, labels);
    }

    #[test]
    fn accepts_sixteen_of_sixteen() {
        let (invitees, labels) = invites(15);
        check_config(config(16, 16), invitees, labels);
    }

    #[test(should_fail_with = "threshold must be at least two")]
    fn rejects_threshold_one() {
        let (invitees, labels) = invites(4);
        check_config(config(1, 5), invitees, labels);
    }

    #[test(should_fail_with = "threshold above the member cap")]
    fn rejects_threshold_above_cap() {
        let (invitees, labels) = invites(4);
        check_config(config(6, 5), invitees, labels);
    }

    #[test(should_fail_with = "member cap above 16")]
    fn rejects_cap_above_sixteen() {
        let (invitees, labels) = invites(15);
        check_config(config(2, 17), invitees, labels);
    }

    #[test(should_fail_with = "minimum contribution required")]
    fn rejects_zero_minimum() {
        let (invitees, labels) = invites(4);
        let mut c = config(2, 5);
        c.min_contribution = 0;
        check_config(c, invitees, labels);
    }

    #[test(should_fail_with = "token required")]
    fn rejects_zero_token() {
        let (invitees, labels) = invites(4);
        let mut c = config(2, 5);
        c.token = AztecAddress::zero();
        check_config(c, invitees, labels);
    }

    #[test(should_fail_with = "missing invite")]
    fn rejects_too_few_invites() {
        let (invitees, labels) = invites(3);
        check_config(config(2, 5), invitees, labels);
    }

    #[test(should_fail_with = "invite past the member cap")]
    fn rejects_too_many_invites() {
        let (invitees, labels) = invites(5);
        check_config(config(2, 5), invitees, labels);
    }

    #[test(should_fail_with = "invite past the member cap")]
    fn rejects_a_label_past_the_cap() {
        let (invitees, mut labels) = invites(4);
        labels[4] = 1;
        check_config(config(2, 5), invitees, labels);
    }

    #[test(should_fail_with = "repeated invite")]
    fn rejects_a_repeated_invite() {
        let (mut invitees, labels) = invites(4);
        invitees[3] = invitees[1];
        check_config(config(2, 5), invitees, labels);
    }

    #[test(should_fail_with = "the creator needs no invite")]
    fn rejects_an_invite_for_the_creator() {
        let (mut invitees, labels) = invites(4);
        invitees[2] = 0xa11ce;
        check_config(config(2, 5), invitees, labels);
    }

    #[test]
    fn invites_hash_binds_each_invitee_and_label() {
        let (invitees, labels) = invites(4);
        let base = compute_invites_hash(invitees, labels);
        let mut other_invitees = invitees;
        other_invitees[0] = labels[0];
        let mut other_labels = labels;
        other_labels[0] = invitees[0];
        assert(base != compute_invites_hash(other_invitees, labels));
        assert(base != compute_invites_hash(invitees, other_labels));
        assert(base != compute_invites_hash(other_invitees, other_labels));
    }

    // The sdk's pot hashing pins the same vectors.
    #[test]
    fn hash_vectors() {
        let (invitees, labels) = invites(4);
        assert_eq(
            compute_invites_hash(invitees, labels),
            0x017f56e1dca08dfea258bf83b2c13f2b538daa2011ffc508902d666e5c044ce6,
        );
        assert_eq(
            compute_link_invitee(7),
            0x0ce32087dbbe408032f015ec587f6b0b5c858138537c09dc3152ca367a0ce6b0,
        );
        assert_eq(
            config(2, 5).hash(),
            0x1a30caf212cbccef3a878dd378c1b8696f92cff53c702e1e936234a8955cab4a,
        );
    }
}

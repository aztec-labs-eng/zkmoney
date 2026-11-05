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

pub global TAG_INVITE: u8 = 1;
pub global LINK_INVITE: u8 = 2;

#[derive(Deserialize, Eq, Serialize)]
pub struct Invite {
    /// `TAG_INVITE` or `LINK_INVITE`.
    pub kind: u8,
    /// The tag's L2 address, or the link's `compute_link_invitee`.
    pub invitee: Field,
    /// The tag, or the creator's note on who the link is for.
    pub label: Field,
}

impl Invite {
    pub fn tag(account: AztecAddress, tag: Field) -> Self {
        Invite { kind: TAG_INVITE, invitee: account.to_field(), label: tag }
    }

    pub fn link(invite_secret: Field, note: Field) -> Self {
        Invite { kind: LINK_INVITE, invitee: compute_link_invitee(invite_secret), label: note }
    }
}

/// Over the fields in declaration order: reordering `Invite`'s fields changes every pot's address.
pub fn compute_invites_hash(invites: [Invite; MAX_INVITES]) -> Field {
    poseidon2_hash_with_separator(invites.serialize(), DOM_SEP__POT_INVITES)
}

/// A link invite's invitee: only the holder of its link knows the secret.
pub fn compute_link_invitee(invite_secret: Field) -> Field {
    poseidon2_hash_with_separator([invite_secret], DOM_SEP__POT_LINK)
}

/// The rules `open` checks once. The refund date's check against the anchor block is the
/// contract's.
pub fn check_config(config: PotConfig, invites: [Invite; MAX_INVITES]) {
    assert(!config.creator.is_zero(), "creator required");
    assert(!config.token.is_zero(), "token required");
    assert(config.min_contribution > 0, "minimum contribution required");
    assert(config.threshold >= 2, "threshold must be at least two");
    assert(config.threshold <= config.max_members, "threshold above the member cap");
    assert(config.max_members as u32 <= MAX_MEMBERS, "member cap above 16");

    let count = config.max_members as u32 - 1;
    for i in 0..MAX_INVITES {
        let invite = invites[i];
        if i < count {
            assert(invite.invitee != 0, "missing invite");
            assert(
                (invite.kind == TAG_INVITE) | (invite.kind == LINK_INVITE),
                "unknown invite kind",
            );
            assert(invite.invitee != config.creator.to_field(), "the creator needs no invite");
            for j in 0..i {
                assert(invites[j].invitee != invite.invitee, "repeated invite");
            }
        } else {
            assert(invite == std::mem::zeroed(), "invite past the member cap");
        }
    }
}

mod test {
    use crate::{DOM_SEP__POT_CONFIG, DOM_SEP__POT_INVITES, DOM_SEP__POT_LINK, MAX_INVITES};
    use super::{
        check_config, compute_invites_hash, compute_link_invitee, Invite, LINK_INVITE, PotConfig,
        TAG_INVITE,
    };
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    fn invites(count: u32) -> [Invite; MAX_INVITES] {
        let mut invites: [Invite; MAX_INVITES] = std::mem::zeroed();
        for i in 0..MAX_INVITES {
            if i < count {
                invites[i] = Invite {
                    kind: TAG_INVITE,
                    invitee: 0x100 + i as Field,
                    label: 0x200 + i as Field,
                };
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
            refund_at: 1_800_000_000,
            invites_hash: compute_invites_hash(invites(max_members as u32 - 1)),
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
        check_config(config(2, 5), invites(4));
    }

    #[test]
    fn accepts_sixteen_of_sixteen() {
        check_config(config(16, 16), invites(15));
    }

    #[test(should_fail_with = "threshold must be at least two")]
    fn rejects_threshold_one() {
        check_config(config(1, 5), invites(4));
    }

    #[test(should_fail_with = "threshold above the member cap")]
    fn rejects_threshold_above_cap() {
        check_config(config(6, 5), invites(4));
    }

    #[test(should_fail_with = "member cap above 16")]
    fn rejects_cap_above_sixteen() {
        check_config(config(2, 17), invites(15));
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

    #[test(should_fail_with = "invite past the member cap")]
    fn rejects_a_label_past_the_cap() {
        let mut invites = invites(4);
        invites[4].label = 1;
        check_config(config(2, 5), invites);
    }

    #[test(should_fail_with = "invite past the member cap")]
    fn rejects_a_kind_past_the_cap() {
        let mut invites = invites(4);
        invites[4].kind = LINK_INVITE;
        check_config(config(2, 5), invites);
    }

    #[test(should_fail_with = "unknown invite kind")]
    fn rejects_an_unknown_kind() {
        let mut invites = invites(4);
        invites[1].kind = 3;
        check_config(config(2, 5), invites);
    }

    #[test]
    fn invite_constructors_set_their_kind() {
        let tag = Invite::tag(AztecAddress::from_field(0xb0b), 0x626f62);
        assert_eq(tag, Invite { kind: TAG_INVITE, invitee: 0xb0b, label: 0x626f62 });
        let link = Invite::link(7, 0x4d6f6d);
        assert_eq(
            link,
            Invite { kind: LINK_INVITE, invitee: compute_link_invitee(7), label: 0x4d6f6d },
        );
    }

    #[test(should_fail_with = "repeated invite")]
    fn rejects_a_repeated_invite() {
        let mut invites = invites(4);
        invites[3].invitee = invites[1].invitee;
        check_config(config(2, 5), invites);
    }

    #[test(should_fail_with = "the creator needs no invite")]
    fn rejects_an_invite_for_the_creator() {
        let mut invites = invites(4);
        invites[2].invitee = 0xa11ce;
        check_config(config(2, 5), invites);
    }

    #[test]
    fn invites_hash_binds_each_kind_invitee_and_label() {
        let invites = invites(4);
        let base = compute_invites_hash(invites);
        let mut other_kind = invites;
        other_kind[0].kind = LINK_INVITE;
        assert(base != compute_invites_hash(other_kind));
        let mut other_invitee = invites;
        other_invitee[0].invitee = invites[0].label;
        let mut other_label = invites;
        other_label[0].label = invites[0].invitee;
        let mut swapped = invites;
        swapped[0].invitee = invites[0].label;
        swapped[0].label = invites[0].invitee;
        assert(base != compute_invites_hash(other_invitee));
        assert(base != compute_invites_hash(other_label));
        assert(base != compute_invites_hash(swapped));
    }

    // The sdk's pot hashing pins the same vectors.
    #[test]
    fn hash_vectors() {
        assert_eq(
            compute_invites_hash(invites(4)),
            0x1ba9aaecb76d0243eace4fae02e013c9f4161241ca412038b174f33682bc7f60,
        );
        assert_eq(
            compute_link_invitee(7),
            0x0ce32087dbbe408032f015ec587f6b0b5c858138537c09dc3152ca367a0ce6b0,
        );
        assert_eq(
            config(2, 5).hash(),
            0x2ac14b589860d60b48fe2ec774d4645dcb49b83dfa57352d03528e1b5f974634,
        );
    }
}

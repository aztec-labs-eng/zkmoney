use crate::{DOM_SEP__POT_CONFIG, DOM_SEP__POT_INVITE, DOM_SEP__POT_ROWS, MAX_MEMBERS, MAX_ROWS};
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
    /// The creator plus one per row.
    pub max_members: u8,
    /// From this unix time only withdrawals land.
    pub refund_at: u64,
    pub rows_hash: Field,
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
                self.rows_hash,
            ],
            DOM_SEP__POT_CONFIG,
        )
    }
}

/// A row is an invitee and a label, hashed row by row.
pub fn compute_rows_hash(invitees: [Field; MAX_ROWS], labels: [Field; MAX_ROWS]) -> Field {
    let mut fields = [0; 2 * MAX_ROWS];
    for i in 0..MAX_ROWS {
        fields[2 * i] = invitees[i];
        fields[2 * i + 1] = labels[i];
    }
    poseidon2_hash_with_separator(fields, DOM_SEP__POT_ROWS)
}

/// A link row's invitee: only the holder of its link knows the secret.
pub fn compute_link_invitee(invite_secret: Field) -> Field {
    poseidon2_hash_with_separator([invite_secret], DOM_SEP__POT_INVITE)
}

/// The rules `open` checks once. The refund date's check against the anchor block is the
/// contract's.
pub fn check_config(config: PotConfig, invitees: [Field; MAX_ROWS], labels: [Field; MAX_ROWS]) {
    assert(!config.creator.is_zero(), "creator required");
    assert(!config.token.is_zero(), "token required");
    assert(config.min_contribution > 0, "minimum contribution required");
    assert(config.threshold >= 2, "threshold must be at least two");
    assert(config.threshold <= config.max_members, "threshold above the member cap");
    assert(config.max_members as u32 <= MAX_MEMBERS, "member cap above 16");

    let rows = config.max_members as u32 - 1;
    for i in 0..MAX_ROWS {
        if i < rows {
            assert(invitees[i] != 0, "missing row");
            assert(invitees[i] != config.creator.to_field(), "the creator holds no row");
            for j in 0..i {
                assert(invitees[j] != invitees[i], "repeated row");
            }
        } else {
            assert((invitees[i] == 0) & (labels[i] == 0), "row past the member cap");
        }
    }
}

mod test {
    use crate::{DOM_SEP__POT_CONFIG, DOM_SEP__POT_INVITE, DOM_SEP__POT_ROWS, MAX_ROWS};
    use super::{check_config, compute_link_invitee, compute_rows_hash, PotConfig};
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    fn rows(count: u32) -> ([Field; MAX_ROWS], [Field; MAX_ROWS]) {
        let mut invitees = [0; MAX_ROWS];
        let mut labels = [0; MAX_ROWS];
        for i in 0..MAX_ROWS {
            if i < count {
                invitees[i] = 0x100 + i as Field;
                labels[i] = 0x200 + i as Field;
            }
        }
        (invitees, labels)
    }

    fn config(threshold: u8, max_members: u8) -> PotConfig {
        let (invitees, labels) = rows(max_members as u32 - 1);
        PotConfig {
            creator: AztecAddress::from_field(0xa11ce),
            token: AztecAddress::from_field(0x70c),
            min_contribution: 20,
            threshold,
            max_members,
            refund_at: 1_800_000_000,
            rows_hash: compute_rows_hash(invitees, labels),
        }
    }

    #[test]
    fn separators_spell_their_names() {
        assert_eq(DOM_SEP__POT_CONFIG, 0x504f5443);
        assert_eq(DOM_SEP__POT_ROWS, 0x504f5452);
        assert_eq(DOM_SEP__POT_INVITE, 0x504f5449);
    }

    #[test]
    fn accepts_two_of_five() {
        let (invitees, labels) = rows(4);
        check_config(config(2, 5), invitees, labels);
    }

    #[test]
    fn accepts_sixteen_of_sixteen() {
        let (invitees, labels) = rows(15);
        check_config(config(16, 16), invitees, labels);
    }

    #[test(should_fail_with = "threshold must be at least two")]
    fn rejects_threshold_one() {
        let (invitees, labels) = rows(4);
        check_config(config(1, 5), invitees, labels);
    }

    #[test(should_fail_with = "threshold above the member cap")]
    fn rejects_threshold_above_cap() {
        let (invitees, labels) = rows(4);
        check_config(config(6, 5), invitees, labels);
    }

    #[test(should_fail_with = "member cap above 16")]
    fn rejects_cap_above_sixteen() {
        let (invitees, labels) = rows(15);
        check_config(config(2, 17), invitees, labels);
    }

    #[test(should_fail_with = "minimum contribution required")]
    fn rejects_zero_minimum() {
        let (invitees, labels) = rows(4);
        let mut c = config(2, 5);
        c.min_contribution = 0;
        check_config(c, invitees, labels);
    }

    #[test(should_fail_with = "token required")]
    fn rejects_zero_token() {
        let (invitees, labels) = rows(4);
        let mut c = config(2, 5);
        c.token = AztecAddress::zero();
        check_config(c, invitees, labels);
    }

    #[test(should_fail_with = "missing row")]
    fn rejects_too_few_rows() {
        let (invitees, labels) = rows(3);
        check_config(config(2, 5), invitees, labels);
    }

    #[test(should_fail_with = "row past the member cap")]
    fn rejects_too_many_rows() {
        let (invitees, labels) = rows(5);
        check_config(config(2, 5), invitees, labels);
    }

    #[test(should_fail_with = "row past the member cap")]
    fn rejects_a_label_past_the_cap() {
        let (invitees, mut labels) = rows(4);
        labels[4] = 1;
        check_config(config(2, 5), invitees, labels);
    }

    #[test(should_fail_with = "repeated row")]
    fn rejects_a_repeated_row() {
        let (mut invitees, labels) = rows(4);
        invitees[3] = invitees[1];
        check_config(config(2, 5), invitees, labels);
    }

    #[test(should_fail_with = "the creator holds no row")]
    fn rejects_the_creator_as_a_row() {
        let (mut invitees, labels) = rows(4);
        invitees[2] = 0xa11ce;
        check_config(config(2, 5), invitees, labels);
    }

    #[test]
    fn rows_hash_binds_each_invitee_and_label() {
        let (invitees, labels) = rows(4);
        let base = compute_rows_hash(invitees, labels);
        let mut other_invitees = invitees;
        other_invitees[0] = labels[0];
        let mut other_labels = labels;
        other_labels[0] = invitees[0];
        assert(base != compute_rows_hash(other_invitees, labels));
        assert(base != compute_rows_hash(invitees, other_labels));
        assert(base != compute_rows_hash(other_invitees, other_labels));
    }

    // The sdk's pot hashing pins the same vectors.
    #[test]
    fn hash_vectors() {
        let (invitees, labels) = rows(4);
        assert_eq(
            compute_rows_hash(invitees, labels),
            0x114d06b934cb6588e640b7255a1efa6f289708816ff66ced0c891da004895ea1,
        );
        assert_eq(
            compute_link_invitee(7),
            0x086c08beff3251d000343d05b54b723a59551d69359ebf261f474558f8a7fa35,
        );
        assert_eq(
            config(2, 5).hash(),
            0x2cee395e7b92559e4a596c897d2b025e94463ee11f70a8ed7d570568fe378fc0,
        );
    }
}

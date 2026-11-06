use crate::MAX_MEMBERS;
use aztec::protocol::{address::AztecAddress, traits::ToField};

/// The number of approvers. Strictly increasing, padding last, so they are distinct.
pub fn count_approvers(approvers: [AztecAddress; MAX_MEMBERS]) -> u32 {
    let mut count = 0;
    for i in 0..MAX_MEMBERS {
        let approver = approvers[i];
        if !approver.is_zero() {
            count += 1;
        }
        if i + 1 < MAX_MEMBERS {
            let next = approvers[i + 1];
            if !next.is_zero() {
                assert(!approver.is_zero(), "approvers come before padding");
                assert(
                    approver.to_field().lt(next.to_field()),
                    "approvers must be strictly increasing",
                );
            }
        }
    }
    count
}

/// `threshold` approvals once the pot has that many members, every member's before. Approvals
/// exist only for members, so the second case means the whole roster.
pub fn approval_met(approvals: u32, threshold: u8, members: u8) -> bool {
    let needed = if members < threshold {
        members
    } else {
        threshold
    };
    approvals >= needed as u32
}

mod test {
    use crate::MAX_MEMBERS;
    use super::{approval_met, count_approvers};
    use aztec::protocol::{address::AztecAddress, traits::FromField};

    fn approvers(count: u32) -> [AztecAddress; MAX_MEMBERS] {
        let mut out = [AztecAddress::zero(); MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if i < count {
                out[i] = AztecAddress::from_field(0x100 + i as Field);
            }
        }
        out
    }

    #[test]
    fn counts_ordered_approvers() {
        assert_eq(count_approvers(approvers(0)), 0);
        assert_eq(count_approvers(approvers(3)), 3);
        assert_eq(count_approvers(approvers(MAX_MEMBERS)), MAX_MEMBERS);
    }

    #[test(should_fail_with = "approvers must be strictly increasing")]
    fn rejects_unordered_approvers() {
        let mut a = approvers(3);
        a[0] = a[2];
        a[2] = AztecAddress::from_field(0x100);
        let _ = count_approvers(a);
    }

    #[test(should_fail_with = "approvers must be strictly increasing")]
    fn rejects_a_repeated_approver() {
        let mut a = approvers(3);
        a[2] = a[1];
        let _ = count_approvers(a);
    }

    #[test(should_fail_with = "approvers come before padding")]
    fn rejects_a_gap() {
        let mut a = approvers(3);
        a[1] = AztecAddress::zero();
        let _ = count_approvers(a);
    }

    #[test]
    fn quorum_takes_threshold() {
        assert(approval_met(2, 2, 5));
        assert(!approval_met(1, 2, 5));
        assert(approval_met(3, 3, 3));
    }

    #[test]
    fn before_quorum_takes_everyone() {
        assert(approval_met(2, 3, 2));
        assert(!approval_met(1, 3, 2));
        assert(approval_met(1, 2, 1));
        assert(!approval_met(0, 2, 1));
    }

    #[test]
    fn eleven_of_eleven() {
        assert(approval_met(11, 11, 11));
        assert(!approval_met(10, 11, 11));
    }
}

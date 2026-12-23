use aztec::{macros::notes::note, protocol::traits::{Deserialize, Packable, Serialize}};

/// The AZTEC a user can still spend on one rail. A batch takes its L2 max fee and the max cost of its relays from
/// it. `rail` keeps the rails' allowances apart.
///
/// `refilled_at` is when the note last became a full allowance. It is always a `bounded_anchor_timestamp`, so it
/// trails the block that stamped it by at most one TTL.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct AllowanceNote {
    pub rail: u8,
    pub available: u128,
    pub refilled_at: u64,
}

/// Whether the note can become a full allowance again. A `refill_period` of zero never refills.
fn refillable(note: AllowanceNote, anchor_ts: u64, refill_period: u64) -> bool {
    (refill_period != 0) & (anchor_ts >= note.refilled_at + refill_period)
}

/// The note after it pays `cost`, or none when the note is used up.
///
/// A note that holds less than `cost` refills to `allowance` first, once `refill_period` has passed since its last
/// refill. What it held before the refill is lost. On a rail that never refills, a note pays for one batch: whatever
/// the batch leaves is lost. A cost that no refill can pay fails as such, whether or not a refill is due.
pub fn spend(
    note: AllowanceNote,
    cost: u128,
    anchor_ts: u64,
    allowance: u128,
    refill_period: u64,
) -> Option<AllowanceNote> {
    if cost <= note.available {
        if refill_period == 0 {
            Option::none()
        } else {
            Option::some(
                AllowanceNote {
                    rail: note.rail,
                    available: note.available - cost,
                    refilled_at: note.refilled_at,
                },
            )
        }
    } else {
        assert(cost <= allowance, "cost above the allowance");
        assert(refillable(note, anchor_ts, refill_period), "allowance exhausted");
        Option::some(
            AllowanceNote { rail: note.rail, available: allowance - cost, refilled_at: anchor_ts },
        )
    }
}

/// The most that a batch paid from the note can cost at `now`.
pub fn spendable_at(note: AllowanceNote, now: u64, allowance: u128, refill_period: u64) -> u128 {
    if refillable(note, now, refill_period) {
        allowance
    } else {
        note.available
    }
}

mod test {
    use super::{AllowanceNote, spend, spendable_at};

    global RAIL: u8 = 2;
    global ALLOWANCE: u128 = 1000;
    global DAY: u64 = 86400;

    fn note_with(available: u128, refilled_at: u64) -> AllowanceNote {
        AllowanceNote { rail: RAIL, available, refilled_at }
    }

    #[test]
    fn pays_from_what_is_available() {
        let note = spend(note_with(1000, 50), 300, 60, ALLOWANCE, DAY);
        assert_eq(note.unwrap(), note_with(700, 50));
    }

    #[test]
    fn does_not_refill_a_note_that_can_pay() {
        let note = spend(note_with(300, 50), 300, 50 + 3 * DAY, ALLOWANCE, DAY);
        assert_eq(note.unwrap(), note_with(0, 50));
    }

    #[test(should_fail_with = "allowance exhausted")]
    fn fails_above_what_is_available_within_the_period() {
        let _ = spend(note_with(299, 50), 300, 50 + DAY - 1, ALLOWANCE, DAY);
    }

    #[test]
    fn refills_once_the_period_has_passed() {
        let note = spend(note_with(299, 50), 300, 50 + DAY, ALLOWANCE, DAY);
        assert_eq(note.unwrap(), note_with(700, 50 + DAY));
    }

    #[test]
    fn a_long_wait_refills_one_allowance() {
        let note = spend(note_with(0, 50), ALLOWANCE, 50 + 9 * DAY, ALLOWANCE, DAY);
        assert_eq(note.unwrap(), note_with(0, 50 + 9 * DAY));
    }

    #[test(should_fail_with = "cost above the allowance")]
    fn fails_on_a_cost_above_a_full_allowance() {
        let _ = spend(note_with(0, 50), ALLOWANCE + 1, 50 + DAY, ALLOWANCE, DAY);
    }

    #[test(should_fail_with = "cost above the allowance")]
    fn fails_on_a_cost_above_a_full_allowance_before_a_refill_is_due() {
        let _ = spend(note_with(ALLOWANCE, 50), ALLOWANCE + 1, 60, ALLOWANCE, DAY);
    }

    #[test]
    fn a_note_that_never_refills_pays_for_one_batch() {
        // 990 is left, and it is lost with the note.
        assert(spend(note_with(1000, 50), 10, 60, ALLOWANCE, 0).is_none());
    }

    #[test(should_fail_with = "allowance exhausted")]
    fn a_note_that_never_refills_cannot_pay_more_than_it_holds() {
        let _ = spend(note_with(10, 50), 11, 50 + 30 * DAY, ALLOWANCE, 0);
    }

    #[test]
    fn the_rail_stays_with_the_note() {
        assert_eq(spend(note_with(1000, 50), 1, 60, ALLOWANCE, DAY).unwrap().rail, RAIL);
        assert_eq(spend(note_with(0, 50), 1, 50 + DAY, ALLOWANCE, DAY).unwrap().rail, RAIL);
    }

    #[test]
    fn spendable_is_what_the_note_holds_within_the_period() {
        assert_eq(spendable_at(note_with(10, 50), 50 + DAY - 1, ALLOWANCE, DAY), 10);
        assert_eq(spendable_at(note_with(10, 50), 50 + 30 * DAY, ALLOWANCE, 0), 10);
    }

    #[test]
    fn spendable_is_a_full_allowance_once_the_period_has_passed() {
        assert_eq(spendable_at(note_with(10, 50), 50 + DAY, ALLOWANCE, DAY), ALLOWANCE);
    }
}

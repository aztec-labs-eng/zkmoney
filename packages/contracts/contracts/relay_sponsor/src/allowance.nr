use aztec::{macros::notes::note, protocol::traits::{Deserialize, Packable, Serialize}};

/// The AZTEC that a user can still spend on relays. `refilled_at` is when the note last became a full allowance.
///
/// `refilled_at` is always a `bounded_anchor_timestamp`, so it trails the block that stamped it by at most one TTL.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct AllowanceNote {
    pub available: u128,
    pub refilled_at: u64,
}

/// Whether the note can become a full allowance again. A `refill_period` of zero never refills.
fn refillable(note: AllowanceNote, anchor_ts: u64, refill_period: u64) -> bool {
    (refill_period != 0) & (anchor_ts >= note.refilled_at + refill_period)
}

/// The note after it pays `cost`. A note that holds less than `cost` refills to `allowance` first, once
/// `refill_period` has passed since its last refill. What it held before the refill is lost.
pub fn refresh_allowance_note(
    note: AllowanceNote,
    cost: u128,
    anchor_ts: u64,
    allowance: u128,
    refill_period: u64,
) -> AllowanceNote {
    if cost <= note.available {
        AllowanceNote { available: note.available - cost, refilled_at: note.refilled_at }
    } else {
        assert(refillable(note, anchor_ts, refill_period), "allowance exhausted");
        assert(cost <= allowance, "cost above the allowance");
        AllowanceNote { available: allowance - cost, refilled_at: anchor_ts }
    }
}

/// The most that a request paid from the note can cost at `now`.
pub fn spendable_at(note: AllowanceNote, now: u64, allowance: u128, refill_period: u64) -> u128 {
    if refillable(note, now, refill_period) {
        allowance
    } else {
        note.available
    }
}

mod test {
    use super::{AllowanceNote, refresh_allowance_note, spendable_at};

    global ALLOWANCE: u128 = 1000;
    global DAY: u64 = 86400;

    #[test]
    fn pays_from_what_is_available() {
        let note = refresh_allowance_note(
            AllowanceNote { available: 1000, refilled_at: 50 },
            300,
            60,
            ALLOWANCE,
            DAY,
        );
        assert_eq(note, AllowanceNote { available: 700, refilled_at: 50 });
    }

    #[test]
    fn does_not_refill_a_note_that_can_pay() {
        let note = refresh_allowance_note(
            AllowanceNote { available: 300, refilled_at: 50 },
            300,
            50 + 3 * DAY,
            ALLOWANCE,
            DAY,
        );
        assert_eq(note, AllowanceNote { available: 0, refilled_at: 50 });
    }

    #[test(should_fail_with = "allowance exhausted")]
    fn fails_above_what_is_available_within_the_period() {
        let _ = refresh_allowance_note(
            AllowanceNote { available: 299, refilled_at: 50 },
            300,
            50 + DAY - 1,
            ALLOWANCE,
            DAY,
        );
    }

    #[test]
    fn refills_once_the_period_has_passed() {
        let note = refresh_allowance_note(
            AllowanceNote { available: 299, refilled_at: 50 },
            300,
            50 + DAY,
            ALLOWANCE,
            DAY,
        );
        assert_eq(note, AllowanceNote { available: 700, refilled_at: 50 + DAY });
    }

    #[test(should_fail_with = "allowance exhausted")]
    fn a_zero_period_never_refills() {
        let _ = refresh_allowance_note(
            AllowanceNote { available: 10, refilled_at: 50 },
            11,
            50 + 30 * DAY,
            ALLOWANCE,
            0,
        );
    }

    #[test(should_fail_with = "cost above the allowance")]
    fn fails_on_a_cost_above_a_full_allowance() {
        let _ = refresh_allowance_note(
            AllowanceNote { available: 0, refilled_at: 50 },
            ALLOWANCE + 1,
            50 + DAY,
            ALLOWANCE,
            DAY,
        );
    }

    #[test]
    fn spendable_is_what_the_note_holds_within_the_period() {
        let note = AllowanceNote { available: 10, refilled_at: 50 };
        assert_eq(spendable_at(note, 50 + DAY - 1, ALLOWANCE, DAY), 10);
        assert_eq(spendable_at(note, 50 + 30 * DAY, ALLOWANCE, 0), 10);
    }

    #[test]
    fn spendable_is_a_full_allowance_once_the_period_has_passed() {
        let note = AllowanceNote { available: 10, refilled_at: 50 };
        assert_eq(spendable_at(note, 50 + DAY, ALLOWANCE, DAY), ALLOWANCE);
    }
}

use aztec::{
    macros::notes::note,
    protocol::traits::{Deserialize, Packable, Serialize},
};

/// A user's remaining sponsored txs on one rail. A subscription is one note per (user, rail); a rail
/// entered by gift may hold several, each spent one batch at a time. The rail's policy gates WHAT
/// its batches may carry, this note gates HOW OFTEN. `rail` is the id the note answers for, so a
/// batch on one rail can never spend another's allowance. `refilled_at` anchors the window; it is
/// always a `bounded_anchor_timestamp`, so it trails the block that stamped it by at most one TTL.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct SubscriptionNote {
    pub rail: u8,
    pub uses: u32,
    pub refilled_at: u64,
}

/// Whether an exhausted `note` refills in a batch anchored at `anchor_ts`. A rail with
/// `refill_period` 0 never refills -- its first allowance is its only one.
pub fn refillable(note: SubscriptionNote, anchor_ts: u64, refill_period: u64) -> bool {
    (refill_period != 0) & (anchor_ts >= note.refilled_at + refill_period)
}

/// One sponsored use: decrement, or refill to `max_tx - 1` once the rail's refill window has
/// elapsed.
pub fn refresh_subscription_note(
    note: SubscriptionNote,
    anchor_ts: u64,
    max_tx: u32,
    refill_period: u64,
) -> SubscriptionNote {
    if note.uses > 0 {
        SubscriptionNote { rail: note.rail, uses: note.uses - 1, refilled_at: note.refilled_at }
    } else {
        assert(refillable(note, anchor_ts, refill_period), "allowance exhausted");
        SubscriptionNote { rail: note.rail, uses: max_tx - 1, refilled_at: anchor_ts }
    }
}

/// A user's allowance on one rail as a batch anchored at `anchor_timestamp` sees it. `next_*` is the
/// note that batch pops. `renews_at` is the earliest anchor at which that note refills, 0 on a rail
/// that never refills. `available` is the uses the user can spend from this anchor: the stored uses,
/// plus the renewed `max_tx` when the next batch refills.
#[derive(Deserialize, Eq, Serialize)]
pub struct SubscriptionSummary {
    pub notes: u32,
    pub uses: u32,
    pub next_uses: u32,
    pub next_refilled_at: u64,
    pub renews_at: u64,
    pub spendable: bool,
    pub available: u32,
    pub max_tx: u32,
    pub refill_period: u64,
    pub anchor_timestamp: u64,
    pub anchor_block: u32,
}

/// `notes` in the order the entrypoints pop them, so the first is the one the next batch spends.
pub fn summarize_subscription<let N: u32>(
    notes: BoundedVec<SubscriptionNote, N>,
    max_tx: u32,
    refill_period: u64,
    anchor_timestamp: u64,
    anchor_block: u32,
) -> SubscriptionSummary {
    let mut uses: u32 = 0;
    for i in 0..notes.len() {
        uses += notes.get_unchecked(i).uses;
    }
    let mut summary = SubscriptionSummary {
        notes: notes.len(),
        uses,
        next_uses: 0,
        next_refilled_at: 0,
        renews_at: 0,
        spendable: false,
        available: 0,
        max_tx,
        refill_period,
        anchor_timestamp,
        anchor_block,
    };
    if notes.len() > 0 {
        let next = notes.get(0);
        let refills = (next.uses == 0) & refillable(next, anchor_timestamp, refill_period);
        summary.next_uses = next.uses;
        summary.next_refilled_at = next.refilled_at;
        if refill_period != 0 {
            summary.renews_at = next.refilled_at + refill_period;
        }
        summary.spendable = (next.uses > 0) | refills;
        if next.uses > 0 {
            summary.available = uses;
        } else if refills {
            summary.available = uses + max_tx;
        }
    }
    summary
}

// -- tests -------------------------------------------------------------------

global TEST_RAIL: u8 = 2;

fn note_with(uses: u32, refilled_at: u64) -> SubscriptionNote {
    SubscriptionNote { rail: TEST_RAIL, uses, refilled_at }
}

#[test]
fn a_use_decrements_and_keeps_the_window_and_rail() {
    let spent = refresh_subscription_note(note_with(3, 1000), 9999, 100, 86400);
    assert(spent.uses == 2);
    assert(spent.refilled_at == 1000);
    assert(spent.rail == TEST_RAIL);
}

#[test(should_fail_with = "allowance exhausted")]
fn a_rail_that_never_refills_is_spent_for_good() {
    // refill_period 0: no anchor, however far in the future, grants another use.
    let _ = refresh_subscription_note(note_with(0, 1000), 0xffffffff, 1, 0);
}

#[test(should_fail_with = "allowance exhausted")]
fn an_exhausted_note_refuses_before_its_window_elapses() {
    let _ = refresh_subscription_note(note_with(0, 1000), 1099, 100, 100);
}

#[test]
fn an_exhausted_note_refills_once_its_window_elapses() {
    let refilled = refresh_subscription_note(note_with(0, 1000), 1100, 100, 100);
    // The refill spends the tx that triggered it and re-anchors the window at this tx's anchor.
    assert(refilled.uses == 99);
    assert(refilled.refilled_at == 1100);
    assert(refilled.rail == TEST_RAIL);
}

fn summary_of<let N: u32>(notes: [SubscriptionNote; N], anchor: u64) -> SubscriptionSummary {
    summarize_subscription(
        BoundedVec::<SubscriptionNote, 10>::from_array(notes),
        100,
        100,
        anchor,
        7,
    )
}

#[test]
fn a_summary_without_notes_is_not_a_subscription() {
    let summary =
        summarize_subscription(BoundedVec::<SubscriptionNote, 10>::new(), 100, 100, 5000, 7);
    assert(summary.notes == 0);
    assert(!summary.spendable);
    assert(summary.available == 0);
    assert(summary.renews_at == 0);
    assert(summary.anchor_timestamp == 5000);
    assert(summary.anchor_block == 7);
}

#[test]
fn a_summary_with_uses_is_spendable_before_its_window_ends() {
    let summary = summary_of([note_with(3, 1000)], 1001);
    assert(summary.spendable);
    assert(summary.available == 3);
    assert(summary.renews_at == 1100);
}

#[test]
fn an_exhausted_summary_waits_for_its_window() {
    let summary = summary_of([note_with(0, 1000)], 1099);
    assert(!summary.spendable);
    assert(summary.available == 0);
    assert(summary.renews_at == 1100);
    // The summary and the entrypoint agree at the boundary.
    assert(!refillable(note_with(0, 1000), 1099, 100));
}

#[test]
fn an_exhausted_summary_renews_at_its_window() {
    let summary = summary_of([note_with(0, 1000)], 1100);
    assert(summary.spendable);
    assert(summary.available == 100);
    assert(refresh_subscription_note(note_with(0, 1000), 1100, 100, 100).uses == 99);
}

#[test]
fn a_summary_on_a_rail_that_never_refills_has_no_renewal() {
    let notes = BoundedVec::<SubscriptionNote, 10>::from_array([note_with(0, 1000)]);
    let summary = summarize_subscription(notes, 1, 0, 0xffffffff, 7);
    assert(!summary.spendable);
    assert(summary.renews_at == 0);
    assert(summary.available == 0);
}

#[test]
fn a_summary_follows_the_note_the_next_batch_pops() {
    let summary = summary_of([note_with(0, 1000), note_with(1, 2000)], 1050);
    assert(summary.notes == 2);
    assert(summary.uses == 1);
    assert(summary.next_uses == 0);
    assert(!summary.spendable);
}

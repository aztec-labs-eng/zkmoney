use aztec::{
    macros::notes::note,
    protocol::traits::{Deserialize, Packable, Serialize},
};

/// A user's remaining sponsored txs in the current daily window. One note per claimed identity
/// (single-subscription model: the whitelist gates WHAT is sponsored, this note gates HOW OFTEN —
/// including SIPA self-broadcasts). `refilled_at` anchors the window: an exhausted note refills to
/// the daily cap once the config's refill period of chain time has passed since it.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct SubscriptionNote {
    pub uses: u32,
    pub refilled_at: u64,
}

/// One sponsored use: decrement, or refill to `max_daily_tx - 1` once the refill window has elapsed.
pub fn refresh_subscription_note(
    note: SubscriptionNote,
    anchor_ts: u64,
    max_daily_tx: u32,
    refill_period: u64,
) -> SubscriptionNote {
    if note.uses > 0 {
        SubscriptionNote { uses: note.uses - 1, refilled_at: note.refilled_at }
    } else {
        assert(
            anchor_ts >= note.refilled_at + refill_period,
            "daily allowance exhausted",
        );
        SubscriptionNote { uses: max_daily_tx - 1, refilled_at: anchor_ts }
    }
}

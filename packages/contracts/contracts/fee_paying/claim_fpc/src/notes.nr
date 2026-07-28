use aztec::{
    macros::notes::note,
    protocol::traits::{Deserialize, Packable, Serialize},
};

/// A user's remaining sponsored txs in the current daily window. One note per claimed identity
/// (single-subscription model: the whitelist gates WHAT is sponsored, this note gates HOW OFTEN).
/// `refilled_at` anchors the window: an exhausted note refills to the daily cap once the
/// config's refill period of chain time has passed since it.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct SubscriptionNote {
    pub uses: u32,
    pub refilled_at: u64,
}

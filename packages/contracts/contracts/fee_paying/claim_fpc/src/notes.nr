use aztec::{
    macros::notes::note,
    protocol::traits::{Deserialize, Packable, Serialize},
};

/// A user's remaining sponsored txs. One note per claimed identity (single-subscription model:
/// the whitelist gates WHAT is sponsored, this note gates HOW MANY times).
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct SubscriptionNote {
    pub uses: u32,
}

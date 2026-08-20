use aztec::protocol::traits::{Deserialize, Packable, Serialize};
use std::meta::derive;

/// The FPC's entire configuration, fixed by the one-shot `configure` in one `PublicImmutable`
/// (WithHash-backed: a private read is ONE historical storage proof regardless of size). Changing
/// anything means deploying (and funding) a new FPC -- an unfunded FPC is inert, so deployment is
/// the update mechanism and there is no admin surface.
///
/// Sponsorship is OPEN: any private, non-self call an eligible user batches is dispatchable. The
/// spend brakes are the flat per-batch gas caps and fee-per-gas ceilings here, plus the per-user
/// `max_daily_tx` allowance. There is no per-call whitelist -- funds cannot be stolen through
/// dispatch (fee juice is non-transferable and user assets stay authwit-gated), so the caps bound
/// the only exposure: metered waste.
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct Config {
    /// The domain owner's full secp256k1 pubkey, each coordinate split into 16-byte halves (a
    /// coordinate exceeds the field modulus). The circuit verifies claim signatures against it
    /// directly; the deploy-time audit is checking keccak(pubkey)[12..] == `Registry.domainOwner`.
    pub domain_owner_pub_key_x_hi: Field,
    pub domain_owner_pub_key_x_lo: Field,
    pub domain_owner_pub_key_y_hi: Field,
    pub domain_owner_pub_key_y_lo: Field,
    /// The Registry's EIP-712 domain separator, split into two 16-byte halves.
    pub registry_domain_separator_hi: Field,
    pub registry_domain_separator_lo: Field,
    /// L1 `OxideAccountFactory` address and its `implementation` (ERC-1167 clone target).
    pub factory_address: Field,
    pub implementation_address: Field,
    /// Per-user sponsored tx allowance per refill window. The SubscriptionNote carries the
    /// remaining uses and refills to this cap once `refill_period` seconds of chain time have
    /// passed since its last refill (see notes.nr).
    pub max_daily_tx: u32,
    /// Refill window in seconds (86400 in production; short in test deployments).
    pub refill_period: u64,
    /// The price this FPC sponsors at, per gas dimension. A network base fee above them stops
    /// sponsorship until it falls back or a new FPC is deployed -- the drain brake under a
    /// sustained fee spike.
    pub max_fee_per_da_gas: u128,
    pub max_fee_per_l2_gas: u128,
    /// Flat per-batch gas caps, per dimension, applied to the tx's DECLARED limits (gas_limits +
    /// teardown). Sized by the deploy to the most expensive real product flow with headroom; a
    /// batch's worst-case cost is caps x fee-per-gas.
    pub max_batch_da_gas: u32,
    pub max_batch_l2_gas: u32,
    /// Preimage of the secret hash oxide's skim pool attaches to every FeeJuicePortal deposit for
    /// this FPC. PUBLIC BY DESIGN (published in oxide's manifest): it gates nothing -- the message
    /// content hash already pins recipient and amount -- it only lets anyone run `refuel`.
    pub claim_secret: Field,
}

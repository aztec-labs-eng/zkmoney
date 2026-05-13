mod config;
mod content_hash;
mod parity_tests;

/// Obsidion Token Bridge - L2 contract for claiming bridged tokens
///
/// This bridge uses the NO_SECRET design with recipientHash authorization.
/// Instead of secret-based message consumption, it uses dual-layer protection:
///
/// ## Layer 1 Protection (Aztec Protocol)
/// L1 messages are bound to a specific L2 contract (this bridge).
/// Only this contract can consume messages sent to it.
///
/// ## Layer 2 Protection (Contract Logic)
/// contentHash includes recipientHash - if wrong recipient calls claim,
/// the contentHash won't match and message consumption fails.
///
/// ## Content Hash Format
/// sha256ToField(selector("claim(bytes32,uint256)") || recipientHash || amount)
///
/// ## Secret
/// Constant secret = 0 (publicly known - security comes from contentHash)
///
/// ## Immutable Config
/// Config is PublicImmutable. Token is set separately via one-time set_token
/// to break circular deployment dependency with Token contract.
use aztec::macros::aztec;

#[aztec]
pub contract ObsidionTokenBridge {
    use crate::config::Config;
    use crate::content_hash::{
        compute_stealth_tag, compute_stealth_recipient_hash,
        get_claim_content_hash, get_withdraw_content_hash, CONSTANT_SECRET,
    };

    use aztec::{
        protocol::{address::{AztecAddress, EthAddress}, traits::ToField},
        state_vars::PublicImmutable,
    };

    use obsidion_token::ObsidionToken;

    use aztec::macros::{functions::{external, initializer, view}, storage::storage};

    #[storage]
    struct Storage<Context> {
        config: PublicImmutable<Config, Context>,
        token: PublicImmutable<AztecAddress, Context>,
    }

    /// Initialize the bridge
    /// @param admin The admin address
    /// @param portal The L1 portal contract address
    /// @param l1_chain_id The L1 chain ID (for recipient hash computation)
    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress, portal: EthAddress, l1_chain_id: Field) {
        self.storage.config.initialize(Config { admin, portal, l1_chain_id });
    }

    // =========================================================================
    // Admin Functions
    // =========================================================================

    /// Set the token address (admin only, one-time)
    /// Use this after deploying token with bridge as minter
    #[external("public")]
    fn set_token(new_token: AztecAddress) {
        let config = self.storage.config.read();
        assert(self.msg_sender().eq(config.admin), "only admin");
        self.storage.token.initialize(new_token);
    }

    // =========================================================================
    // View Functions
    // =========================================================================

    #[external("public")]
    #[view]
    fn get_config() -> Config {
        self.storage.config.read()
    }

    #[external("public")]
    #[view]
    fn get_token() -> AztecAddress {
        self.storage.token.read()
    }

    #[external("public")]
    #[view]
    fn get_portal() -> EthAddress {
        self.storage.config.read().portal
    }

    #[external("public")]
    #[view]
    fn get_admin() -> AztecAddress {
        self.storage.config.read().admin
    }

    // =========================================================================
    // Drip (local testing only - remove in production)
    // =========================================================================

    /// Mints tokens to caller's private balance. Only for local/sandbox testing.
    /// In production, tokens should always be bridged from L1 via claim_private.
    #[external("private")]
    fn drip_to_private(amount: u64) {
        let token = self.storage.token.read();
        let recipient = self.msg_sender();
        self.call(ObsidionToken::at(token).mint_to_private(recipient, amount as u128));
    }

    // =========================================================================
    // Claim Functions
    // =========================================================================

    /// Claim bridged tokens to a private balance (generic, no paylink knowledge)
    ///
    /// Security: content_hash binds the L1 message to a specific recipient.
    /// Wrong recipient = hash mismatch = revert. Permissionless by design.
    #[external("private")]
    fn claim_private(
        recipient: AztecAddress,
        amount: u128,
        shared_secret: Field,
        stealth_tag: Field,
        nonce: u64,
        message_leaf_index: Field,
    ) {
        let config = self.storage.config.read();
        let token = self.storage.token.read();

        // Verify claimer knows the shared secret that produced this stealth_tag
        let expected_tag = compute_stealth_tag(shared_secret, recipient);
        assert(expected_tag == stealth_tag, "invalid stealth proof");

        // Phase A.2: `compute_stealth_recipient_hash` now matches the oxide
        // shape `(shared_secret, recipient, portal, chain_id)` and recomputes
        // the stealth tag internally. The `nonce` and `stealth_tag` params on
        // `claim_private` are dropped in Phase B; for now they remain on the
        // surface but no longer feed the on-chain commitment.
        let _ = nonce; // retained on the function signature; consumed in Phase B
        let recipient_hash = compute_stealth_recipient_hash(
            shared_secret,
            recipient,
            config.portal,
            config.l1_chain_id,
        );

        let content_hash = get_claim_content_hash(recipient_hash, amount);

        self.context.consume_l1_to_l2_message(
            content_hash,
            CONSTANT_SECRET,
            config.portal,
            message_leaf_index,
        );

        self.call(ObsidionToken::at(token).mint_to_private(recipient, amount));
    }

    // =========================================================================
    // Withdraw (Exit) Functions (L2->L1)
    // =========================================================================

    /// Burns tokens from the caller's private balance and emits an L2->L1 message.
    #[external("private")]
    fn exit_to_l1_private(l1_recipient: EthAddress, amount: u128, authwit_nonce: Field) {
        let config = self.storage.config.read();
        let token = self.storage.token.read();

        let content = get_withdraw_content_hash(l1_recipient, amount);
        self.context.message_portal(config.portal, content);

        self.call(ObsidionToken::at(token).burn_private(
            self.msg_sender(),
            amount,
            authwit_nonce,
        ));
    }
}

mod config;
mod content_hash;

/// Obsidion Token Bridge - L2 contract for claiming bridged tokens
///
/// This bridge uses the NO_SECRET design with recipientHash authorization.
/// Security relies on the contentHash binding recipient + salt + nonce + amount
/// into a value that can only be reproduced by someone who knows the ECDH
/// shared secret with the gateway's resolver key.
use aztec::macros::aztec;

#[aztec]
pub contract ObsidionTokenBridge {
    use crate::config::Config;
    use crate::content_hash::{
        compute_recipient_hash, CONSTANT_SECRET, get_claim_content_hash, get_withdraw_content_hash,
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

    /// Claim bridged tokens to a private balance.
    ///
    /// The caller must already know `salt` - the ECDH shared secret between
    /// the gateway's ephemeral key and the recipient's resolver key. The
    /// `sweep_nonce` discriminates between multiple L1->L2 messages emitted
    /// by the same StealthDeposit (constructor sweep = 0, sweep() calls
    /// increment 1, 2, ...).
    ///
    /// Re-deriving recipient_hash + content_hash from first principles is
    /// the gate: only someone who knows (recipient, salt, amount, sweep_nonce)
    /// can reproduce a matching content_hash and consume the L1->L2 message.
    #[external("private")]
    fn claim_private(
        recipient: AztecAddress,
        amount: u128,
        salt: Field,
        sweep_nonce: u64,
        message_leaf_index: Field,
    ) {
        let config = self.storage.config.read();
        let token = self.storage.token.read();

        let recipient_hash =
            compute_recipient_hash(config.portal, recipient, salt, config.l1_chain_id);

        let content_hash = get_claim_content_hash(recipient_hash, amount, sweep_nonce);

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

        self.call(ObsidionToken::at(token).burn_private(self.msg_sender(), amount, authwit_nonce));
    }
}

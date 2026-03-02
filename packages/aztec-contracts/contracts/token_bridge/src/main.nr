mod config;
mod content_hash;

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
/// ## Mutable Config
/// Config is mutable to break circular deployment dependency with Token contract.
/// Deploy bridge first, deploy token with bridge as minter, then set_token on bridge.
use aztec::macros::aztec;

#[aztec]
pub contract ObsidionTokenBridge {
    use crate::config::Config;
    use crate::content_hash::{
        compute_recipient_hash, get_claim_content_hash, get_withdraw_content_hash, CONSTANT_SECRET,
    };

    use aztec::{
        protocol::{address::{AztecAddress, EthAddress}, traits::ToField},
        state_vars::PublicMutable,
        oracle::{
            logging::{debug_log, debug_log_format},
        },
    };

    use token::Token;
    use l1_send_to_email_interface::L1SendToEmail;

    use aztec::macros::{functions::{external, initializer, only_self, view}, storage::storage};

    /// Storage structure - using PublicMutable to allow admin updates
    #[storage]
    struct Storage<Context> {
        config: PublicMutable<Config, Context>,
    }

    /// Initialize the bridge
    /// @param admin The admin address (can update config)
    /// @param token The L2 token contract address (can be ZERO initially, set later via set_token)
    /// @param portal The L1 portal contract address
    /// @param l1_chain_id The L1 chain ID (for recipient hash computation)
    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress, token: AztecAddress, portal: EthAddress, l1_chain_id: Field) {
        self.storage.config.write(Config { admin, token, portal, l1_chain_id });
    }

    // =========================================================================
    // Admin Functions - Config Updates
    // =========================================================================

    /// Set the token address (admin only)
    /// Use this after deploying token with bridge as minter
    #[external("public")]
    fn set_token(new_token: AztecAddress) {
        let config = self.storage.config.read();
        assert(self.msg_sender().eq(config.admin), "only admin");
        self.storage.config.write(Config {
            admin: config.admin,
            token: new_token,
            portal: config.portal,
            l1_chain_id: config.l1_chain_id,
        });
    }

    /// Set the portal address (admin only)
    #[external("public")]
    fn set_portal(new_portal: EthAddress) {
        let config = self.storage.config.read();
        assert(self.msg_sender().eq(config.admin), "only admin");
        self.storage.config.write(Config {
            admin: config.admin,
            token: config.token,
            portal: new_portal,
            l1_chain_id: config.l1_chain_id,
        });
    }

    /// Set the L1 chain ID (admin only)
    #[external("public")]
    fn set_l1_chain_id(new_l1_chain_id: Field) {
        let config = self.storage.config.read();
        assert(self.msg_sender().eq(config.admin), "only admin");
        self.storage.config.write(Config {
            admin: config.admin,
            token: config.token,
            portal: config.portal,
            l1_chain_id: new_l1_chain_id,
        });
    }

    /// Transfer admin to a new address (admin only)
    #[external("public")]
    fn set_admin(new_admin: AztecAddress) {
        let config = self.storage.config.read();
        assert(self.msg_sender().eq(config.admin), "only admin");
        self.storage.config.write(Config {
            admin: new_admin,
            token: config.token,
            portal: config.portal,
            l1_chain_id: config.l1_chain_id,
        });
    }

    // =========================================================================
    // View Functions
    // =========================================================================

    /// Get the bridge configuration (public view)
    #[external("public")]
    #[view]
    fn get_config() -> Config {
        self.storage.config.read()
    }

    /// Get the token address
    #[external("public")]
    #[view]
    fn get_token() -> AztecAddress {
        self.storage.config.read().token
    }

    /// Get the portal address
    #[external("public")]
    #[view]
    fn get_portal() -> EthAddress {
        self.storage.config.read().portal
    }

    /// Get the admin address
    #[external("public")]
    #[view]
    fn get_admin() -> AztecAddress {
        self.storage.config.read().admin
    }

    // =========================================================================
    // Internal Assertion Functions (for private function validation)
    // =========================================================================

    /// Assert config values match expected (called from private functions via enqueue)
    /// This ensures private functions use the actual on-chain config
    #[external("public")]
    #[only_self]
    fn assert_config(expected_token: AztecAddress, expected_portal: EthAddress, expected_l1_chain_id: Field) {
        let config = self.storage.config.read();
        assert(config.token.eq(expected_token), "token mismatch");
        assert(config.portal.eq(expected_portal), "portal mismatch");
        assert(config.l1_chain_id == expected_l1_chain_id, "l1_chain_id mismatch");
    }

    // =========================================================================
    // Claim Functions
    // =========================================================================

    /// Claim bridged tokens to a private balance (PERMISSIONLESS)
    ///
    /// ## How it works (NO_SECRET design)
    ///
    /// 1. Computes recipientHash from (portal, recipient, derivation_index, l1_chain_id)
    /// 2. Computes contentHash from (recipientHash, amount)
    /// 3. Consumes L1-to-L2 message using CONSTANT_SECRET = 0
    /// 4. Mints tokens to the specified recipient
    ///
    /// ## Security
    ///
    /// This is permissionless - anyone can call claim() with the correct parameters.
    /// Security is guaranteed by:
    /// - Layer 1: Only this contract can consume messages (protocol enforced)
    /// - Layer 2: contentHash includes recipientHash - wrong recipient = wrong hash = fails
    /// - Config assertion: Enqueued public call verifies config values match
    ///
    /// ## Privacy
    ///
    /// - The recipient address is NOT revealed on L2 (private function)
    /// - The amount is visible (same as standard private bridges)
    /// - Multiple deposits with different derivation_index are unlinkable on L2
    ///
    /// @param token The token address (passed in, verified via enqueue)
    /// @param portal The portal address (passed in, verified via enqueue)
    /// @param l1_chain_id The L1 chain ID (passed in, verified via enqueue)
    /// @param recipient The Aztec address to mint tokens to
    /// @param amount The amount of tokens to mint
    /// @param derivation_index The EOA derivation index (part of recipientHash preimage)
    /// @param message_leaf_index The L1-to-L2 message leaf index
    #[external("private")]
    fn claim_private(
        token: AztecAddress,
        portal: EthAddress,
        l1_chain_id: Field,
        // this recipinet address kinda acts as secret only known by relayer and user,
        // making it harder for attacker to compute correct content hash
        recipient: AztecAddress, // for our version, this will be the paylink address
        amount: u128,
        derivation_index: u64,
        message_leaf_index: Field,
        commitment : Field,
        from_claimable: u64,
        until_claimable: u64,
        registry_address : AztecAddress, // PLACEHOLDER
    ) {
        // Enqueue config assertion - verifies passed values match actual config
        // This runs in the public phase and reverts the entire tx if mismatched
        self.enqueue_self.assert_config(token, portal, l1_chain_id);

        // Compute recipient hash (binds claim to specific recipient + derivation_index)
        let recipient_hash = compute_recipient_hash(
            portal,
            recipient,
            derivation_index,
            l1_chain_id,
        );

        // Compute content hash (must match L1 portal's format)
        // sha256ToField(selector("claim(bytes32,uint256)") || recipientHash || amount)
        let content_hash = get_claim_content_hash(recipient_hash, amount);

        // Consume L1-to-L2 message using CONSTANT_SECRET = 0
        // Aztec protocol internally computes hash(0) and verifies against L1 message's secretHash
        // Security comes from contentHash verification, not secret knowledge
        self.context.consume_l1_to_l2_message(
            content_hash,
            CONSTANT_SECRET,
            portal,
            message_leaf_index,
        );

        //call the contrustor of the paylink contract
        self.call(L1SendToEmail::at(recipient).constructor(amount, commitment, token, registry_address, from_claimable, until_claimable));

        // Mint tokens to recipient's private balance
        // Bridge must be set as minter on the token contract
        self.call(Token::at(token).mint_to_private(recipient, amount));
    }

    /// Claim bridged tokens to a public balance (PERMISSIONLESS)
    ///
    /// Same authorization as claim_private, but mints to public balance.
    /// Use this when privacy is not required or for public balances.
    ///
    /// @param recipient The Aztec address to mint tokens to
    /// @param amount The amount of tokens to mint
    /// @param derivation_index The EOA derivation index (part of recipientHash preimage)
    /// @param message_leaf_index The L1-to-L2 message leaf index
    #[external("public")]
    fn claim_public(
        recipient: AztecAddress,
        amount: u128,
        derivation_index: u64,
        message_leaf_index: Field,
    ) {
        let config = self.storage.config.read();

        // Compute recipient hash
        let recipient_hash = compute_recipient_hash(
            config.portal,
            recipient,
            derivation_index,
            config.l1_chain_id,
        );

        // Compute content hash
        let content_hash = get_claim_content_hash(recipient_hash, amount);

        // Consume L1-to-L2 message using CONSTANT_SECRET = 0
        self.context.consume_l1_to_l2_message(
            content_hash,
            CONSTANT_SECRET,
            config.portal,
            message_leaf_index,
        );

        // Mint tokens to recipient's public balance
        self.call(Token::at(config.token).mint_to_public(recipient, amount));
    }

    // =========================================================================
    // Withdraw (Exit) Functions (L2->L1)
    // =========================================================================

    /// Burns tokens from the caller and emits an L2->L1 message to the portal.
    ///
    /// The emitted message can be consumed by `ObsidionTokenPortal.withdraw(...)` on L1, transferring funds
    /// from the portal to the given `l1_recipient`.
    ///
    /// Option A: permissionless sweep
    /// - The content hash commits `caller_on_l1 = 0x0`, so ANY relayer can execute the L1 withdrawal
    ///   without being able to redirect funds.
    ///
    /// Requires the caller to approve the bridge to burn tokens on their behalf (AuthWit pattern).
    #[external("public")]
    fn exit_to_l1_public(l1_recipient: EthAddress, amount: u128, authwit_nonce: Field) {
        let config = self.storage.config.read();

        // Send an L2->L1 message to the configured portal
        let content = get_withdraw_content_hash(l1_recipient, amount);
        self.context.message_portal(config.portal, content);

        // Burn tokens from caller's public balance
        self.call(Token::at(config.token).burn_public(
            self.msg_sender(),
            amount,
            authwit_nonce,
        ));
    }

    /// Private variant of exit_to_l1_public.
    ///
    /// Uses the same permissionless sweep design (caller_on_l1 = 0x0), but burns from the caller's private balance.
    /// For mutable config safety, we require the caller to pass (token, portal, l1_chain_id) and enqueue a public
    /// assertion that they match on-chain config (same pattern as claim_private).
    #[external("private")]
    fn exit_to_l1_private(
        token: AztecAddress,
        portal: EthAddress,
        l1_chain_id: Field,
        l1_recipient: EthAddress,
        amount: u128,
        authwit_nonce: Field,
    ) {
        // Enqueue config assertion - verifies passed values match actual config
        self.enqueue_self.assert_config(token, portal, l1_chain_id);

        // Send an L2->L1 message to the portal (verified by enqueue)
        let content = get_withdraw_content_hash(l1_recipient, amount);
        self.context.message_portal(portal, content);

        debug_log_format("exit_to_l1_private.portal: {}", [self.msg_sender().to_field()]);
        debug_log_format("amount: {}", [amount.to_field()]);
        debug_log_format("authwit_nonce: {}", [authwit_nonce.to_field()]);

        // Burn tokens from caller's private balance
        self.call(Token::at(token).burn_private(
            self.msg_sender(),
            amount,
            authwit_nonce,
        ));
    }
}

mod balance_set_receipt;
mod content_hash;
mod parity_tests;

/// Obsidion Token Bridge -- consolidated L2 bridge + token.
///
/// Phase B of the oxide-interop refactor (docs/plans/oxide-interop-refactor.md
/// section 8.2) consolidates the previous separate `obsidion_token` contract
/// into this bridge. The bridge now owns `balances` directly at storage slot 3
/// (matching oxide's `AssertedTokenContract`). Function signatures and storage
/// layout match oxide; internal note format stays obsidion's `UintNote` during
/// this refactor -- swapping to oxide's `AssertedNote` is a follow-up.
///
/// ## NO_SECRET design
/// L1 -> L2 messages use `CONSTANT_SECRET = 0`. Security comes from the
/// `content_hash` binding the message to a specific recipient via
/// `recipient_hash`. See `content_hash.nr` for the byte layout.
use aztec::macros::aztec;

#[aztec]
pub contract ObsidionTokenBridge {
    use crate::balance_set_receipt::BalanceSetReceipt;
    use crate::content_hash::{
        CONSTANT_SECRET, compute_stealth_recipient_hash,
        get_claim_content_hash, get_withdraw_content_hash,
    };

    use aztec::{
        macros::{functions::{external, initializer}, storage::storage},
        messages::message_delivery::MessageDelivery,
        protocol::address::{AztecAddress, EthAddress},
        state_vars::{Map, Owned, PublicImmutable, PublicMutable},
    };

    #[storage]
    struct Storage<Context> {
        portal_address: PublicImmutable<EthAddress, Context>,
        balances: Owned<BalanceSetReceipt<Context>, Context>,
        approved_signers: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    /// Initialize the bridge with its L1 portal counterpart. L1 chain id is
    /// read from `self.context.chain_id()` at call time (matches oxide).
    #[external("public")]
    #[initializer]
    fn constructor(portal_address: EthAddress) {
        self.storage.portal_address.initialize(portal_address);
    }

    // =========================================================================
    // L1 -> L2 claim
    // =========================================================================

    /// Consume one L1->L2 claim message and credit `amount` to `recipient`'s
    /// private balance. The caller must know `shared_secret` -- the depositor
    /// derived `recipientHash` from the same secret, so a wrong secret yields
    /// a content hash that does not exist in the inbox and
    /// `consume_l1_to_l2_message` reverts. See section 3.3 of the plan.
    #[external("private")]
    fn claim(
        recipient: AztecAddress,
        amount: u128,
        shared_secret: Field,
        message_leaf_index: Field,
    ) {
        let portal = self.storage.portal_address.read();

        let recipient_hash = compute_stealth_recipient_hash(
            shared_secret,
            recipient,
            portal,
            self.context.chain_id(),
        );

        let content_hash = get_claim_content_hash(recipient_hash, amount);

        self.context.consume_l1_to_l2_message(
            content_hash,
            CONSTANT_SECRET,
            portal,
            message_leaf_index,
        );

        self.storage.balances.at(recipient).add(amount).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
    }

    // =========================================================================
    // L2 -> L1 withdraw
    // =========================================================================

    /// Burn `amount` from `from`'s private balance and emit an L2->L1 message
    /// that `TEEPortal.withdraw` will consume. The caller's PXE must own
    /// enough notes under `from` to cover `amount`.
    ///
    /// Note: post-consolidation (section 8.3) the bridge holds the balance
    /// state directly, so burn-via-authwit is no longer needed -- `from` is
    /// the caller and the burn is internal.
    #[external("private")]
    fn withdraw(from: AztecAddress, l1_recipient: EthAddress, amount: u128) {
        assert(from == self.msg_sender(), "caller must be sender");

        let portal = self.storage.portal_address.read();

        // `sub` pops notes summing to >= amount and inserts a change note for
        // the remainder. The change-note insertion is `deliver`-ed via the
        // standard onchain-constrained path.
        self.storage.balances.at(from).sub(amount).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );

        let content_hash = get_withdraw_content_hash(l1_recipient, amount);
        self.context.message_portal(portal, content_hash);
    }

    // =========================================================================
    // Private transfer (consolidated from obsidion_token)
    // =========================================================================

    /// Move `amount` from `from`'s private balance to `to`'s private balance.
    /// Caller must equal `from` (no authwit / cross-contract path
    /// post-consolidation).
    #[external("private")]
    fn transfer(from: AztecAddress, to: AztecAddress, amount: u128) {
        assert(from == self.msg_sender(), "caller must be sender");
        assert(!from.eq(to), "no self-send");

        self.storage.balances.at(from).sub(amount).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
        self.storage.balances.at(to).add(amount).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
    }

    // =========================================================================
    // View
    // =========================================================================

    #[external("utility")]
    unconstrained fn balance_of_private(owner: AztecAddress) -> u128 {
        self.storage.balances.at(owner).balance_of()
    }

    // =========================================================================
    // L1 -> L2 signer registration (STUB -- Phase B leaves the surface in
    // place; body lands with the TEE attestation follow-up per section 5)
    // =========================================================================

    /// Consume an L1->L2 registration message emitted by `TEEPortal.addTee`
    /// and approve `(pub_key_x, pub_key_y)` as an L2 signer. Stub for now --
    /// the function exists with the correct signature so codegen + ABI stay
    /// stable (plan section 5). Body will land alongside the TEE attestation
    /// work.
    #[external("public")]
    fn consume_signer_registration(
        tee: EthAddress,
        pub_key_x: Field,
        pub_key_y: Field,
        message_leaf_index: Field,
    ) {
        // Silence "unused parameter" warnings until the real body lands.
        let _ = tee;
        let _ = pub_key_x;
        let _ = pub_key_y;
        let _ = message_leaf_index;
        let _ = self.storage.approved_signers;
        assert(false, "consume_signer_registration: not implemented");
    }
}

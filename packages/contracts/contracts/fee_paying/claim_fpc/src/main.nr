mod config;
mod eligibility;
mod gas;
mod notes;

use aztec::macros::aztec;

/// Campaign fee-paying contract, gated by the oxide Registry's NameClaim.
///
/// The FPC is the transaction entrypoint (`from: NO_FROM`) and controls the whole callstack --
/// only whitelisted calls are dispatchable, which is the griefing defense. Eligibility is the
/// unchanged domain-owner NameClaim signature plus the user's bootstrap-key signature binding
/// their L2 account: the bootstrap key CREATE2-derives the claimed OxideAccount, so the same
/// witness set is reconstructible from the master secret + public L1 across rollup migrations.
///
/// There are two entrypoints -- `subscribe_with_name_claim` (first tx) and `sponsor` (every later
/// one) -- and everything they can pay for is a whitelisted call in their batch, including this
/// contract's own `broadcast_sipa_with_proof`. Capability therefore composes through the whitelist
/// rather than through new entrypoints, and each batched call is its own circuit, so a batch pays
/// only for what it carries.
///
/// ALL configuration is fixed at deployment (one PublicImmutable read per entrypoint). No admin,
/// no setters: the FPC self-limits by its fee-juice funding, and constants change by deploying a
/// new FPC.
#[aztec]
pub contract ClaimFPC {
    use crate::config::{assert_call_whitelisted, ClassWitness, Config};
    use crate::eligibility::{
        binding_digest, derive_oxide_account, eth_address_from_pubkey, eth_address_to_field,
        field_to_eth_address, fields_to_bytes32, name_claim_digest,
    };
    use crate::gas::{overhead_max_fee, OverheadGas};
    use crate::notes::{refresh_subscription_note, SubscriptionNote};

    use aztec::{
        authwit::entrypoint::FunctionCall,
        macros::{
            functions::{allow_phase_change, external, initializer, internal, only_self},
            storage::storage,
        },
        messages::delivery::MessageDelivery,
        note::note_getter_options::NoteGetterOptions,
        protocol::{
            address::{AztecAddress, EthAddress},
            constants::FEE_JUICE_ADDRESS,
            hash::poseidon2_hash_with_separator,
            traits::ToField,
        },
        state_vars::{Owned, PrivateSet, PublicImmutable},
    };
    use fee_juice::FeeJuice;
    use fpc_lib::{assert_fresh_epoch_day, MAX_AUTHORIZATION_TTL_SECONDS};
    use oxide_lib::{
        constants::PORTAL_CONSTANT_SECRET, recipient_commitment::compute_recipient_commitment,
    };
    use sipa_broadcaster_contract::SIPABroadcaster;
    use std::verify_proof_with_type;

    global MAX_SPONSORED_CALLS: u32 = 4;

    global DOM_SEP__CLAIM_SUBSCRIPTION: u32 = 1236;
    global DOM_SEP__SIPA_RESOLUTION: u32 = 1238;

    // Recursive proof constants (matching paylink_email / obsidion_fpc).
    global VKEY_SIZE: u32 = 115;
    global PROOF_SIZE: u32 = 458;
    global HONK_IDENTIFIER: u32 = 6;

    /// What either entrypoint costs before any sponsored call -- protocol per-tx gas plus the fixed
    /// side effects both emit: the tx-request nullifier and the entrypoint's own (claim push here,
    /// note pop in `sponsor`), the SubscriptionNote's hash and delivery log, and the fee payer's
    /// public data write. A property of this contract's code, so the circuit charges it from here and
    /// a deploy supplies only the price: no FPC can be configured with a wrong idea of its own
    /// overhead. The `#[abi(fpc_gas)]` export carries the numbers into the compiled artifact, where
    /// the deploy config reads them to derive per-call marginals by subtraction
    /// (packages/contracts/src/claimFpcGas.ts).
    ///
    /// Literals because `#[abi]` exports a global's expression as written. They are pinned by the
    /// sdk's `test/fpc/claimFpc.test.ts`, which sponsors a batch of one side-effect-free call
    /// (metered at zero, so the tx IS the overhead) and asserts the emitted side effects and the
    /// simulated gas, plus the TS metering derivation and measured-table cross-checks in
    /// `claimFpcConfig.ts`.
    #[abi(fpc_gas)]
    global CLAIM_FPC_OVERHEAD_GAS: OverheadGas = OverheadGas { da_gas: 800, l2_gas: 483700 };

    #[storage]
    struct Storage<Context> {
        config: PublicImmutable<Config, Context>,
        subscriptions: Owned<PrivateSet<SubscriptionNote, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(config: Config) {
        self.storage.config.initialize(config);
    }

    /// Claim-gated onboarding: verifies NameClaim eligibility, mints the user's SubscriptionNote,
    /// pays the fee, and dispatches the first sponsored batch. The FPC knows nothing about
    /// accounts: onboarding rides the batch as a whitelisted call to the account class's
    /// no-payload setup entrypoint (`entrypoint_setup_intents_only`), built client-side --
    /// a fresh user needs no funds and no prior tx.
    #[external("private")]
    #[allow_phase_change]
    fn subscribe_with_name_claim(
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        class_witnesses: [ClassWitness; MAX_SPONSORED_CALLS],
        user: AztecAddress,
        name_hash: [u8; 32],
        nonce: [u8; 32],
        deadline: [u8; 32],
        claim_sig: [u8; 64],
        bootstrap_pub_key_x: [u8; 32],
        bootstrap_pub_key_y: [u8; 32],
        binding_sig: [u8; 64],
    ) {
        let (config, batch_max_fee) = self.internal._entrypoint_preamble(calls, class_witnesses);

        // 1. Bootstrap key -> OxideAccount (CREATE2). The account is the claimed L1 identity.
        let bootstrap_addr = eth_address_from_pubkey(bootstrap_pub_key_x, bootstrap_pub_key_y);
        let oxide_account = derive_oxide_account(
            field_to_eth_address(config.factory_address),
            field_to_eth_address(config.implementation_address),
            bootstrap_addr,
        );

        // 2. Domain owner signed NameClaim{name_hash, oxide_account, nonce, deadline} -- verified
        // against the pubkey pinned in config. `deadline`
        // is signed data only, NEVER enforced: after a rollup migration every deadline is long
        // expired and the witness set must still reconstruct (replay is bounded by the nullifier,
        // fresh per rollup version).
        let claim_digest = name_claim_digest(
            fields_to_bytes32(
                config.registry_domain_separator_hi,
                config.registry_domain_separator_lo,
            ),
            name_hash,
            oxide_account,
            nonce,
            deadline,
        );
        assert(
            std::ecdsa_secp256k1::verify_signature(
                fields_to_bytes32(
                    config.domain_owner_pub_key_x_hi,
                    config.domain_owner_pub_key_x_lo,
                ),
                fields_to_bytes32(
                    config.domain_owner_pub_key_y_hi,
                    config.domain_owner_pub_key_y_lo,
                ),
                claim_sig,
                claim_digest,
            ),
            "invalid NameClaim signature",
        );

        // 3. The bootstrap key binds THIS L2 account. Without it, anyone seeing the (public on
        // L1) claim could subscribe their own L2 address against it.
        assert(
            std::ecdsa_secp256k1::verify_signature(
                bootstrap_pub_key_x,
                bootstrap_pub_key_y,
                binding_sig,
                binding_digest(user),
            ),
            "invalid L2 binding signature",
        );

        // 4. One subscription per claimed account (per rollup version). Keyed on the account, not
        // the L2 address (a leaked bootstrap key must not mint unlimited subscriptions across
        // fresh L2 addresses) and not the digest (claim retries differ only in deadline).
        self.context.push_nullifier_unsafe(poseidon2_hash_with_separator(
            [eth_address_to_field(oxide_account)],
            DOM_SEP__CLAIM_SUBSCRIPTION,
        ));

        // This tx is the first use of the first daily window. Inserted before end_setup so the
        // note is non-revertible together with the claim nullifier above: if a future whitelisted
        // call enqueues public work that reverts, the nullifier must not outlive the note -- that
        // would burn the one-per-account claim with no subscription to show for it, permanently.
        self
            .storage
            .subscriptions
            .at(user)
            .insert(
                SubscriptionNote {
                    uses: config.max_daily_tx - 1,
                    refilled_at: self.context.get_anchor_block_header().timestamp(),
                },
            )
            .deliver(MessageDelivery::onchain_unconstrained());

        self.internal._assert_fee_within_max(batch_max_fee);
        self.context.set_as_fee_payer();
        self.context.end_setup();

        self.internal._dispatch_calls(calls);
    }

    /// A follow-up sponsored batch. Identity is the SubscriptionNote itself (only the owner's PXE
    /// can produce it), and the note chain is also the rate limiter via `_consume_subscription`.
    /// A batch carrying only `broadcast_sipa_with_proof` is how every SIPA broadcast past the
    /// first one runs.
    #[external("private")]
    #[allow_phase_change]
    fn sponsor(
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        class_witnesses: [ClassWitness; MAX_SPONSORED_CALLS],
        user: AztecAddress,
    ) {
        let (config, batch_max_fee) = self.internal._entrypoint_preamble(calls, class_witnesses);

        let anchor_ts = self.context.get_anchor_block_header().timestamp();
        self.internal._consume_subscription(
            user,
            config.max_daily_tx,
            config.refill_period,
            anchor_ts,
        );

        // Proven-but-unmined batches stay valid only briefly (mempool hygiene; the note chain
        // already serializes a user's sponsored txs).
        self.context.set_expiration_timestamp(anchor_ts + MAX_AUTHORIZATION_TTL_SECONDS);

        self.internal._assert_fee_within_max(batch_max_fee);
        self.context.set_as_fee_payer();
        self.context.end_setup();

        self.internal._dispatch_calls(calls);
    }

    /// Proof-gated SIPA self-broadcast, dispatched as a BATCHED CALL rather than an entrypoint of
    /// its own: a user-side resolution proof (sipa_user_resolution, VK pinned in config) binds the
    /// sponsored note content to a derivation only the recipient's stealth key can produce, and the
    /// resolution is single-use (recipient-hash nullifier). No user signature is involved anywhere.
    ///
    /// Quota, fee payment and phase handling belong to the dispatching entrypoint, so this composes
    /// with BOTH of them without either knowing anything about SIPA: `subscribe_with_name_claim`
    /// bundles a first-ever broadcast with the subscription and account setup in ONE tx, `sponsor`
    /// carries every later one. Being its own circuit is the point -- the recursive verify never
    /// lands in the same circuit as subscribe's keccaks and secp256k1 verifies, so a batch without
    /// a SIPA broadcast pays nothing for one.
    ///
    /// `#[only_self]` is the access control: reachable solely through a whitelisted dispatch from
    /// one of this contract's own entrypoints, which have already gated on eligibility.
    ///
    /// `user` rides this call's own args, which the dispatching entrypoint sees only as an opaque
    /// args_hash -- so the account whose quota paid and the account receiving the note need not be
    /// the same. Deliberate: the proof binds `user` to a stealth key the sender must hold anyway,
    /// and the quota spent is their own, so the looseness buys nothing an attacker wants.
    ///
    /// `deposit_pool` / `deposit_fee_store` are resolver metadata the proof does not cover; junk
    /// values only hurt the user's own deposit.
    #[external("private")]
    #[only_self]
    fn broadcast_sipa_with_proof(
        user: AztecAddress,
        message_secret: Field,
        recovery_address: EthAddress,
        deposit_pool: EthAddress,
        deposit_fee_store: EthAddress,
        user_pub_key: [Field; 4], // xlo, xhi, ylo, yhi -- the circuit's K1Point serialization
        day: u32,
        proof: [Field; PROOF_SIZE],
        vkey: [Field; VKEY_SIZE],
    ) {
        let config = self.storage.config.read();

        // Binds the sponsored note content to the proof: publics[0] is this hash.
        let recipient_hash = compute_recipient_commitment(message_secret, user);

        verify_proof_with_type(
            vkey,
            proof,
            [
                recipient_hash,
                recovery_address.to_field(),
                user_pub_key[0],
                user_pub_key[1],
                user_pub_key[2],
                user_pub_key[3],
                user.to_field(),
                config.sipa_resolver_pub_key_x_lo,
                config.sipa_resolver_pub_key_x_hi,
                config.sipa_resolver_pub_key_y_lo,
                config.sipa_resolver_pub_key_y_hi,
                day as Field,
            ],
            config.sipa_vkey_hash,
            HONK_IDENTIFIER,
        );

        // Tightens the tx expiration the entrypoint set (the context keeps the minimum).
        assert_fresh_epoch_day(self.context, day);

        // One broadcast per resolution (a resolution is single-use).
        self.context.push_nullifier_unsafe(poseidon2_hash_with_separator(
            [recipient_hash],
            DOM_SEP__SIPA_RESOLUTION,
        ));

        // Resweepable, as oxide's own CCIP resolutions are: a self-broadcast address that receives
        // a second deposit stays sweepable instead of needing the recovery flow. The flag is part
        // of the SIPA's CREATE2 commitment, so clients must predict the address with it set
        // (`SELF_BROADCAST_RESWEEPABLE`).
        SIPABroadcaster::at(config.sipa_broadcaster)
            .broadcast_sipa(
                user,
                message_secret,
                recovery_address,
                deposit_pool,
                deposit_fee_store,
                true,
            )
            .call(self.context);
    }

    /// Claim a pending Fee Juice L1->L2 deposit into THIS contract's Fee Juice balance -- the L2
    /// leg of the FPC funding pipeline (the L1 FPCFunder swaps skimmed portal fees to AZTEC and
    /// deposits them to this contract through the canonical Fee Juice Portal). Callable by anyone
    /// and takes no authorization: the message recipient is this contract and the claim secret is
    /// the oxide public constant (`PORTAL_CONSTANT_SECRET`), so the caller can redirect nothing --
    /// a griefing caller can only pay gas to top the FPC up. The wallet auto-triggers it as a
    /// sponsored batch leg (whitelisted BY_SELF) when the FPC's balance runs low, so the FPC
    /// refuels itself with no funded account anywhere.
    ///
    /// The protocol FeeJuice contract consumes the L1->L2 message (nullifying it, so a second
    /// claim of the same `message_leaf_index` fails) and enqueues the public
    /// `_increase_public_balance(this, amount)` that credits the balance.
    #[external("private")]
    fn claim_fee_juice(amount: u128, message_leaf_index: Field) {
        FeeJuice::at(FEE_JUICE_ADDRESS)
            .claim(self.context.this_address(), amount, PORTAL_CONSTANT_SECRET, message_leaf_index)
            .call(self.context);
    }

    /// Pop the user's SubscriptionNote, spend one use (or refill), and re-insert. A stale-anchor
    /// game is impossible: the popped note only exists in anchors at or after its insertion, so
    /// elapsed chain time is genuine.
    #[internal("private")]
    fn _consume_subscription(
        user: AztecAddress,
        max_daily_tx: u32,
        refill_period: u64,
        anchor_ts: u64,
    ) {
        let options = NoteGetterOptions::new().set_limit(1);
        let subscriptions = self.storage.subscriptions.at(user).pop_notes(options);
        assert(subscriptions.len() > 0, "No active subscription for this user");
        let refreshed =
            refresh_subscription_note(subscriptions.get(0), anchor_ts, max_daily_tx, refill_period);
        self.storage.subscriptions.at(user).insert(refreshed).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }

    /// Shared entrypoint gate: top-of-stack, every non-empty call whitelisted (including legs back
    /// into this contract). Returns the config (one historical read) and the batch fee cap: this
    /// contract's own `CLAIM_FPC_OVERHEAD_GAS` priced at the config's sponsored fee-per-gas (once,
    /// whatever the batch shape) plus the SUM of the matched entries' marginal max_fees -- each call
    /// brings its own budget and batches compose.
    #[internal("private")]
    fn _entrypoint_preamble(
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        class_witnesses: [ClassWitness; MAX_SPONSORED_CALLS],
    ) -> (Config, u128) {
        assert(
            self.context.maybe_msg_sender() == Option::none(),
            "msg_sender must be none for sponsored calls",
        );
        let config = self.storage.config.read();
        assert(!calls[0].target_address.is_zero(), "primary call must be set");

        let mut batch_max_fee: u128 = overhead_max_fee(
            CLAIM_FPC_OVERHEAD_GAS,
            config.max_fee_per_da_gas,
            config.max_fee_per_l2_gas,
        );
        for i in 0..MAX_SPONSORED_CALLS {
            let call = calls[i];
            if !call.target_address.is_zero() {
                let entry_max_fee = assert_call_whitelisted(
                    call.target_address,
                    call.function_selector.to_field(),
                    call.is_public,
                    class_witnesses[i],
                    self.context.this_address(),
                    config,
                );
                batch_max_fee += entry_max_fee;
            }
        }
        (config, batch_max_fee)
    }

    /// Dispatch the whitelisted batch, in order. Nothing is special-cased: the account's
    /// `authorize_intents` / `entrypoint_setup_intents_only` and this contract's own
    /// `broadcast_sipa_with_proof` all ride it as whitelisted calls, built client-side.
    #[internal("private")]
    fn _dispatch_calls(calls: [FunctionCall; MAX_SPONSORED_CALLS]) {
        for i in 0..MAX_SPONSORED_CALLS {
            let call = calls[i];
            if !call.target_address.is_zero() {
                // No public dispatch: a public call runs the function in its args_hash, which
                // the whitelist can't bind (the preamble already rejects public). hide_msg_sender
                // is public-only, so it must be off.
                assert(!call.is_public, "sponsored calls must be private");
                assert(
                    !call.hide_msg_sender,
                    "hide_msg_sender is only available for public calls",
                );
                let _result = self.context.call_private_function_with_args_hash(
                    call.target_address,
                    call.function_selector,
                    call.args_hash,
                    call.is_static,
                );
            }
        }
    }

    /// Private fee cap: asserting in private means an over-limit tx cannot even be proven, so the
    /// FPC can never be forced to pay more than the whitelist allows.
    #[internal("private")]
    fn _assert_fee_within_max(max_fee: u128) {
        let gas_settings = self.context.gas_settings();
        let total_gas = gas_settings.gas_limits + gas_settings.teardown_gas_limits;
        let max_possible_fee: u128 = (total_gas.da_gas as u128)
            * gas_settings.max_fees_per_gas.fee_per_da_gas
            + (total_gas.l2_gas as u128) * gas_settings.max_fees_per_gas.fee_per_l2_gas;
        assert(max_possible_fee <= max_fee, "Gas settings exceed whitelist max_fee");
    }

    /// Whether `user` holds a subscription note in THIS instance. Distinct from
    /// `get_subscription_uses`, whose 0 means either "no note" or "note exhausted until the next
    /// refill" -- a caller deciding between `subscribe_with_name_claim` and `sponsor` must not
    /// conflate those: subscribing over a live note re-nullifies a spent nullifier and reverts.
    /// Subscriptions live in this contract's storage, so a redeployed ClaimFPC answers false for
    /// everyone.
    #[external("utility")]
    unconstrained fn has_subscription(user: AztecAddress) -> pub bool {
        let options = aztec::note::note_viewer_options::NoteViewerOptions::new().set_limit(1);
        self.storage.subscriptions.at(user).view_notes(options).len() > 0
    }

    /// Remaining sponsored txs for `user`; 0 when no subscription exists.
    #[external("utility")]
    unconstrained fn get_subscription_uses(user: AztecAddress) -> pub u32 {
        let options = aztec::note::note_viewer_options::NoteViewerOptions::new().set_limit(1);
        let notes = self.storage.subscriptions.at(user).view_notes(options);
        if notes.len() > 0 {
            notes.get_unchecked(0).uses
        } else {
            0
        }
    }

    #[external("utility")]
    unconstrained fn get_config() -> pub Config {
        self.storage.config.read()
    }
}

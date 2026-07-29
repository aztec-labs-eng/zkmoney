mod config;
mod eligibility;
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
    use crate::notes::SubscriptionNote;

    use aztec::{
        authwit::entrypoint::FunctionCall,
        context::PrivateContext,
        macros::{
            functions::{allow_phase_change, external, initializer, internal},
            storage::storage,
        },
        messages::delivery::MessageDelivery,
        note::note_getter_options::NoteGetterOptions,
        protocol::{
            address::{AztecAddress, EthAddress},
            hash::poseidon2_hash_with_separator,
            traits::ToField,
        },
        state_vars::{Owned, PrivateSet, PublicImmutable, StateVariable},
    };
    use fpc_lib::MAX_AUTHORIZATION_TTL_SECONDS;
    use oxide_lib::recipient_hash::compute_recipient_hash;
    use sipa_broadcaster_contract::SIPABroadcaster;
    use std::verify_proof_with_type;

    global MAX_SPONSORED_CALLS: u32 = 4;

    global DOM_SEP__CLAIM_SUBSCRIPTION: u32 = 1236;
    global DOM_SEP__SIPA_RESOLUTION: u32 = 1238;
    global DOM_SEP__SIPA_DAILY_BROADCAST: u32 = 1239;

    // Recursive proof constants (matching paylink_email / obsidion_fpc).
    global VKEY_SIZE: u32 = 115;
    global PROOF_SIZE: u32 = 458;
    global HONK_IDENTIFIER: u32 = 6;

    global MAX_AUTHORIZATION_TTL_SECONDS: u64 = 3600;
    global SECONDS_IN_DAY: u64 = 86400;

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

        self.internal._assert_fee_within_max(batch_max_fee);
        self.context.set_as_fee_payer();
        self.context.end_setup();

        // This tx is the first use of the first daily window.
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

        self.internal._dispatch_calls(calls);
    }

    /// A follow-up sponsored batch. Identity is the SubscriptionNote itself (only the owner's PXE
    /// can produce it), and the note chain is also the rate limiter: each batch pops the note and
    /// re-inserts it with one fewer use; an exhausted note refills to the daily cap once the
    /// configured refill period of chain time has passed since its last refill. The check cannot be gamed with
    /// a stale anchor: the popped note only exists in anchors at or after its insertion, so
    /// anchor_ts - refilled_at is genuine chain-time elapsed.
    #[external("private")]
    #[allow_phase_change]
    fn sponsor(
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        class_witnesses: [ClassWitness; MAX_SPONSORED_CALLS],
        user: AztecAddress,
    ) {
        let (config, batch_max_fee) = self.internal._entrypoint_preamble(calls, class_witnesses);

        let anchor_ts = self.context.get_anchor_block_header().timestamp();

        let options = NoteGetterOptions::new().set_limit(1);
        let subscriptions = self.storage.subscriptions.at(user).pop_notes(options);
        assert(subscriptions.len() > 0, "No active subscription for this user");
        let subscription = subscriptions.get(0);
        let refreshed = if subscription.uses > 0 {
            SubscriptionNote { uses: subscription.uses - 1, refilled_at: subscription.refilled_at }
        } else {
            assert(
                anchor_ts >= subscription.refilled_at + config.refill_period,
                "daily allowance exhausted",
            );
            SubscriptionNote { uses: config.max_daily_tx - 1, refilled_at: anchor_ts }
        };
        self.storage.subscriptions.at(user).insert(refreshed).deliver(
            MessageDelivery::onchain_unconstrained(),
        );

        // Proven-but-unmined batches stay valid only briefly (mempool hygiene; the note chain
        // already serializes a user's sponsored txs).
        self.context.set_expiration_timestamp(anchor_ts + MAX_AUTHORIZATION_TTL_SECONDS);

        self.internal._assert_fee_within_max(batch_max_fee);
        self.context.set_as_fee_payer();
        self.context.end_setup();

        self.internal._dispatch_calls(calls);
    }

    /// Proof-gated SIPA self-broadcast: eligibility is a user-side resolution proof
    /// (sipa_user_resolution circuit, VK pinned in config) instead of a SubscriptionNote or any
    /// signature. The proof shows `message_secret` is a genuine stealth derivation for `user`
    /// against the config-pinned resolver key; the recipient hash is recomputed from the
    /// arguments, so the sponsored broadcast is exactly the proven resolution. Replay is blocked
    /// per-resolution (recipient-hash nullifier) and volume per-(user, day) by `broadcast_index`.
    /// The FPC cannot read the L1 registry, so eligibility is "anyone who can prove a
    /// derivation" -- the daily cap is the only drain bound. `deposit_pool` / `deposit_fee_store`
    /// are resolver metadata the proof does not cover; junk values only hurt the user's own
    /// deposit.
    #[external("private")]
    #[allow_phase_change]
    fn broadcast_sipa_with_proof(
        user: AztecAddress,
        message_secret: Field,
        recovery_address: EthAddress,
        deposit_pool: EthAddress,
        deposit_fee_store: EthAddress,
        user_pub_key: [Field; 4], // xlo, xhi, ylo, yhi -- the circuit's K1Point serialization
        day: u32,
        broadcast_index: u32,
        proof: [Field; PROOF_SIZE],
        vkey: [Field; VKEY_SIZE],
    ) {
        assert(
            self.context.maybe_msg_sender() == Option::none(),
            "msg_sender must be none for sponsored calls",
        );
        let config = self.storage.config.read();

        // Binds the sponsored note content to the proof: publics[0] is this hash.
        let recipient_hash = compute_recipient_hash(message_secret, user);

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

        assert_fresh_epoch_day(self.context, day);

        // One broadcast per resolution (a resolution is single-use)...
        self.context.push_nullifier_unsafe(poseidon2_hash_with_separator(
            [recipient_hash],
            DOM_SEP__SIPA_RESOLUTION,
        ));
        // ...and a per-(user, day) volume cap.
        assert(
            broadcast_index < config.max_daily_broadcasts,
            "broadcast_index exceeds daily limit",
        );
        self.context.push_nullifier_unsafe(poseidon2_hash_with_separator(
            [day as Field, broadcast_index as Field, user.to_field()],
            DOM_SEP__SIPA_DAILY_BROADCAST,
        ));

        self.internal._assert_fee_within_max(config.sipa_broadcast_max_fee);
        self.context.set_as_fee_payer();
        self.context.end_setup();

        SIPABroadcaster::at(config.sipa_broadcaster)
            .broadcast_sipa(user, message_secret, recovery_address, deposit_pool, deposit_fee_store)
            .call(self.context);
    }

    /// Epoch-day freshness (fpc_lib's date logic on plain `timestamp / 86400` days): the anchor
    /// day, or the adjacent day within an hour of midnight. Caps tx expiration to the earlier of
    /// anchor + TTL and end of the anchor day.
    #[contract_library_method]
    fn assert_fresh_epoch_day(context: &mut PrivateContext, day: u32) {
        let anchor_ts = context.get_anchor_block_header().timestamp();
        let anchor_day = (anchor_ts / SECONDS_IN_DAY) as u32;
        let time_in_day = anchor_ts - (anchor_day as u64) * SECONDS_IN_DAY;

        let is_anchor_day = day == anchor_day;
        // Last hour: accept next day (client clock crossed midnight, anchor hasn't yet).
        let is_next_day = (day == anchor_day + 1)
            & (time_in_day >= SECONDS_IN_DAY - MAX_AUTHORIZATION_TTL_SECONDS);
        // First hour: accept previous day (anchor crossed midnight, client derived moments before).
        let is_prev_day = (day + 1 == anchor_day) & (time_in_day < MAX_AUTHORIZATION_TTL_SECONDS);
        assert(is_anchor_day | is_next_day | is_prev_day, "invalid broadcast day");

        let end_of_anchor_day = ((anchor_day as u64) + 1) * SECONDS_IN_DAY - 1;
        let ttl_expiration = anchor_ts + MAX_AUTHORIZATION_TTL_SECONDS;
        context.set_expiration_timestamp(std::cmp::min(ttl_expiration, end_of_anchor_day));
    }

    /// Shared entrypoint gate: top-of-stack, every non-empty call whitelisted. Returns the config
    /// (one historical read) and the batch fee cap (max over matched entries -- the most
    /// expensive whitelisted call in the batch sets the tx ceiling).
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

        let mut batch_max_fee: u128 = 0;
        for i in 0..MAX_SPONSORED_CALLS {
            let call = calls[i];
            if !call.target_address.is_zero() {
                let entry_max_fee = assert_call_whitelisted(
                    call.target_address,
                    call.function_selector.to_field(),
                    class_witnesses[i],
                    config,
                );
                if entry_max_fee > batch_max_fee {
                    batch_max_fee = entry_max_fee;
                }
            }
        }
        (config, batch_max_fee)
    }

    /// Dispatch the whitelisted batch, in order. Intent authorization is not special-cased:
    /// the account's `authorize_intents` / `entrypoint_setup_intents_only` ride the batch as
    /// whitelisted calls like any other, built client-side.
    #[internal("private")]
    fn _dispatch_calls(calls: [FunctionCall; MAX_SPONSORED_CALLS]) {
        for i in 0..MAX_SPONSORED_CALLS {
            let call = calls[i];
            if !call.target_address.is_zero() {
                if call.is_public {
                    self.context.call_public_function_with_calldata_hash(
                        call.target_address,
                        call.args_hash,
                        call.is_static,
                        call.hide_msg_sender,
                    );
                } else {
                    assert(
                        !call.hide_msg_sender,
                        "Incompatible flag. `hide_msg_sender = true` is only available for public calls.",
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

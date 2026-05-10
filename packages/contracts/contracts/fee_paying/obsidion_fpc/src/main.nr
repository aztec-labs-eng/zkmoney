use aztec::macros::aztec;

#[aztec]
pub contract ObsidionFPC {
    use aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::FunctionCall},
        context::PublicContext,
        macros::{
            functions::{allow_phase_change, external, initializer, internal, view},
            storage::storage,
        },
        protocol::{
            abis::{function_selector::FunctionSelector, gas_settings::GasSettings},
            address::AztecAddress,
            delayed_public_mutable::{
                DelayedPublicMutableValues, ScheduledDelayChange, ScheduledValueChange,
            },
            hash::poseidon2_hash_with_separator,
            traits::ToField,
        },
        state_vars::{DelayedPublicMutable, Map, PublicImmutable, StateVariable},
        utils::WithHash,
    };
    use aztec::keys::getters::get_public_keys;
    use fpc_lib::{assert_fresh_app_attest_approval, verify_app_attest_approval};
    use poseidon::poseidon2::Poseidon2;
    use std::embedded_curve_ops::EmbeddedCurvePoint;
    use std::verify_proof_with_type;

    global TPK_M_HASH_SEP: u32 = 2;

    global GRUMPKIN_CURVE_B: Field = 17;

    global VKEY_SIZE: u32 = 115;
    global PROOF_SIZE: u32 = 500;
    global HONK_IDENTIFIER: u32 = 6;
    global VKEY_HASH_SEP: u32 = 115;
    global CONFIG_UPDATE_DELAY: u64 = 3600;

    /////////////////UPGRADABLE/////////////

    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
        trusted_roots: Map<Field, DelayedPublicMutable<bool, CONFIG_UPDATE_DELAY, Context>, Context>,
        trusted_vkeys: Map<Field, DelayedPublicMutable<bool, CONFIG_UPDATE_DELAY, Context>, Context>,
        max_fee: DelayedPublicMutable<u128, CONFIG_UPDATE_DELAY, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(
        admin: AztecAddress,
        max_fee: u128,
        initial_root_ca_hash: Field,
        initial_vkey_hash: Field,
    ) {
        assert(!admin.is_zero(), "invalid admin");
        self.internal._bootstrap_max_fee(max_fee);
        self.internal._bootstrap_root_trust(initial_root_ca_hash, true);
        self.internal._bootstrap_vkey_trust(initial_vkey_hash, true);
    }

    //////////////////////ADMIN FUNCTIONS//////////////////////
    #[external("public")]
    fn set_root_ca_trusted(root_ca_hash: Field, trusted: bool) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update roots");
        self.storage.trusted_roots.at(root_ca_hash).schedule_value_change(trusted);
    }

    #[external("public")]
    fn trust_root_ca(root_ca_hash: Field) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update roots");
        self.storage.trusted_roots.at(root_ca_hash).schedule_value_change(true);
    }

    #[external("public")]
    fn untrust_root_ca(root_ca_hash: Field) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update roots");
        self.storage.trusted_roots.at(root_ca_hash).schedule_value_change(false);
    }

    #[external("public")]
    fn set_vkey_trusted(vkey_hash: Field, trusted: bool) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update vkeys");
        self.storage.trusted_vkeys.at(vkey_hash).schedule_value_change(trusted);
    }

    #[external("public")]
    fn trust_vkey(vkey_hash: Field) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update vkeys");
        self.storage.trusted_vkeys.at(vkey_hash).schedule_value_change(true);
    }

    #[external("public")]
    fn untrust_vkey(vkey_hash: Field) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update vkeys");
        self.storage.trusted_vkeys.at(vkey_hash).schedule_value_change(false);
    }

    #[external("public")]
    fn set_max_fee(max_fee: u128) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update max fee");
        self.storage.max_fee.schedule_value_change(max_fee);
    }

    //////////////////////////Sponsor Functions//////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_sponsor_zk(
        cert_chain_vkey: [Field; VKEY_SIZE],
        cert_chain_proof: [Field; PROOF_SIZE],
        grumpkin_pk_x: Field,
        grumpkin_pk_y: Field,
        root_ca_hash: Field,
        tpk_m_hash: Field,
        signature: [u8; 64],
        date: u64,
        tx_index: u16,
    ) {
        assert_fee_within_max(
            self.context.gas_settings(),
            self.storage.max_fee.get_current_value(),
        );

        // 1. Verify tpk_m_hash matches the user's registered public keys
        // we have access to msg.sender() in this flow
        let user_keys = get_public_keys(self.msg_sender());
        let computed_tpk_m_hash = Poseidon2::hash(
            [user_keys.tpk_m.inner.x, user_keys.tpk_m.inner.y],
            TPK_M_HASH_SEP,
        );
        assert(computed_tpk_m_hash == tpk_m_hash, "tpk_m_hash does not match user keys");

        // 2. Check vkey is trusted
        let vkey_hash = Poseidon2::hash(cert_chain_vkey, VKEY_HASH_SEP);
        assert(
            self.storage.trusted_vkeys.at(vkey_hash).get_current_value() == true,
            "untrusted vkey",
        );

        // 3. Check root CA is trusted
        assert(
            self.storage.trusted_roots.at(root_ca_hash).get_current_value() == true,
            "untrusted root CA",
        );

        // 4. Recursively verify cert chain proof
        //    Public outputs = [grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash]
        verify_proof_with_type(
            cert_chain_vkey,
            cert_chain_proof,
            [grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash],
            vkey_hash,
            HONK_IDENTIFIER,
        );

        // 5. Verify derived pubkey is on the Grumpkin curve
        assert(
            grumpkin_pk_y * grumpkin_pk_y
                == grumpkin_pk_x * grumpkin_pk_x * grumpkin_pk_x - GRUMPKIN_CURVE_B,
            "derived pubkey not on curve",
        );
        let derived_pubkey = EmbeddedCurvePoint { x: grumpkin_pk_x, y: grumpkin_pk_y };

        // 6. Verify Schnorr sig from derived Grumpkin key
        let sponsor_zk_selector = comptime {
            FunctionSelector::from_signature(
                "fee_entrypoint_sponsor_zk([Field;115],[Field;500],Field,Field,Field,Field,[u8;64],u64,u16)",
            )
                .to_field()
        };

        assert_fresh_app_attest_approval(self.context, date);

        verify_app_attest_approval(
            derived_pubkey,
            signature,
            date,
            tx_index,
            tpk_m_hash,
            sponsor_zk_selector as u32,
        );

        // 7. Compute and push nullifier to prevent replay
        let nullifier = poseidon2_hash_with_separator(
            [date as Field, tx_index as Field, tpk_m_hash],
            sponsor_zk_selector as u32,
        );
        self.context.push_nullifier(nullifier);

        self.context.set_as_fee_payer();

        self.context.end_setup();
    }

    //////////////////////////Sponsor Call Functions//////////////////////////

    #[internal("private")]
    fn _call_sponsored_fn(call: FunctionCall) {
        if call.is_public {
            self.context.call_public_function_with_calldata_hash(
                call.target_address,
                call.args_hash,
                call.is_static,
                call.hide_msg_sender,
            );
        } else {
            assert(!call.hide_msg_sender, "hide_msg_sender is only available for public calls");
            let _result = self.context.call_private_function_with_args_hash(
                call.target_address,
                call.function_selector,
                call.args_hash,
                call.is_static,
            );
        }
    }

    //////////////////////////Utility Functions//////////////////////////

    #[external("utility")]
    unconstrained fn get_root_trusted(root_ca_hash: Field) -> pub bool {
        self.storage.trusted_roots.at(root_ca_hash).get_current_value() == true
    }

    #[external("utility")]
    unconstrained fn get_vkey_trusted(vkey_hash: Field) -> pub bool {
        self.storage.trusted_vkeys.at(vkey_hash).get_current_value() == true
    }

    #[external("public")]
    #[view]
    fn get_max_fee() -> pub u128 {
        self.storage.max_fee.get_current_value()
    }

    #[external("public")]
    #[view]
    fn get_root_scheduled(root_ca_hash: Field) -> pub (bool, u64) {
        self.storage.trusted_roots.at(root_ca_hash).get_scheduled_value()
    }

    #[external("public")]
    #[view]
    fn get_vkey_scheduled(vkey_hash: Field) -> pub (bool, u64) {
        self.storage.trusted_vkeys.at(vkey_hash).get_scheduled_value()
    }

    #[external("public")]
    #[view]
    fn get_max_fee_scheduled() -> pub (u128, u64) {
        self.storage.max_fee.get_scheduled_value()
    }

    #[internal("public")]
    fn _bootstrap_root_trust(root_ca_hash: Field, trusted: bool) {
        write_delayed_bool(
            self.context,
            self.storage.trusted_roots.at(root_ca_hash).get_storage_slot(),
            trusted,
        );
    }

    #[internal("public")]
    fn _bootstrap_vkey_trust(vkey_hash: Field, trusted: bool) {
        write_delayed_bool(
            self.context,
            self.storage.trusted_vkeys.at(vkey_hash).get_storage_slot(),
            trusted,
        );
    }

    #[internal("public")]
    fn _bootstrap_max_fee(max_fee: u128) {
        let value_change = ScheduledValueChange::new(max_fee, max_fee, 0);
        let delay_change: ScheduledDelayChange<CONFIG_UPDATE_DELAY> =
            ScheduledDelayChange::new(Option::none(), Option::none(), 0);
        let values = WithHash::new(DelayedPublicMutableValues::new(value_change, delay_change));
        self.context.storage_write(self.storage.max_fee.get_storage_slot(), values);
    }

    #[contract_library_method]
    fn write_delayed_bool(context: PublicContext, storage_slot: Field, value: bool) {
        let value_change = ScheduledValueChange::new(value, value, 0);
        let delay_change: ScheduledDelayChange<CONFIG_UPDATE_DELAY> =
            ScheduledDelayChange::new(Option::none(), Option::none(), 0);
        let values = WithHash::new(DelayedPublicMutableValues::new(value_change, delay_change));
        context.storage_write(storage_slot, values);
    }

    /// Asserts that the transaction's max possible fee is within the FPC's allowance (`max_fee`).
    ///
    /// Doing this in private rather than later (like in public teardown) ensures that a sponsored
    /// transaction's private execution cannot be proven if it would be possible for it to
    /// exceed the allowance (`max_fee`).
    ///
    /// If, instead, the assertion was done in public teardown, a transaction that exceeds the
    /// FPC's `max_fee` would revert during teardown, but could still have its private portion
    /// proven, and therefore could still be executed by a sequencer and included in a block.
    /// In that case, the FPC would be responsible for paying some fee larger than `max_fee`.
    #[contract_library_method]
    fn assert_fee_within_max(gas_settings: GasSettings, max_fee: u128) {
        let total_gas = gas_settings.gas_limits + gas_settings.teardown_gas_limits;
        let max_possible_fee: u128 = (total_gas.da_gas as u128)
            * gas_settings.max_fees_per_gas.fee_per_da_gas
            + (total_gas.l2_gas as u128) * gas_settings.max_fees_per_gas.fee_per_l2_gas;
        assert(max_possible_fee <= max_fee, "Gas settings exceed subscription max_fee");
    }
}

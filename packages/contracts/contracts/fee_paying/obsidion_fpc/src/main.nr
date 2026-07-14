mod config;

use aztec::macros::aztec;

#[aztec]
pub contract ObsidionFPC {
    use crate::config::Config;

    use aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::FunctionCall},
        macros::{
            functions::{allow_phase_change, external, initializer, view},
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
        state_vars::{DelayedPublicMutable, PublicImmutable, StateVariable},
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
        // Single consolidated config (max_fee + trusted vkey + trusted root). The private
        // entrypoint reads this exactly once per execution. See `config.nr` / DESIGN.md section 2.2.2.
        config: DelayedPublicMutable<Config, CONFIG_UPDATE_DELAY, Context>,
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
        self.storage.admin.initialize(admin);

        // Bootstrap the consolidated config with an *immediate* (non-scheduled) write, so the
        // initial trust + max_fee are active at deploy time, not only after CONFIG_UPDATE_DELAY.
        // This mirrors the previous per-field _bootstrap_* pattern, collapsed into one slot:
        // a ScheduledValueChange with `pre == post` and `timestamp_of_change == 0` is current
        // immediately, and an empty ScheduledDelayChange keeps the initial delay.
        let cfg = Config {
            max_fee,
            trusted_vkey: initial_vkey_hash,
            trusted_root: initial_root_ca_hash,
        };
        let value_change = ScheduledValueChange::new(cfg, cfg, 0);
        let delay_change: ScheduledDelayChange<CONFIG_UPDATE_DELAY> =
            ScheduledDelayChange::new(Option::none(), Option::none(), 0);
        let values = WithHash::new(DelayedPublicMutableValues::new(value_change, delay_change));
        self.context.storage_write(self.storage.config.get_storage_slot(), values);
    }

    //////////////////////ADMIN FUNCTIONS//////////////////////
    // Each admin fn is a whole-config read-modify-write. We RMW the *scheduled* (`post`) value
    // returned by `get_scheduled_value()` rather than `get_current_value()`: when a change is
    // already pending, `post` is that pending target (so a second admin op within the same delay
    // window does not clobber it); when nothing is pending, `post` equals the current value. NOTE:
    // any write reschedules the whole config, resetting its activation clock to
    // `now + CONFIG_UPDATE_DELAY` -- chaining two admin ops inside one window pushes activation out.
    #[external("public")]
    fn set_max_fee(max_fee: u128) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update config");
        let mut cfg = self.storage.config.get_scheduled_value().0;
        cfg.max_fee = max_fee;
        self.storage.config.schedule_value_change(cfg);
    }

    #[external("public")]
    fn set_trusted_vkey(vkey_hash: Field) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update config");
        let mut cfg = self.storage.config.get_scheduled_value().0;
        cfg.trusted_vkey = vkey_hash;
        self.storage.config.schedule_value_change(cfg);
    }

    #[external("public")]
    fn set_trusted_root(root_ca_hash: Field) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin can update config");
        let mut cfg = self.storage.config.get_scheduled_value().0;
        cfg.trusted_root = root_ca_hash;
        self.storage.config.schedule_value_change(cfg);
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
        // Single historical public-storage read of the entire FPC config (max_fee + trusted vkey +
        // trusted root): one WithHash inclusion proof + one packed-value hint, instead of three
        // independent DelayedPublicMutable reads (was getFromPublicStorage x3 + getPublicDataWitness x3).
        let cfg = self.storage.config.get_current_value();

        assert_fee_within_max(self.context.gas_settings(), cfg.max_fee);

        // 1. Verify tpk_m_hash matches the user's registered public keys
        // we have access to msg.sender() in this flow
        let user_keys = get_public_keys(self.msg_sender());
        let computed_tpk_m_hash = Poseidon2::hash(
            [user_keys.tpk_m.inner.x, user_keys.tpk_m.inner.y],
            TPK_M_HASH_SEP,
        );
        assert(computed_tpk_m_hash == tpk_m_hash, "tpk_m_hash does not match user keys");

        // 2. Check vkey is trusted (equality against the single trusted vkey)
        let vkey_hash = Poseidon2::hash(cert_chain_vkey, VKEY_HASH_SEP);
        assert(vkey_hash == cfg.trusted_vkey, "untrusted vkey");

        // 3. Check root CA is trusted (equality against the single trusted root)
        assert(root_ca_hash == cfg.trusted_root, "untrusted root CA");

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

    //////////////////////////Utility Functions//////////////////////////

    #[external("utility")]
    unconstrained fn get_root_trusted(root_ca_hash: Field) -> pub bool {
        self.storage.config.get_current_value().trusted_root == root_ca_hash
    }

    #[external("utility")]
    unconstrained fn get_vkey_trusted(vkey_hash: Field) -> pub bool {
        self.storage.config.get_current_value().trusted_vkey == vkey_hash
    }

    #[external("public")]
    #[view]
    fn get_max_fee() -> pub u128 {
        self.storage.config.get_current_value().max_fee
    }

    /// Current active config as `(max_fee, trusted_vkey, trusted_root)`.
    #[external("public")]
    #[view]
    fn get_config() -> pub (u128, Field, Field) {
        let cfg = self.storage.config.get_current_value();
        (cfg.max_fee, cfg.trusted_vkey, cfg.trusted_root)
    }

    /// Last scheduled config + its activation timestamp:
    /// `(max_fee, trusted_vkey, trusted_root, timestamp_of_change)`. The timestamp may be in the
    /// past if the scheduled change has already become current. This scheduled value is also the
    /// read-modify-write base the admin setters use, so inspecting it reveals a partially-applied
    /// multi-field update (the multi-admin-merge invariant).
    #[external("public")]
    #[view]
    fn get_config_scheduled() -> pub (u128, Field, Field, u64) {
        let (cfg, timestamp_of_change) = self.storage.config.get_scheduled_value();
        (cfg.max_fee, cfg.trusted_vkey, cfg.trusted_root, timestamp_of_change)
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

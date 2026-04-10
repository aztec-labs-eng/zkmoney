use aztec::macros::aztec;

#[aztec]
pub contract ObsidionFPC {
    use aztec::{
        macros::{
            functions::{allow_phase_change, external, initializer, only_self},
            storage::storage,
        },
        context::{PrivateContext, PublicContext},
        protocol::{address::AztecAddress, hash::poseidon2_hash_with_separator, public_keys::TpkM, traits::{Deserialize, Packable, Serialize}},
        state_vars::PublicImmutable,
        keys::getters::{get_public_keys}
    };
    use poseidon::poseidon2::Poseidon2;
    use std::embedded_curve_ops::EmbeddedCurvePoint;
    use std::verify_proof_with_type;
    use token::ObsidionToken;
    use fpc_lib::{verify_app_attest_approval, SchnorrPubkey, MAX_QUOTE_TTL_SECONDS, assert_valid_quote, safe_cast_to_u128};

    // Function selectors used as Poseidon2 domain separators.
    // Computed from FunctionSelector.fromSignature("fee_entrypoint_sponsor(u128,Field,[u8;64],u64,u16,Field)")
    // and FunctionSelector.fromSignature("fee_entrypoint_quote((Field),Field,u128,u128,u64,[u8;64])")
    global SPONSOR_SELECTOR: u32 = 0xa5ab8191;
    global QUOTE_SELECTOR: u32 = 0xa2a04078;
    // Computed from FunctionSelector.fromSignature("fee_entrypoint_sponsor_zk(u128,Field,[Field;115],[Field;500],Field,Field,[u8;64],u64,u16,Field)")
    global SPONSOR_ZK_SELECTOR: u32 = 0x3c8872e1;

    global GRUMPKIN_CURVE_B: Field = 17;

    // Recursive proof constants (matching paylink_zkp_name)
    global VKEY_SIZE: u32 = 115;
    global PROOF_SIZE: u32 = 500;
    global HONK_IDENTIFIER: u32 = 6;
    // Domain separator for hashing vkey
    global VKEY_HASH_SEP: u32 = 115;

    /// Packed configuration stored as a single PublicImmutable slot.
    #[derive(Deserialize, Eq, Packable, Serialize)]
    pub struct Config {
        operator: AztecAddress,
        /// Operator signing public key x coordinate.
        operator_pubkey_x: Field,
        /// Operator signing public key y coordinate.
        operator_pubkey_y: Field,
        /// Expected verification key hash for the cert chain circuit.
        /// This is the trust anchor - only proofs from the correct circuit are accepted.
        cert_chain_vkey_hash: Field,
    }


    #[storage]
    struct Storage<Context> {
        config: PublicImmutable<Config, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(
        operator: AztecAddress,
        operator_pubkey_x: Field,
        operator_pubkey_y: Field,
        cert_chain_vkey_hash: Field,
    ) {
        assert(!operator.is_zero(), "invalid operator");
        // Basic on-curve check: y^2 = x^3 - 17 (Grumpkin)
        assert(
            operator_pubkey_y * operator_pubkey_y
                == operator_pubkey_x * operator_pubkey_x * operator_pubkey_x - GRUMPKIN_CURVE_B,
            "operator pubkey not on curve",
        );
        self.storage.config.initialize(Config {
            operator,
            operator_pubkey_x,
            operator_pubkey_y,
            cert_chain_vkey_hash,
        });
    }

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_sponsor(
        max_fee: u128,
        nonce: Field,
        signature: [u8; 64],
        date: u64,
        tx_index: u16,
        user_id_hash: Field,
    ) {
        let max_fees = self.context.gas_settings().max_fees_per_gas;
        let enforce_setup_phase = (max_fees.fee_per_da_gas > 0) | (max_fees.fee_per_l2_gas > 0);
        if enforce_setup_phase {
            assert(!self.context.in_revertible_phase(), "fee_entrypoint must run in setup phase");
        }

        // get the user tpkMHash
        let tpk_m: TpkM = get_public_keys(self.msg_sender()).tpk_m;
        let tpk_m_hash = Poseidon2::hash([tpk_m.inner.x, tpk_m.inner.y], 2);

        // Read backend public key from public immutable storage
        let config = self.storage.config.read();
        let operator_pubkey = std::embedded_curve_ops::EmbeddedCurvePoint {
            x: config.operator_pubkey_x,
            y: config.operator_pubkey_y,
            is_infinite: false,
        };

        // Verify the backend's Schnorr approval using the function selector as domain separator
        verify_app_attest_approval(operator_pubkey, signature, date, tx_index, user_id_hash, tpk_m_hash, SPONSOR_SELECTOR);

        // Compute nullifier from approval fields using the same selector as domain separator
        let nullifier = poseidon2_hash_with_separator(
            [date as Field, tx_index as Field, user_id_hash, tpk_m_hash],
            SPONSOR_SELECTOR,
        );
        self.context.push_nullifier(nullifier);

        self.set_as_teardown(ObsidionFPC::at(self.address)._sponsor_teardown(
            max_fee,
        ));

        // Set this contract as fee payer
        self.context.set_as_fee_payer();
        if enforce_setup_phase | !self.context.in_revertible_phase() {
            self.context.end_setup();
        }
    }

    #[external("public")]
    #[only_self]
    fn _sponsor_teardown(upper_limit: u128) {
        let tx_fee = safe_cast_to_u128(self.context.transaction_fee());
        assert(tx_fee <= upper_limit, "actual fee exceeds upper limit");
    }

    /// ZK-based sponsor entrypoint: eliminates backend trust by verifying a
    /// recursive cert chain proof on-chain.
    ///
    /// Layer 1 (cached): The client proves the Apple App Attest certificate chain
    /// and derives a Grumpkin key from the P-256 credential private key.
    /// Layer 2 (per-tx): The derived Grumpkin key signs the approval fields.
    ///
    /// The contract recursively verifies the cert chain proof, extracts the
    /// Grumpkin pubkey from its public outputs, and verifies the Schnorr sig.
    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_sponsor_zk(
        max_fee: u128,
        nonce: Field,
        // Layer 1: cert chain proof (generated once per enrollment, cached)
        cert_chain_vkey: [Field; VKEY_SIZE],
        cert_chain_proof: [Field; PROOF_SIZE],
        // Public outputs from the cert chain proof
        grumpkin_pk_x: Field,
        grumpkin_pk_y: Field,
        // Layer 2: Schnorr sig from derived Grumpkin key (per-tx)
        signature: [u8; 64],
        date: u64,
        tx_index: u16,
        user_id_hash: Field,
    ) {
        let max_fees = self.context.gas_settings().max_fees_per_gas;
        let enforce_setup_phase = (max_fees.fee_per_da_gas > 0) | (max_fees.fee_per_l2_gas > 0);
        if enforce_setup_phase {
            assert(!self.context.in_revertible_phase(), "fee_entrypoint must run in setup phase");
        }

        // 1. Verify cert chain vkey matches stored hash
        let config = self.storage.config.read();
        let vkey_hash = Poseidon2::hash(cert_chain_vkey, VKEY_HASH_SEP);
        assert(vkey_hash == config.cert_chain_vkey_hash, "invalid cert chain vkey");

        // 2. Recursively verify cert chain proof
        //    Public outputs = [grumpkin_pk_x, grumpkin_pk_y]
        verify_proof_with_type(
            cert_chain_vkey,
            cert_chain_proof,
            [grumpkin_pk_x, grumpkin_pk_y],
            vkey_hash,
            HONK_IDENTIFIER,
        );

        // 3. Build EmbeddedCurvePoint from proof outputs and verify on-curve
        assert(
            grumpkin_pk_y * grumpkin_pk_y
                == grumpkin_pk_x * grumpkin_pk_x * grumpkin_pk_x - GRUMPKIN_CURVE_B,
            "derived pubkey not on curve",
        );
        let derived_pubkey = EmbeddedCurvePoint {
            x: grumpkin_pk_x,
            y: grumpkin_pk_y,
            is_infinite: false,
        };

        // 4. Get user tpkM hash
        let tpk_m: TpkM = get_public_keys(self.msg_sender()).tpk_m;
        let tpk_m_hash = Poseidon2::hash([tpk_m.inner.x, tpk_m.inner.y], 2);

        // 5. Verify Schnorr sig (same as current, but key from proof not storage)
        verify_app_attest_approval(
            derived_pubkey,
            signature,
            date,
            tx_index,
            user_id_hash,
            tpk_m_hash,
            SPONSOR_ZK_SELECTOR,
        );

        // 6. Compute and push nullifier to prevent replay
        let nullifier = poseidon2_hash_with_separator(
            [date as Field, tx_index as Field, user_id_hash, tpk_m_hash],
            SPONSOR_ZK_SELECTOR,
        );
        self.context.push_nullifier(nullifier);

        // // 7. Set teardown and fee payer
        // self.set_as_teardown(ObsidionFPC::at(self.address)._sponsor_teardown(
        //     max_fee,
        // ));

        self.context.set_as_fee_payer();
        if enforce_setup_phase | !self.context.in_revertible_phase() {
            self.context.end_setup();
        }
    }

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_quote(
        accepted_asset: AztecAddress,
        authwit_nonce: Field,
        fj_fee_amount: u128,
        aa_payment_amount: u128,
        valid_until: u64,
        quote_sig: [u8; 64],
    ) {
        let max_fees = self.context.gas_settings().max_fees_per_gas;
        let enforce_setup_phase = (max_fees.fee_per_da_gas > 0) | (max_fees.fee_per_l2_gas > 0);
        if enforce_setup_phase {
            assert(!self.context.in_revertible_phase(), "fee_entrypoint must run in setup phase");
        }

        let config = self.storage.config.read();
        let sender = self.msg_sender();

        let operator_pubkey = std::embedded_curve_ops::EmbeddedCurvePoint {
            x: config.operator_pubkey_x,
            y: config.operator_pubkey_y,
            is_infinite: false,
        };

        // Verify quote signature using the function selector as domain separator
        assert_valid_quote(
            self.context,
            operator_pubkey,
            accepted_asset,
            fj_fee_amount,
            aa_payment_amount,
            valid_until,
            sender,
            quote_sig,
            QUOTE_SELECTOR,
        );

        ObsidionToken::at(accepted_asset)
            .transfer_private_to_private(sender, config.operator, aa_payment_amount, authwit_nonce)
            .call(self.context);

        self.context.set_as_fee_payer();
        if enforce_setup_phase | !self.context.in_revertible_phase() {
            self.context.end_setup();
        }
    }

    /// Bare-bones fee entrypoint for benchmarking the raw FPC overhead.
    /// No auth, no nullifier, no storage reads - just phase enforcement,
    /// teardown setup, and fee payer assignment.
    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_benchmark(max_fee: u128) {
        let max_fees = self.context.gas_settings().max_fees_per_gas;
        let enforce_setup_phase = (max_fees.fee_per_da_gas > 0) | (max_fees.fee_per_l2_gas > 0);
        if enforce_setup_phase {
            assert(!self.context.in_revertible_phase(), "fee_entrypoint must run in setup phase");
        }
        self.context.set_as_fee_payer();
        if enforce_setup_phase | !self.context.in_revertible_phase() {
            self.context.end_setup();
        }
    }

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_benchmark_teardown(max_fee: u128) {
        let max_fees = self.context.gas_settings().max_fees_per_gas;
        let enforce_setup_phase = (max_fees.fee_per_da_gas > 0) | (max_fees.fee_per_l2_gas > 0);
        if enforce_setup_phase {
            assert(!self.context.in_revertible_phase(), "fee_entrypoint must run in setup phase");
        }
        self.set_as_teardown(ObsidionFPC::at(self.address)._sponsor_teardown(
            max_fee,
        ));
        self.context.set_as_fee_payer();
        if enforce_setup_phase | !self.context.in_revertible_phase() {
            self.context.end_setup();
        }
    }
}


// let anchor_ts = context.get_anchor_block_header().global_variables.timestamp;
//         assert(anchor_ts <= valid_until, "quote expired");
//         let quote_ttl = valid_until - anchor_ts;
//         assert(quote_ttl <= MAX_QUOTE_TTL_SECONDS, "quote ttl too large");
//         context.set_expiration_timestamp(valid_until);

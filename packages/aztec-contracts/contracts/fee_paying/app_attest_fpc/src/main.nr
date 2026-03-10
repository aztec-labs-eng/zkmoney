use aztec::macros::aztec;

#[aztec]
pub contract AppAttestFPC {
    use aztec::{
        macros::{
            functions::{allow_phase_change, external, initializer, view},
            storage::storage,
        },
        protocol::{address::AztecAddress, hash::poseidon2_hash_with_separator, public_keys::TpkM},
        state_vars::PublicImmutable,
        keys::getters::{get_public_keys}
    };
    use poseidon::poseidon2::Poseidon2; // used in constructor

    use app_attest_lib::{verify_app_attest_approval, SchnorrPubkey, MAX_QUOTE_TTL_SECONDS};

    global DOM_SEP__APP_ATTEST_NULLIFIER: u32 = 420;

    #[storage]
    struct Storage<Context> {
        backend_pub_key: PublicImmutable<SchnorrPubkey, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(backend_pub_key: SchnorrPubkey) {
        self.storage.backend_pub_key.initialize(backend_pub_key);
    }

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_private(
        max_fee: u128,
        nonce: Field,
        signature: [u8; 64],
        valid_until: u64,
        tx_index: u16,
        user_id_hash: [u8; 32],
    ) {
        // get the user tpkMHash
        let tpk_m: TpkM = get_public_keys(self.msg_sender()).tpk_m;
        let tpk_m_hash = Poseidon2::hash([tpk_m.inner.x, tpk_m.inner.y], 2);

        // Read backend public key from public immutable storage
        let backend_pub_key = self.storage.backend_pub_key.read();

        // Check quote expiry
        // let anchor_ts = self.context.get_anchor_block_header().global_variables.timestamp;
        // assert(anchor_ts <= valid_until, "quote expired");
        // let quote_ttl = valid_until - anchor_ts;
        // assert(quote_ttl <= MAX_QUOTE_TTL_SECONDS, "quote ttl too large");

        let backend_pub_key = std::embedded_curve_ops::EmbeddedCurvePoint {
            x: backend_pub_key.x,
            y: backend_pub_key.y,
            is_infinite: false,
        };

        // Convert tpk_m_hash Field to [u8; 32] for the signature preimage
        let tpk_m_hash_bytes: [u8; 32] = tpk_m_hash.to_be_bytes();

        // Verify the backend's Schnorr approval (binds approval to msg_sender via tpk_m_hash)
        verify_app_attest_approval(backend_pub_key, signature, valid_until, tx_index, user_id_hash, tpk_m_hash_bytes);

        // Convert user_id_hash [u8; 32] to Field for nullifier computation
        let mut uid_field: Field = 0;
        for i in 0..32 {
            uid_field = uid_field * 256 + user_id_hash[i] as Field;
        }

        // Compute nullifier from approval fields - replay emits duplicate, tx rejected
        let nullifier = poseidon2_hash_with_separator(
            [valid_until as Field, tx_index as Field, uid_field, tpk_m_hash],
            DOM_SEP__APP_ATTEST_NULLIFIER,
        );
        self.context.push_nullifier(nullifier);

        // Set this contract as fee payer
        self.context.set_as_fee_payer();
        self.context.end_setup();
    }
}

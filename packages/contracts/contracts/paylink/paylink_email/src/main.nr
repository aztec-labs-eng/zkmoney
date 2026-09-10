use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
    use aztec::{
        macros::{functions::{authorize_once, external}, storage::storage},
        messages::delivery::MessageDelivery,
        protocol::{address::{AztecAddress, EthAddress}, traits::ToField},
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };

    use aztec::macros::functions::initialization_utils::{
        assert_is_initialized_private, assert_is_initialized_utility,
        mark_as_initialized_from_private_initializer,
    };

    // Recursive proof constants (matching obsidion_fpc / paylink_zkp_name).
    // VKEY_SIZE stays 115 after the circuit change (measured: VK length unchanged).
    global VKEY_SIZE: u32 = 115;
    // PROOF_SIZE is independent of how many public inputs a circuit exposes: bb carries those
    // beside the proof, not inside it. Measured on bb 5.2.0-nightly.20260807 at verifier_target
    // noir-recursive, 458 fields at every count from 1 to 20; the no-zk target is 410, so this
    // constant tracks the target, not the circuit.
    global PROOF_SIZE: u32 = 458;
    global HONK_IDENTIFIER: u32 = 6;

    // How far behind the L2 head an invoice's `now` may sit. The DKIM signature is asserted
    // unexpired at that instant; bounding it is what stops a months-old invoice funding a fresh
    // escrow.
    global INVOICE_PROOF_MAX_AGE: u64 = 86400;

    // Body chunks one deposit can carry. Every slot costs a recursive verification whether the
    // invoice fills it or not, and what bounds the count is ClientIVC's structured trace rather than
    // any gate wall — see TOPOLOGY.md in the mail extension.
    //
    // A ceiling on the body, and which one depends on what the chunks are: 11 *
    // invoice_claim::CHUNK_BYTES if every chunk is swept, and 10 * invoice_claim::B64_CHUNK_BYTES
    // plus one swept chunk when the body is mostly a base64 attachment, which a real invoice is.
    global MAX_INVOICE_LEAVES: u32 = 11;

    use std::verify_proof_with_type;

    use aztec::public_checks::privately_check_timestamp;
    use oidc_key_registry::OidcKeyRegistry;
    use paylink_note::{
        assert_invoice_funding, assert_tier_admits, consume_invoice, execute_claim,
        execute_claim_to_l1, execute_refund, get_note_and_unpack_data, pack_data, PaylinkNote,
        ROLE_IDENTITY, ROLE_INVOICE, ROLE_INVOICE_B64, ROLE_INVOICE_FINAL, TIER_EMAIL,
        TIER_INVOICE, transfer,
    };
    use invoice_claim::{CLAIM_FIELDS, recursion::{LEAF_PROOF_SIZE, LeafKeys, VKEY_SIZE as LEAF_VKEY_SIZE}};
    use invoice_escrow::{CANDIDATE_LIST_FIELDS, dkim_seam::DKIM_WITNESS_FIELDS, prove_invoice};
    use poseidon::poseidon2::Poseidon2;

    #[storage]
    struct Storage<Context> {
        // MUST stay the first storage field so the note keeps storage slot 1
        // (PaylinkService.PAYLINK_NOTE_STORAGE_SLOT = 1n, used by isPaylinkClaimed).
        paylink_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    // =============================================
    // DEPOSIT
    // =============================================

    /// `sender` is the funding account; refund rights bind to it. Authorization is the token's
    /// standard gate on the pull below: a self-created link (account entrypoint, msg_sender ==
    /// sender) needs nothing; a sponsored creation (msg_sender is the FPC) consumes the sender's
    /// authwit.
    #[external("private")]
    fn deposit(
        amount: u128,
        proof_registry: AztecAddress,
        oidc_key_registry: AztecAddress,
        emailhash: Field,
        from_claimable: u64,
        until_claimable: u64,
        token_address: AztecAddress,
        sender: AztecAddress,
    ) {
        assert(!sender.is_zero(), "sender required");
        assert(!proof_registry.is_zero(), "proof registry required");
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
            proof_registry,
            oidc_key_registry,
            tier: TIER_EMAIL,
            token_address,
        };

        // Constrained on-chain delivery tagged by the paylink contract itself, so anyone
        // holding the link can discover the note without registering the depositor as a sender.
        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(sender, self.address, amount, token_address, self.context);

        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// Fund an escrow from a DKIM-signed invoice. The invoice is decided here, at pay time; the
    /// payee's identity proof is verified at claim time by `claim`. One note carries both because
    /// it names a tier rather than a circuit, and the tier defines a slot for each.
    ///
    /// # Why the leaves arrive whole
    ///
    /// The body scan is split into per-chunk leaf circuits so that each proves inside the browser's
    /// 1.8M-gate wasm32 ceiling. Joining them under UltraHonk costs 1.43M gates a join, because one
    /// recursive verification is 681,881 gates there. This function is MEGA, where the same opcode
    /// is a twentieth of that — so it takes the leaves directly and does the joins itself, and an
    /// eleven-chunk invoice costs eleven proofs instead of twenty-three.
    ///
    /// `leaf_count` chunks of `leaf_claims` are the body's, in offset order. Every slot is verified
    /// whether or not it is counted, so the spare ones repeat a leaf the caller already has.
    ///
    /// What this enforces: the invoice was signed by a domain organizationally aligned with its
    /// From address, the leaves were made by the three circuits TIER_INVOICE admits at ROLE_INVOICE,
    /// ROLE_INVOICE_FINAL and ROLE_INVOICE_B64, their ranges partition the signed body and their
    /// hash chain closes
    /// on the signature's own `bh=`, the escrow holds exactly the invoiced total in the settlement
    /// token's base units, the signature had not expired within `INVOICE_PROOF_MAX_AGE` of the L2
    /// head, and the invoice has not already funded an escrow.
    ///
    /// What it does NOT enforce, both open: that `emailhash` is a mailbox at
    /// `invoice.payee_domain_hash` — the note commits to a full mailbox and the proof to a domain,
    /// and no circuit here relates them, so the payer chooses who claims; and that
    /// `invoice.iban_hash` is the account the escrow's recipient actually feeds. The hash is
    /// published so a ROLE_PAYOUT proof can be held against it, but nothing verifies one here yet.
    /// See docs/proposals/paylink-proof-tiers.md.
    #[external("private")]
    fn deposit_with_invoice(
        amount: u128,
        proof_registry: AztecAddress,
        oidc_key_registry: AztecAddress,
        emailhash: Field,
        from_claimable: u64,
        until_claimable: u64,
        token_address: AztecAddress,
        sender: AztecAddress,
        now: u64,
        leaf_vkey: [Field; LEAF_VKEY_SIZE],
        leaf_vkey_hash: Field,
        final_leaf_vkey: [Field; LEAF_VKEY_SIZE],
        final_leaf_vkey_hash: Field,
        base64_vkey: [Field; LEAF_VKEY_SIZE],
        base64_vkey_hash: Field,
        leaf_claims: [[Field; CLAIM_FIELDS]; MAX_INVOICE_LEAVES],
        leaf_proofs: [[Field; LEAF_PROOF_SIZE]; MAX_INVOICE_LEAVES],
        leaf_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
    ) {
        assert(!sender.is_zero(), "sender required");
        assert(!proof_registry.is_zero(), "proof registry required");

        privately_check_timestamp(Comparator.GTE, now, self.context);
        privately_check_timestamp(Comparator.LTE, now + INVOICE_PROOF_MAX_AGE, self.context);

        let invoice = prove_invoice(
            leaf_claims,
            leaf_proofs,
            leaf_count,
            LeafKeys {
                interior: leaf_vkey,
                interior_hash: leaf_vkey_hash,
                final_leaf: final_leaf_vkey,
                final_leaf_hash: final_leaf_vkey_hash,
                base64: base64_vkey,
                base64_hash: base64_vkey_hash,
            },
            dkim,
            candidates,
            now,
        );

        // Every leaf key is held to the registry, so rotating a leaf circuit is a registry write
        // rather than a redeploy of every counterfactual escrow.
        assert_invoice_funding(
            proof_registry,
            TIER_INVOICE,
            ROLE_INVOICE,
            leaf_vkey_hash,
            token_address,
            amount,
            invoice.amount,
            self.context,
        );
        assert_tier_admits(
            proof_registry,
            TIER_INVOICE,
            ROLE_INVOICE_FINAL,
            final_leaf_vkey_hash,
            self.context,
        );
        assert_tier_admits(
            proof_registry,
            TIER_INVOICE,
            ROLE_INVOICE_B64,
            base64_vkey_hash,
            self.context,
        );
        consume_invoice(proof_registry, invoice.nullifier, self.context);

        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
            proof_registry,
            oidc_key_registry,
            tier: TIER_INVOICE,
            token_address,
        };

        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(sender, self.address, amount, token_address, self.context);

        mark_as_initialized_from_private_initializer(self.context, false);
    }

    // =============================================
    // CLAIM (zkJWT proof verification)
    // =============================================

    /// Claim using a pre-generated UltraHonk proof of the zkJWT circuit.
    ///
    /// Public outputs from the proof (7 fields, h_iss appended at index 6):
    ///   [caller, email_hash, pre_email_hash, aud_hash, iat_as_field, jwk_id, h_iss]
    ///
    /// The claimer supplies the verification key its proof was made against; the note supplies the
    /// tier and the registries. A supplied key the tier does not admit at ROLE_IDENTITY reverts the
    /// transaction, so substituting a circuit fails and a malicious registry cannot be named.
    ///
    /// `recipient` is the payout target AND the proof binding: the zkJWT proof's `caller` public
    /// input is verified as `recipient`, so a proof cannot be replayed for a different address.
    /// The claim is authorized BY the recipient via `#[authorize_once]` (the paylink_direct
    /// treatment): a self-claim (account entrypoint, msg_sender == recipient) needs no authwit and
    /// passes `authwit_nonce = 0`; any other callstack (a sponsoring FPC) consumes the recipient's
    /// authwit over this exact call, so a foreign callstack cannot redirect the payout.
    #[authorize_once("recipient", "authwit_nonce")]
    #[external("private")]
    fn claim(
        zkjwt_vkey: [Field; VKEY_SIZE],
        zkjwt_proof: [Field; PROOF_SIZE],
        zkjwt_vkey_hash: Field,
        email_hash: Field,
        pre_email_hash: Field,
        aud_hash: Field,
        iat: Field,
        jwk_id: Field,
        h_iss: Field,
        recipient: AztecAddress,
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        assert(!recipient.is_zero(), "recipient required");

        let (note, amount, from_claimable_val, until_claimable_val) = get_note_and_unpack_data(
            self.context,
            pre_email_hash,
            self.storage.paylink_email_note.get_storage_slot(),
        );

        verify_proof_with_type(
            zkjwt_vkey,
            zkjwt_proof,
            [recipient.to_field(), email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss],
            zkjwt_vkey_hash,
            HONK_IDENTIFIER,
        );

        assert_tier_admits(
            note.proof_registry,
            note.tier,
            ROLE_IDENTITY,
            zkjwt_vkey_hash,
            self.context,
        );

        execute_claim(
            recipient,
            self.address,
            from_claimable_val,
            until_claimable_val,
            note.token_address,
            amount,
            self.context,
        );

        // Verify (issuer, aud, jwk) against the bound OidcKeyRegistry at its current generation, and
        // reject a stale login token. iat is bound by the proof verified above; the freshness gate
        // rides on this already-enqueued view so claim() adds no extra public call.
        OidcKeyRegistry::at(note.oidc_key_registry)
            .assert_valid(h_iss, aud_hash, jwk_id, iat as u64)
            .enqueue_view_incognito(self.context);
    }

    /// Email-locked claim straight to an Ethereum address. The proof's `caller` public input is
    /// verified as `l1_recipient`, so the login nonce commits to the destination and a proof cannot
    /// be replayed to a different address. Possession of a valid proof is the authorization; there
    /// is no L2 identity to gate. Consumes the same nullifier as `claim` and the refunds, and
    /// publishes the recipient and amount in the withdrawal log.
    #[external("private")]
    fn claim_to_l1(
        zkjwt_vkey: [Field; VKEY_SIZE],
        zkjwt_proof: [Field; PROOF_SIZE],
        zkjwt_vkey_hash: Field,
        email_hash: Field,
        pre_email_hash: Field,
        aud_hash: Field,
        iat: Field,
        jwk_id: Field,
        h_iss: Field,
        l1_recipient: EthAddress,
        processor_tip: u128,
        prover_tip: u128,
    ) {
        assert_is_initialized_private(self.context);
        assert(!l1_recipient.is_zero(), "l1 recipient required");

        let (note, amount, from_claimable_val, until_claimable_val) = get_note_and_unpack_data(
            self.context,
            pre_email_hash,
            self.storage.paylink_email_note.get_storage_slot(),
        );

        verify_proof_with_type(
            zkjwt_vkey,
            zkjwt_proof,
            [l1_recipient.to_field(), email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss],
            zkjwt_vkey_hash,
            HONK_IDENTIFIER,
        );

        assert_tier_admits(
            note.proof_registry,
            note.tier,
            ROLE_IDENTITY,
            zkjwt_vkey_hash,
            self.context,
        );

        execute_claim_to_l1(
            l1_recipient,
            processor_tip,
            prover_tip,
            self.address,
            from_claimable_val,
            until_claimable_val,
            note.token_address,
            amount,
            self.context,
        );

        OidcKeyRegistry::at(note.oidc_key_registry)
            .assert_valid(h_iss, aud_hash, jwk_id, iat as u64)
            .enqueue_view_incognito(self.context);
    }

    // =============================================
    // REFUND
    // =============================================

    /// `sender` must be the original funder (`execute_refund` checks it against the note's
    /// sender_hash) and authorizes the refund via `#[authorize_once]`: a self-refund
    /// (msg_sender == sender) passes authwit_nonce = 0; a sponsoring FPC's callstack consumes
    /// the sender's authwit. Same treatment as PaylinkDirect.claim.
    #[authorize_once("sender", "authwit_nonce")]
    #[external("private")]
    fn refund_post_claim(sender: AztecAddress, authwit_nonce: Field) {
        assert_is_initialized_private(self.context);
        assert(!sender.is_zero(), "sender required");
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (_, until_claimable_val) =
            execute_refund(sender, self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    #[authorize_once("sender", "authwit_nonce")]
    #[external("private")]
    fn refund_pre_claim(sender: AztecAddress, authwit_nonce: Field) {
        assert_is_initialized_private(self.context);
        assert(!sender.is_zero(), "sender required");
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (from_claimable_val, _) =
            execute_refund(sender, self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    // utility function to get the note
    #[external("utility")]
    unconstrained fn sync_note() -> pub PaylinkNote {
        assert_is_initialized_utility(self.context);
        let note = self.storage.paylink_email_note.view_note();
        note
    }
}

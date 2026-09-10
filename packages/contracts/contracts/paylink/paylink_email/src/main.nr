use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
    use aztec::{
        macros::{functions::{authorize_once, external, only_self}, storage::storage},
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

    // Leaf slots ONE fold call verifies. Not a ceiling on the invoice: `fold_invoice_leaves` calls
    // itself for the next batch, so a body of any length is folded by a line of calls inside one
    // transaction. What bounds the line is the transaction's shared ECC op budget rather than any
    // gate wall — see TOPOLOGY.md in the mail extension.
    //
    // Every slot in a batch costs a recursive verification whether the invoice fills it or not, so a
    // short last batch repeats a leaf the wallet already proved. How many BYTES a batch reaches
    // therefore depends on what its chunks are: `invoice_claim::CHUNK_BYTES` where a chunk is swept,
    // and `B64_CHUNK_BYTES` — 3.2 times as many — where it is base64, which is most of a real
    // invoice.
    global INVOICE_BATCH: u32 = 18;

    use std::verify_proof_with_type;

    use aztec::public_checks::privately_check_timestamp;
    use invoice_claim::{
        CLAIM_FIELDS, deserialize, recursion::{assert_attachment_admitted, LEAF_PROOF_SIZE},
        reduce::fold_batch, serialize,
    };
    use invoice_escrow::{
        attachment::{MAX_PAGE_LEAVES, PAGE_LEAF_FIELDS, verify_attachment_proofs},
        CANDIDATE_LIST_FIELDS,
        dkim_seam::DKIM_WITNESS_FIELDS,
        finalize,
        finalize_attached,
        hint::{attachment_keys, batch, inflate_slot, leaf_keys, objects_slot, page_leaf_slot},
    };
    use oidc_key_registry::OidcKeyRegistry;
    use paylink_note::{
        assert_invoice_funding, assert_tier_admits, consume_invoice, execute_claim,
        execute_claim_to_l1, execute_refund, get_note_and_unpack_data, pack_data, PaylinkNote,
        ROLE_IDENTITY, ROLE_INVOICE, ROLE_INVOICE_B64, ROLE_INVOICE_FINAL, ROLE_INVOICE_INFLATE,
        ROLE_INVOICE_OBJECTS, ROLE_INVOICE_PAGE, TIER_EMAIL, TIER_INVOICE, transfer,
    };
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
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
        leaf_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
    ) {
        assert(!sender.is_zero(), "sender required");
        assert(!proof_registry.is_zero(), "proof registry required");

        privately_check_timestamp(Comparator.GTE, now, self.context);
        privately_check_timestamp(Comparator.LTE, now + INVOICE_PROOF_MAX_AGE, self.context);

        // The chain starts here. `have_carry` false is what makes the first batch's first slot the
        // body's first chunk, and the sentinel carry it is passed with can reach nothing.
        let folded = PaylinkEmail::at(self.address)
            .fold_invoice_leaves(
                [0; CLAIM_FIELDS],
                false,
                0,
                leaf_count,
                leaf_vkey_hash,
                final_leaf_vkey_hash,
                base64_vkey_hash,
            )
            .call(self.context);

        let invoice = finalize(deserialize(folded), dkim, candidates, now);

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

    /// `deposit_with_invoice`, for an invoice whose total and account are drawn inside an attached
    /// PDF.
    ///
    /// The leaves fold exactly as they do for a text body and reach the same digest. What differs is
    /// where the figures come from: three attachment proofs, read from capsules like the leaves,
    /// each verified against a key the registry admitted at its own role, and held to one another
    /// and to the body's decoded window by `invoice_escrow::attachment`. A separate entry point
    /// rather than a flag, because both arms of an `if` are constrained in a private function: an
    /// absent attachment would still have to verify.
    #[external("private")]
    fn deposit_with_pdf_invoice(
        amount: u128,
        proof_registry: AztecAddress,
        oidc_key_registry: AztecAddress,
        emailhash: Field,
        from_claimable: u64,
        until_claimable: u64,
        token_address: AztecAddress,
        sender: AztecAddress,
        now: u64,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
        inflate_vkey_hash: Field,
        page_vkey_hash: Field,
        objects_vkey_hash: Field,
        leaf_count: u32,
        page_leaf_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
    ) {
        assert(!sender.is_zero(), "sender required");
        assert(!proof_registry.is_zero(), "proof registry required");

        privately_check_timestamp(Comparator.GTE, now, self.context);
        privately_check_timestamp(Comparator.LTE, now + INVOICE_PROOF_MAX_AGE, self.context);

        let folded = PaylinkEmail::at(self.address)
            .fold_invoice_leaves(
                [0; CLAIM_FIELDS],
                false,
                0,
                leaf_count,
                leaf_vkey_hash,
                final_leaf_vkey_hash,
                base64_vkey_hash,
            )
            .call(self.context);

        // Safety: every hinted value is one a verification pins, as for the leaves. The keys are
        // held to the admitted hashes before any proof is read against them.
        let keys = unsafe {
            attachment_keys(self.address, inflate_vkey_hash, page_vkey_hash, objects_vkey_hash)
        };
        assert_attachment_admitted(keys);
        // Safety: each proof is verified below against a key held to the registry; a hinted
        // claim must be that proof's public inputs, so a wrong hint has no witness.
        let (inflate, inflate_proof) = unsafe { inflate_slot(self.address) };
        // Safety: as above.
        let (objects, objects_proof) = unsafe { objects_slot(self.address) };
        let mut pages = [[0; PAGE_LEAF_FIELDS]; MAX_PAGE_LEAVES];
        let mut page_proofs = [[0; LEAF_PROOF_SIZE]; MAX_PAGE_LEAVES];
        for i in 0..MAX_PAGE_LEAVES {
            if i < page_leaf_count {
                // Safety: as above; the leaves chain to one another and to the stream in `join_attachment`.
                let (claim, proof) = unsafe { page_leaf_slot(self.address, i) };
                pages[i] = claim;
                page_proofs[i] = proof;
            }
        }
        let attachment = verify_attachment_proofs(
            inflate,
            inflate_proof,
            pages,
            page_proofs,
            page_leaf_count,
            objects,
            objects_proof,
            keys,
        );

        let invoice = finalize_attached(deserialize(folded), dkim, candidates, now, attachment);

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
        assert_tier_admits(
            proof_registry,
            TIER_INVOICE,
            ROLE_INVOICE_INFLATE,
            inflate_vkey_hash,
            self.context,
        );
        assert_tier_admits(proof_registry, TIER_INVOICE, ROLE_INVOICE_PAGE, page_vkey_hash, self.context);
        assert_tier_admits(
            proof_registry,
            TIER_INVOICE,
            ROLE_INVOICE_OBJECTS,
            objects_vkey_hash,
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

    /// Verify one batch of leaf proofs, fold them onto the running claim, and hand the result on.
    ///
    /// One call is one MEGA circuit with one ClientIVC trace, so `INVOICE_BATCH` bounds a call. It
    /// also bounds the invoice today: the transaction's ECCVM holds one batch of eighteen and
    /// overflows on a second (`circuits/invoiceTree/ECCVM.md`), so the self-call below is kept for an
    /// ECCVM that grows and a body needing it is refused by the planner rather than proved to fail.
    ///
    /// `carry` is unconstrained here, because a caller states it. What makes that sound is
    /// `#[only_self]`: nothing outside this contract can call it, so the caller is either
    /// `deposit_with_invoice`, which passes the sentinel with
    /// `have_carry` false, or this function itself, holding a value the kernel bound to its callee's
    /// return. Each seam between calls is checked by the same `fold` that checks a seam inside one,
    /// and `invoice_escrow::finalize` closes the chain's two open ends once, on the whole body.
    ///
    /// The leaves and both keys are read from capsules the transaction request carries rather than
    /// passed as arguments, which is what leaves a slot costing its verification and nothing else.
    /// See `invoice_escrow::hint`.
    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        batch_index: u32,
        leaf_count: u32,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
    ) -> [Field; CLAIM_FIELDS] {
        let first = batch_index * INVOICE_BATCH;
        assert(first < leaf_count, "batch starts past the invoice's last leaf");
        let left = leaf_count - first;
        let count = if left < INVOICE_BATCH {
            left
        } else {
            INVOICE_BATCH
        };

        // Safety: every hinted value is one a verification pins. `fold_batch` holds both keys to the
        // hashes the registry admitted and each claim to a proof of it, so a wrong hint has no
        // witness — see `invoice_escrow::hint`.
        let (claims, proofs) = unsafe { batch::<INVOICE_BATCH>(self.address, batch_index) };
        // Safety: as above; `assert_admitted` holds each key to its hash before a proof is read.
        let keys =
            unsafe { leaf_keys(self.address, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash) };

        let mut whole = fold_batch(deserialize(carry), have_carry, claims, proofs, count, keys);

        if first + INVOICE_BATCH < leaf_count {
            whole = deserialize(PaylinkEmail::at(self.address)
                .fold_invoice_leaves(
                    serialize(whole),
                    true,
                    batch_index + 1,
                    leaf_count,
                    leaf_vkey_hash,
                    final_leaf_vkey_hash,
                    base64_vkey_hash,
                )
                .call(self.context));
        }

        serialize(whole)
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

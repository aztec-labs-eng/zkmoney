use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
    use aztec::{
        macros::{functions::{authorize_once, external, internal, only_self}, storage::storage},
        messages::delivery::MessageDelivery,
        protocol::{address::{AztecAddress, EthAddress}, traits::ToField},
        state_vars::{SinglePrivateImmutable, StateVariable},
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

    // A fold call verifies a fixed number of leaf slots whether the invoice fills them or not, and
    // the transaction's ECCVM pays about 1,276 rows a slot against a fixed 32,768
    // (`circuits/invoiceTree/ECCVM.md`). So the body is folded by a chain of calls whose widths are
    // the set bits of `leaf_count`, widest first: every slot is a leaf and nothing is padding, and a
    // five-leaf body pays five verifications and two calls rather than eighteen. The widest call
    // bounds nothing; the budget does, on the wallet's side (`MAX_INVOICE_LEAVES`).
    global MAX_FOLD_LEAVES: u32 = 31;

    use aztec::utils::comparison::Comparator;
    use std::verify_proof_with_type;

    use aztec::public_checks::privately_check_timestamp;
    use invoice_claim::{
        CLAIM_FIELDS, deserialize, recursion::{assert_attachment_admitted, LEAF_PROOF_SIZE},
    };
    use invoice_escrow::{
        assert_locked_to_payee,
        attachment::{MAX_PAGE_ROOTS, verify_attachment_proofs},
        CANDIDATE_LIST_FIELDS,
        dkim_seam::DKIM_WITNESS_FIELDS,
        finalize,
        finalize_attached,
        hint::{attachment_keys, fold_slots, inflate_slot, objects_slot, page_root_slot},
    };
    use invoice_page::PAGE_CLAIM_FIELDS;
    use oidc_key_registry::OidcKeyRegistry;
    use paylink_note::{
        assert_invoice_funding, assert_tier_admits, assert_windows, consume_invoice, execute_claim,
        execute_claim_to_l1, execute_refund, get_note_and_unpack_data, pack_data, PaylinkNote,
        ROLE_IDENTITY, ROLE_INVOICE, ROLE_INVOICE_B64, ROLE_INVOICE_FINAL, ROLE_INVOICE_INFLATE,
        ROLE_INVOICE_OBJECTS, ROLE_INVOICE_PAGE, ROLE_INVOICE_PAGE_NODE, TIER_EMAIL, TIER_INVOICE,
        transfer, TRANSFER_META_LEN,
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
        refundable_until: u64,
        token_address: AztecAddress,
        sender: AztecAddress,
        meta: [Field; TRANSFER_META_LEN],
    ) {
        assert(!sender.is_zero(), "sender required");
        assert(!proof_registry.is_zero(), "proof registry required");
        assert_windows(from_claimable, until_claimable, refundable_until);
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
            proof_registry,
            refundable_until: refundable_until as Field,
            oidc_key_registry,
            tier: TIER_EMAIL,
            token_address,
        };

        // Constrained on-chain delivery tagged by the paylink contract itself, so anyone
        // holding the link can discover the note without registering the depositor as a sender.
        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        // `meta` lands in both parties' Transfer copies: the creator's memo and tag for the link
        // holder, and the link itself for the creator's own resync.
        transfer(sender, self.address, amount, token_address, meta, self.context);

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
    /// What this enforces: the invoice was signed under a DKIM key the registry admits for its `d=`,
    /// by a domain organizationally aligned with its From address, the signed body prints that From domain after an '@' (a leaf proves the bytes,
    /// `invoice_escrow::finalize` holds them to the signature), the note's `emailhash` is the
    /// payee field of that same domain, the leaves were made by the three circuits TIER_INVOICE
    /// admits at ROLE_INVOICE, ROLE_INVOICE_FINAL and ROLE_INVOICE_B64, their ranges partition the
    /// signed body and their hash chain closes on the signature's own `bh=`, the escrow holds
    /// exactly the invoiced total in the settlement token's base units, the signature had not
    /// expired within `INVOICE_PROOF_MAX_AGE` of the L2 head, and the invoice has not already
    /// funded an escrow.
    ///
    /// What it does NOT enforce: that `invoice.iban_hash` is the account the escrow's recipient
    /// actually feeds. The hash is published so a ROLE_PAYOUT proof can be held against it, but
    /// nothing verifies one here yet.
    /// See docs/proposals/paylink-proof-tiers.md.
    #[external("private")]
    fn deposit_with_invoice(
        amount: u128,
        proof_registry: AztecAddress,
        oidc_key_registry: AztecAddress,
        emailhash: Field,
        from_claimable: u64,
        until_claimable: u64,
        refundable_until: u64,
        token_address: AztecAddress,
        sender: AztecAddress,
        now: u64,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
        leaf_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
        meta: [Field; TRANSFER_META_LEN],
    ) {
        assert(!sender.is_zero(), "sender required");
        assert(!proof_registry.is_zero(), "proof registry required");
        assert_windows(from_claimable, until_claimable, refundable_until);

        privately_check_timestamp(Comparator.GTE, now, self.context);
        privately_check_timestamp(Comparator.LTE, now + INVOICE_PROOF_MAX_AGE, self.context);

        let folded = self.internal._fold_body(
            leaf_count,
            leaf_vkey_hash,
            final_leaf_vkey_hash,
            base64_vkey_hash,
        );

        let invoice = finalize(deserialize(folded), dkim, candidates, now);
        assert_locked_to_payee(emailhash, invoice);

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
            invoice.signer_key_hash,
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
            refundable_until: refundable_until as Field,
            oidc_key_registry,
            tier: TIER_INVOICE,
            token_address,
        };

        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(sender, self.address, amount, token_address, meta, self.context);

        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// `deposit_with_invoice`, for an invoice whose total and account are drawn inside an attached
    /// PDF.
    ///
    /// The leaves fold exactly as they do for a text body and reach the same digest. What differs is
    /// where the figures come from: the inflate proof, the objects proof and up to `MAX_PAGE_ROOTS`
    /// page roots, each a page leaf's proof or a `page_node`'s over a run of them, read from
    /// capsules like the leaves, each verified against a key the registry admitted at its own role,
    /// and held to one another and to the body's decoded window by `invoice_escrow::attachment`. A
    /// separate entry point rather than a flag, because both arms of an `if` are constrained in a
    /// private function: an absent attachment would still have to verify.
    #[external("private")]
    fn deposit_with_pdf_invoice(
        amount: u128,
        proof_registry: AztecAddress,
        oidc_key_registry: AztecAddress,
        emailhash: Field,
        from_claimable: u64,
        until_claimable: u64,
        refundable_until: u64,
        token_address: AztecAddress,
        sender: AztecAddress,
        now: u64,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
        inflate_vkey_hash: Field,
        page_vkey_hash: Field,
        objects_vkey_hash: Field,
        node_vkey_hash: Field,
        leaf_count: u32,
        page_root_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
        meta: [Field; TRANSFER_META_LEN],
    ) {
        assert(!sender.is_zero(), "sender required");
        assert(!proof_registry.is_zero(), "proof registry required");
        assert_windows(from_claimable, until_claimable, refundable_until);

        privately_check_timestamp(Comparator.GTE, now, self.context);
        privately_check_timestamp(Comparator.LTE, now + INVOICE_PROOF_MAX_AGE, self.context);

        let folded = self.internal._fold_body(
            leaf_count,
            leaf_vkey_hash,
            final_leaf_vkey_hash,
            base64_vkey_hash,
        );

        // Safety: every hinted value is one a verification pins, as for the leaves. The keys are
        // held to the admitted hashes before any proof is read against them.
        let keys = unsafe {
            attachment_keys(
                self.address,
                inflate_vkey_hash,
                page_vkey_hash,
                objects_vkey_hash,
                node_vkey_hash,
            )
        };
        assert_attachment_admitted(keys);
        // Safety: each proof is verified below against a key held to the registry; a hinted
        // claim must be that proof's public inputs, so a wrong hint has no witness.
        let (inflate, inflate_proof) = unsafe { inflate_slot(self.address) };
        // Safety: as above.
        let (objects, objects_proof) = unsafe { objects_slot(self.address) };
        let mut roots = [[0; PAGE_CLAIM_FIELDS]; MAX_PAGE_ROOTS];
        let mut root_proofs = [[0; LEAF_PROOF_SIZE]; MAX_PAGE_ROOTS];
        let mut root_is_node = [false; MAX_PAGE_ROOTS];
        for i in 0..MAX_PAGE_ROOTS {
            if i < page_root_count {
                // Safety: as above; the roots chain to one another and to the stream in
                // `join_attachment`, and a kind that names the wrong key has no witness.
                let (is_node, claim, proof) = unsafe { page_root_slot(self.address, i) };
                roots[i] = claim;
                root_proofs[i] = proof;
                root_is_node[i] = is_node;
            }
        }
        let attachment = verify_attachment_proofs(
            inflate,
            inflate_proof,
            roots,
            root_proofs,
            root_is_node,
            page_root_count,
            objects,
            objects_proof,
            keys,
        );

        let invoice = finalize_attached(deserialize(folded), dkim, candidates, now, attachment);
        assert_locked_to_payee(emailhash, invoice);

        assert_invoice_funding(
            proof_registry,
            TIER_INVOICE,
            ROLE_INVOICE,
            leaf_vkey_hash,
            token_address,
            amount,
            invoice.amount,
            invoice.signer_key_hash,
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
        assert_tier_admits(
            proof_registry,
            TIER_INVOICE,
            ROLE_INVOICE_PAGE_NODE,
            node_vkey_hash,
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
            refundable_until: refundable_until as Field,
            oidc_key_registry,
            tier: TIER_INVOICE,
            token_address,
        };

        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(sender, self.address, amount, token_address, meta, self.context);

        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// The body's leaves folded onto one claim by a chain of fold calls, one per set bit of
    /// `leaf_count`, widest first, so leaf `i` is verified in the call whose slots cover it and every
    /// slot is a leaf. The chain starts with the sentinel carry and `have_carry` false, which is what
    /// makes the first call's first slot the body's first chunk; each later call joins its first slot
    /// onto what the previous returned, under the same `fold` that joins a seam inside one.
    ///
    /// A call inside an `if` is made only when the branch is taken: the kernel sees the calls that
    /// happened, as `private_call_chain` exercises at witness-chosen depth.
    #[internal("private")]
    fn _fold_body(
        leaf_count: u32,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
    ) -> [Field; CLAIM_FIELDS] {
        assert(leaf_count != 0, "an invoice has no leaf");
        assert(leaf_count <= MAX_FOLD_LEAVES, "invoice has more leaves than the fold calls cover");
        let mut whole = [0; CLAIM_FIELDS];
        let mut have_carry = false;
        let mut first = 0;
        if leaf_count & 16 != 0 {
            whole = PaylinkEmail::at(self.address)
                .fold_invoice_leaves_16(whole, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
                .call(self.context);
            have_carry = true;
            first += 16;
        }
        if leaf_count & 8 != 0 {
            whole = PaylinkEmail::at(self.address)
                .fold_invoice_leaves_8(whole, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
                .call(self.context);
            have_carry = true;
            first += 8;
        }
        if leaf_count & 4 != 0 {
            whole = PaylinkEmail::at(self.address)
                .fold_invoice_leaves_4(whole, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
                .call(self.context);
            have_carry = true;
            first += 4;
        }
        if leaf_count & 2 != 0 {
            whole = PaylinkEmail::at(self.address)
                .fold_invoice_leaves_2(whole, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
                .call(self.context);
            have_carry = true;
            first += 2;
        }
        if leaf_count & 1 != 0 {
            whole = PaylinkEmail::at(self.address)
                .fold_invoice_leaves_1(whole, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
                .call(self.context);
        }
        whole
    }

    /// Verify `W` leaf proofs, `first` onward, and fold them onto the running claim: one MEGA
    /// circuit per width, the leaves and the keys read from capsules (`invoice_escrow::hint`).
    /// `carry` is unconstrained here, because a caller states it; what makes that sound is
    /// `#[only_self]` on every width: the caller is `_fold_body`, holding a value the kernel bound
    /// to the previous call's return, or the sentinel with `have_carry` false.
    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_16(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<16>(self.address, carry, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
    }

    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_8(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<8>(self.address, carry, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
    }

    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_4(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<4>(self.address, carry, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
    }

    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_2(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<2>(self.address, carry, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
    }

    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_1(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
        leaf_vkey_hash: Field,
        final_leaf_vkey_hash: Field,
        base64_vkey_hash: Field,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<1>(self.address, carry, have_carry, first, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)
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
        meta: [Field; TRANSFER_META_LEN],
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
            meta,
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
    /// is no L2 identity to gate. Consumes the same nullifier as `claim` and the refund, and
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
    /// the sender's authwit. Valid until `refundable_until`, and again once the claim window has
    /// expired; the branch is decided from the anchor block, not by the caller.
    #[authorize_once("sender", "authwit_nonce")]
    #[external("private")]
    fn refund(sender: AztecAddress, authwit_nonce: Field, meta: [Field; TRANSFER_META_LEN]) {
        assert_is_initialized_private(self.context);
        assert(!sender.is_zero(), "sender required");
        execute_refund(
            sender,
            self.address,
            self.storage.paylink_email_note.get_storage_slot(),
            meta,
            self.context,
        );
    }

    // utility function to get the note
    #[external("utility")]
    unconstrained fn sync_note() -> pub PaylinkNote {
        assert_is_initialized_utility(self.context);
        let note = self.storage.paylink_email_note.view_note();
        note
    }
}

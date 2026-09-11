mod admission;
mod admission_keys;
mod circuit_keys;
mod payout;
mod settle;
mod terms;

use aztec::macros::aztec;

/// A link that pays one invoice to the bank account it names, through a Bridge transfer, and whose
/// address commits to the terms of that payment.
///
/// The salt is `InvoiceTerms::hash`: payer, token, payee domain, account, invoiced total and
/// currency, Bridge intent, and the funded amount. `fund` pulls the funded amount from the payer.
/// `claim` (`claim_pdf` for an invoice drawn in an attached PDF) verifies the invoice, the operator's
/// admission of its DKIM key, Bridge's signed transfer and the operator's admission of Bridge's key,
/// holds all of it to the terms (`settle`), spends the invoice at `InvoiceNullifiers`, and withdraws
/// everything to the deposit address Bridge named. There is no amount and no recipient argument:
/// both come from the terms and the proofs. Nothing is public.
#[aztec]
pub contract PaylinkInvoice {
    use aztec::{
        macros::functions::{authorize_once, external, internal, only_self},
        oracle::get_contract_instance::get_contract_instance,
        protocol::address::AztecAddress,
    };
    use aztec::macros::functions::initialization_utils::{
        assert_is_initialized_private, mark_as_initialized_from_private_initializer,
    };

    // How long after an invoice's `now` its claim may land. The DKIM signature is asserted
    // unexpired at `now`; bounding the gap is what stops a stale clock admitting an expired one.
    global INVOICE_PROOF_MAX_AGE: u64 = 86400;

    // A fold call verifies a fixed number of leaf slots whether the invoice fills them or not, and
    // the transaction's ECCVM pays about 1,276 rows a slot against a fixed 32,768
    // (`circuits/invoiceTree/ECCVM.md`). So the body is folded by a chain of calls whose widths are
    // the set bits of `leaf_count`, widest first: every slot is a leaf and nothing is padding.
    global MAX_FOLD_LEAVES: u32 = 31;

    use crate::admission::{assert_bridge_admitted, assert_dkim_admitted, WITHDRAW_TIP};
    use crate::admission_keys::INVOICE_NULLIFIERS;
    use crate::circuit_keys::{
        INFLATE_VKEY_HASH, LEAF_B64_VKEY_HASH, LEAF_FINAL_VKEY_HASH, LEAF_VKEY_HASH,
        OBJECTS_VKEY_HASH, PAGE_NODE_VKEY_HASH, PAGE_VKEY_HASH, PAYOUT_VKEY_HASH,
    };
    use crate::payout::{PAYOUT_FIELDS, payout_slot, read};
    use crate::settle::assert_settles;
    use crate::terms::InvoiceTerms;
    use invoice_claim::{
        CLAIM_FIELDS, deserialize,
        recursion::{assert_attachment_admitted, commit, HONK_IDENTIFIER, LEAF_PROOF_SIZE},
    };
    use invoice_escrow::{
        attachment::{MAX_PAGE_ROOTS, verify_attachment_proofs},
        CANDIDATE_LIST_FIELDS,
        dkim_seam::DKIM_WITNESS_FIELDS,
        finalize,
        finalize_attached,
        hint::{attachment_keys, fold_slots, inflate_slot, objects_slot, page_root_slot},
        InvoiceClaim,
    };
    use invoice_nullifiers::InvoiceNullifiers;
    use invoice_page::PAGE_CLAIM_FIELDS;
    use oxide_token_contract::OxideToken;
    use paylink_note::transfer;
    use std::verify_proof_with_type;

    /// Pull the funded amount from the payer. Once: it marks the escrow initialized, and a second
    /// call collides on that nullifier.
    #[external("private")]
    fn fund(terms: InvoiceTerms) {
        self.internal._assert_terms(terms);
        assert(!terms.payer.is_zero(), "payer required");
        transfer(terms.payer, self.address, terms.funded, terms.token, self.context);
        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// Pay the invoice whose body the leaves read: `leaf_count` leaves, in capsules.
    #[external("private")]
    fn claim(
        terms: InvoiceTerms,
        now: u64,
        leaf_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
        dkim_expiry: u64,
        dkim_signature: [Field; 4],
        payout: [Field; PAYOUT_FIELDS],
        bridge_expiry: u64,
        bridge_signature: [Field; 4],
    ) {
        assert_is_initialized_private(self.context);
        self.internal._assert_terms(terms);
        let folded = self.internal._fold_body(leaf_count);
        let invoice = finalize(deserialize(folded), dkim, candidates, now);
        self.internal._settle(
            terms,
            invoice,
            now,
            dkim_expiry,
            dkim_signature,
            payout,
            bridge_expiry,
            bridge_signature,
        );
    }

    /// `claim`, for an invoice whose total, currency and account are drawn inside an attached PDF.
    /// Those three are the pages' (`finalize_attached`); the email body's account is not read. A
    /// separate entry point rather than a flag, because both arms of an `if` are constrained.
    #[external("private")]
    fn claim_pdf(
        terms: InvoiceTerms,
        now: u64,
        leaf_count: u32,
        page_root_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
        dkim_expiry: u64,
        dkim_signature: [Field; 4],
        payout: [Field; PAYOUT_FIELDS],
        bridge_expiry: u64,
        bridge_signature: [Field; 4],
    ) {
        assert_is_initialized_private(self.context);
        self.internal._assert_terms(terms);
        let folded = self.internal._fold_body(leaf_count);

        // Safety: every hinted value is one a verification pins. The keys are held to
        // `circuit_keys` before any proof is read against them.
        let keys = unsafe {
            attachment_keys(
                self.address,
                INFLATE_VKEY_HASH,
                PAGE_VKEY_HASH,
                OBJECTS_VKEY_HASH,
                PAGE_NODE_VKEY_HASH,
            )
        };
        assert_attachment_admitted(keys);
        // Safety: each proof is verified below against a key held to `circuit_keys`; a hinted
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
        self.internal._settle(
            terms,
            invoice,
            now,
            dkim_expiry,
            dkim_signature,
            payout,
            bridge_expiry,
            bridge_signature,
        );
    }

    /// The payer takes the funds back. After a claim there is nothing left to take.
    #[authorize_once("payer", "authwit_nonce")]
    #[external("private")]
    fn refund(payer: AztecAddress, terms: InvoiceTerms, authwit_nonce: Field) {
        assert_is_initialized_private(self.context);
        self.internal._assert_terms(terms);
        assert(payer == terms.payer, "not the payer");
        transfer(self.address, payer, terms.funded, terms.token, self.context);
    }

    #[internal("private")]
    fn _assert_terms(terms: InvoiceTerms) {
        assert(
            get_contract_instance(self.address).salt == terms.hash(),
            "the terms are not this escrow's",
        );
    }

    /// Everything after the invoice is decided, all of it private: Bridge's transfer, both keys'
    /// admissions, the clock, the invoice's nullifier, and the withdrawal.
    ///
    /// The include-by timestamp is capped at `now + INVOICE_PROOF_MAX_AGE` and at both admissions'
    /// expiries, and the protocol refuses a transaction past its include-by, so each bound holds at
    /// inclusion.
    #[internal("private")]
    fn _settle(
        terms: InvoiceTerms,
        invoice: InvoiceClaim,
        now: u64,
        dkim_expiry: u64,
        dkim_signature: [Field; 4],
        payout: [Field; PAYOUT_FIELDS],
        bridge_expiry: u64,
        bridge_signature: [Field; 4],
    ) {
        // Safety: the key is held to `PAYOUT_VKEY_HASH` and the proof verified against it.
        let (vk, proof) = unsafe { payout_slot(self.address) };
        assert(commit(vk) == PAYOUT_VKEY_HASH, "the payout key is not the admitted one");
        verify_proof_with_type(vk, proof, payout, PAYOUT_VKEY_HASH, HONK_IDENTIFIER);
        let transfer_proven = read(payout);

        let recipient = assert_settles(terms, invoice, transfer_proven);

        let chain_id = self.context.chain_id();
        let version = self.context.version();
        assert_dkim_admitted(invoice.signer_key_hash, dkim_expiry, dkim_signature, chain_id, version);
        assert_bridge_admitted(
            transfer_proven.bridge_key_hash,
            bridge_expiry,
            bridge_signature,
            chain_id,
            version,
        );
        self.context.set_expiration_timestamp(now + INVOICE_PROOF_MAX_AGE);
        self.context.set_expiration_timestamp(dkim_expiry);
        self.context.set_expiration_timestamp(bridge_expiry);

        InvoiceNullifiers::at(INVOICE_NULLIFIERS).consume(invoice.nullifier).call(self.context);

        recipient.validate();
        OxideToken::at(terms.token)
            .withdraw(self.address, recipient, terms.funded, WITHDRAW_TIP, 0, 0)
            .call(self.context);
    }

    /// The body's leaves folded onto one claim by a chain of fold calls, one per set bit of
    /// `leaf_count`, widest first. The chain starts with the sentinel carry and `have_carry` false;
    /// each later call joins its first slot onto what the previous returned.
    #[internal("private")]
    fn _fold_body(leaf_count: u32) -> [Field; CLAIM_FIELDS] {
        assert(leaf_count != 0, "an invoice has no leaf");
        assert(leaf_count <= MAX_FOLD_LEAVES, "invoice has more leaves than the fold calls cover");
        let mut whole = [0; CLAIM_FIELDS];
        let mut have_carry = false;
        let mut first = 0;
        if leaf_count & 16 != 0 {
            whole = PaylinkInvoice::at(self.address).fold_invoice_leaves_16(whole, have_carry, first).call(
                self.context,
            );
            have_carry = true;
            first += 16;
        }
        if leaf_count & 8 != 0 {
            whole = PaylinkInvoice::at(self.address).fold_invoice_leaves_8(whole, have_carry, first).call(
                self.context,
            );
            have_carry = true;
            first += 8;
        }
        if leaf_count & 4 != 0 {
            whole = PaylinkInvoice::at(self.address).fold_invoice_leaves_4(whole, have_carry, first).call(
                self.context,
            );
            have_carry = true;
            first += 4;
        }
        if leaf_count & 2 != 0 {
            whole = PaylinkInvoice::at(self.address).fold_invoice_leaves_2(whole, have_carry, first).call(
                self.context,
            );
            have_carry = true;
            first += 2;
        }
        if leaf_count & 1 != 0 {
            whole = PaylinkInvoice::at(self.address).fold_invoice_leaves_1(whole, have_carry, first).call(
                self.context,
            );
        }
        whole
    }

    /// Verify `W` leaf proofs, `first` onward, and fold them onto the running claim, the leaves and
    /// keys read from capsules (`invoice_escrow::hint`), each key held to `circuit_keys`. `carry` is
    /// sound because of `#[only_self]`: the caller is `_fold_body`, holding a value the kernel bound
    /// to the previous call's return, or the sentinel with `have_carry` false.
    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_16(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<16>(self.address, carry, have_carry, first, LEAF_VKEY_HASH, LEAF_FINAL_VKEY_HASH, LEAF_B64_VKEY_HASH)
    }

    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_8(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<8>(self.address, carry, have_carry, first, LEAF_VKEY_HASH, LEAF_FINAL_VKEY_HASH, LEAF_B64_VKEY_HASH)
    }

    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_4(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<4>(self.address, carry, have_carry, first, LEAF_VKEY_HASH, LEAF_FINAL_VKEY_HASH, LEAF_B64_VKEY_HASH)
    }

    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_2(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<2>(self.address, carry, have_carry, first, LEAF_VKEY_HASH, LEAF_FINAL_VKEY_HASH, LEAF_B64_VKEY_HASH)
    }

    #[only_self]
    #[external("private")]
    fn fold_invoice_leaves_1(
        carry: [Field; CLAIM_FIELDS],
        have_carry: bool,
        first: u32,
    ) -> [Field; CLAIM_FIELDS] {
        fold_slots::<1>(self.address, carry, have_carry, first, LEAF_VKEY_HASH, LEAF_FINAL_VKEY_HASH, LEAF_B64_VKEY_HASH)
    }
}

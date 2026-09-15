mod circuit_keys;
mod class_keys;
mod parameters;
mod payout;
mod settle;
mod swap;
mod terms;

use aztec::macros::aztec;

/// A link that pays one invoice to the bank account it names, through a Bridge transfer, and whose
/// address commits to the terms of that payment.
///
/// The salt is `InvoiceTerms::hash`: payer, token, payee domain, account, invoiced total and
/// currency, Bridge intent, the funded amount, the swap factory and the relayer tip. `claim`
/// (`claim_pdf` for an invoice drawn in an attached PDF) pulls the funded amount from the payer,
/// verifies the invoice and Bridge's signed transfer, holds both to the terms (`settle`), including
/// the two signing keys the address commits to, spends the invoice at `InvoiceNullifiers`, and
/// withdraws everything to the swap escrow that pays the deposit address Bridge named in USDC
/// (`swap`). There is no amount and no recipient argument: both come from the terms and the proofs.
/// Nothing is public.
#[aztec]
pub contract PaylinkInvoice {
    use aztec::{
        macros::functions::{external, internal, only_self},
        oracle::get_contract_instance::get_contract_instance,
        protocol::address::AztecAddress,
    };
    use aztec::macros::functions::initialization_utils::mark_as_initialized_from_private_initializer;

    // How long after an invoice's `now` its claim may land. The DKIM signature is asserted
    // unexpired at `now`; bounding the gap is what stops a stale clock admitting an expired one.
    global INVOICE_PROOF_MAX_AGE: u64 = 86400;

    // A fold call verifies a fixed number of leaf slots whether the invoice fills them or not, and
    // the transaction's ECCVM pays about 1,276 rows a slot against a fixed 32,768
    // (`circuits/invoiceTree/ECCVM.md`). So the body is folded by a chain of calls whose widths are
    // the set bits of `leaf_count`, widest first: every slot is a leaf and nothing is padding.
    global MAX_FOLD_LEAVES: u32 = 31;

    use crate::class_keys::INVOICE_NULLIFIERS;
    use crate::parameters::WITHDRAW_TIP;
    use crate::circuit_keys::{
        INFLATE_VKEY_HASH, LEAF_B64_VKEY_HASH, LEAF_FINAL_VKEY_HASH, LEAF_VKEY_HASH,
        OBJECTS_VKEY_HASH, PAGE_NODE_VKEY_HASH, PAGE_VKEY_HASH, PAYOUT_VKEY_HASH,
        PDF_LEAF_VKEY_HASH, PDF_FINAL_VKEY_HASH, PDF_BASE64_VKEY_HASH, PDF_BODY_NODE_VKEY_HASH,
    };
    use crate::payout::{PAYOUT_FIELDS, payout_slot, read};
    use crate::settle::assert_settles;
    use crate::swap::{swap_escrow_address, SwapArgs};

    /// `OxideToken::WITHDRAW_META_LEN`, named here because a function's ABI cannot read it from a path.
    global WITHDRAW_META_LEN: u32 = 7;
    use crate::terms::InvoiceTerms;
    use invoice_claim::{
        CLAIM_FIELDS, deserialize,
        recursion::{commit, HONK_IDENTIFIER, LEAF_PROOF_SIZE},
    };
    use invoice_escrow::{
        CANDIDATE_LIST_FIELDS,
        dkim_seam::DKIM_WITNESS_FIELDS,
        finalize,
        finalize_pdf,
        hint::fold_slots,
        pdf_hint::verify_slots as verify_pdf_slots,
        InvoiceClaim,
    };
    use invoice_nullifiers::InvoiceNullifiers;
    use oxide_token_contract::OxideToken;
    use paylink_note::{transfer, TRANSFER_META_LEN};
    use std::verify_proof_with_type;

    /// Pay the invoice whose body the leaves read: `leaf_count` leaves, in capsules. The payer's
    /// funds are pulled and withdrawn in this one call; the escrow never holds them between
    /// transactions, and marking it initialized here is what refuses a second pull.
    #[external("private")]
    fn claim(
        terms: InvoiceTerms,
        now: u64,
        leaf_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
        payout: [Field; PAYOUT_FIELDS],
        swap: SwapArgs,
        meta: [Field; WITHDRAW_META_LEN],
    ) {
        self.internal._pull(terms);
        let folded = self.internal._fold_body(leaf_count);
        let invoice = finalize(deserialize(folded), dkim, candidates, now);
        self.internal._settle(terms, invoice, now, payout, swap, meta);
    }

    /// `claim`, for an invoice whose total, currency and account are drawn inside an attached PDF.
    /// Those three are the pages' (`finalize_pdf`); the email body's account is not read. A
    /// separate entry point rather than a flag, because both arms of an `if` are constrained.
    #[external("private")]
    fn claim_pdf(
        terms: InvoiceTerms,
        now: u64,
        page_count: u32,
        dkim: [Field; DKIM_WITNESS_FIELDS],
        candidates: [Field; CANDIDATE_LIST_FIELDS],
        payout: [Field; PAYOUT_FIELDS],
        swap: SwapArgs,
        meta: [Field; WITHDRAW_META_LEN],
    ) {
        self.internal._pull(terms);
        let (body, attachment) = verify_pdf_slots(
            self.address,
            page_count,
            [PDF_LEAF_VKEY_HASH, PDF_FINAL_VKEY_HASH, PDF_BASE64_VKEY_HASH, PDF_BODY_NODE_VKEY_HASH],
            [INFLATE_VKEY_HASH, PAGE_VKEY_HASH, OBJECTS_VKEY_HASH, PAGE_NODE_VKEY_HASH],
        );
        let invoice = finalize_pdf(body, dkim, candidates, now, attachment);
        self.internal._settle(terms, invoice, now, payout, swap, meta);
    }

    /// The terms are this escrow's, and the payer's funds arrive. Once: the initialization
    /// nullifier refuses a second pull.
    #[internal("private")]
    fn _pull(terms: InvoiceTerms) {
        assert(
            get_contract_instance(self.address).salt == terms.hash(),
            "the terms are not this escrow's",
        );
        assert(!terms.payer.is_zero(), "payer required");
        transfer(terms.payer, self.address, terms.funded, terms.token, [0; TRANSFER_META_LEN], self.context);
        mark_as_initialized_from_private_initializer(self.context, false);
    }

    /// Everything after the invoice is decided, all of it private: Bridge's transfer, the clock, the
    /// invoice's nullifier, and the withdrawal to the swap escrow that pays Bridge's address in
    /// what it asked for. `meta` rides the withdrawer's own `Withdraw` event unread, so a device
    /// can rebuild the swap from chain alone.
    ///
    /// The include-by timestamp is capped at `now + INVOICE_PROOF_MAX_AGE`, and the protocol
    /// refuses a transaction past its include-by, so the bound holds at inclusion.
    #[internal("private")]
    fn _settle(
        terms: InvoiceTerms,
        invoice: InvoiceClaim,
        now: u64,
        payout: [Field; PAYOUT_FIELDS],
        swap: SwapArgs,
        meta: [Field; WITHDRAW_META_LEN],
    ) {
        // Safety: the key is held to `PAYOUT_VKEY_HASH` and the proof verified against it.
        let (vk, proof) = unsafe { payout_slot(self.address) };
        assert(commit(vk) == PAYOUT_VKEY_HASH, "the payout key is not the admitted one");
        verify_proof_with_type(vk, proof, payout, PAYOUT_VKEY_HASH, HONK_IDENTIFIER);
        let transfer_proven = read(payout);

        // Both keys are terms, so `assert_settles` holds each proof to the key this address commits
        // to. Nothing here vouches for either one.
        let deposit = assert_settles(terms, invoice, transfer_proven);

        self.context.set_expiration_timestamp(now + INVOICE_PROOF_MAX_AGE);

        InvoiceNullifiers::at(INVOICE_NULLIFIERS).consume(invoice.nullifier).call(self.context);

        deposit.validate();
        let recipient = swap_escrow_address(terms.swap_factory, deposit, terms.relayer_tip, swap);
        recipient.validate();
        OxideToken::at(terms.token)
            .withdraw(self.address, recipient, terms.funded, WITHDRAW_TIP, 0, meta, 0)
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

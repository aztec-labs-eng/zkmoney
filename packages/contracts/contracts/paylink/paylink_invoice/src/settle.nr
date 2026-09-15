//! What a proven invoice and a proven Bridge transfer must say for the escrow to pay out, held to
//! the terms its address commits to. Pure, so every refusal is tested without a proof.
//!
//! For a PDF invoice the invoice side is what the pages prove: `finalize_attached` takes the total,
//! the currency and the account from the PDF and never from the email body.

use crate::{
    class_keys::{FUNDING_CURRENCY, FUNDING_CUT, FUNDING_RAIL},
    parameters::WITHDRAW_TIP,
    payout::{deposit_address, Payout, payout_commitment},
    swap::min_out,
    terms::InvoiceTerms,
};
use aztec::protocol::address::EthAddress;
use invoice_escrow::{assert_locked_to_payee, InvoiceClaim};

/// Where the funds go: the deposit address Bridge named for this transfer.
pub fn assert_settles(terms: InvoiceTerms, invoice: InvoiceClaim, payout: Payout) -> EthAddress {
    assert_locked_to_payee(terms.payee_domain_hash, invoice);
    // A figure printed bare, its currency only in a heading, is refused rather than read as any.
    assert(invoice.currency != 0, "the invoice names no currency");
    assert(invoice.amount == terms.invoice_minor, "the invoice total is not the terms'");
    assert(invoice.currency == terms.currency, "the invoice currency is not the terms'");
    assert(invoice.iban_hash == terms.iban_hash, "the invoice account is not the terms'");
    // The address commits to both signing keys, so a proof under any other key is a proof about a
    // different escrow. Named here so the refusal is readable rather than an address that misses.
    assert(invoice.signer_key_hash == terms.dkim_key_hash, "the invoice key is not the terms'");

    assert(payout.iban_hash == terms.iban_hash, "the payout account is not the terms'");
    assert(payout.bridge_key_hash == terms.bridge_key_hash, "the payout key is not the terms'");
    assert(
        payout.commitment == payout_commitment(terms.intent_len, terms.intent, terms.iban_hash),
        "the payout reference is not this intent's",
    );
    assert(payout.destination_minor == invoice.amount, "the payout amount is not the invoice total");
    assert(
        payout.destination_currency == invoice.currency,
        "the payout currency is not the invoice currency",
    );

    assert(payout.source_currency == FUNDING_CURRENCY, "the payout is funded in another currency");
    assert(payout.source_rail == FUNDING_RAIL, "the payout is funded on another rail");
    let source = payout.source_amount as u128;
    assert(source as Field == payout.source_amount, "the payout source amount is out of range");
    // The withdrawal lands at the swap escrow less the tip and the cut, the escrow keeps the
    // relayer's tip, and its worst rate turns the rest into no less than Bridge asks for.
    assert(
        terms.funded > WITHDRAW_TIP + FUNDING_CUT + terms.relayer_tip,
        "the escrow holds nothing to swap",
    );
    let swap_input = terms.funded - WITHDRAW_TIP - FUNDING_CUT - terms.relayer_tip;
    assert(min_out(swap_input) >= source, "the escrow does not hold what Bridge asks to be sent");

    deposit_address(payout.deposit_address_len, payout.deposit_address)
}

mod tests {
    use super::assert_settles;
    use crate::{
        class_keys::{FUNDING_CURRENCY, FUNDING_CUT, FUNDING_RAIL},
        parameters::WITHDRAW_TIP,
        payout::{Payout, payout_commitment},
        swap::{BPS, STABLE_SLIPPAGE_BPS},
        terms::InvoiceTerms,
    };
    use aztec::protocol::{address::{AztecAddress, EthAddress}, traits::FromField};
    use invoice_escrow::InvoiceClaim;

    global EUR: Field = 0x455552;
    global USD: Field = 0x555344;
    global ACCOUNT: Field = 0x25e702fbabdc50820331db210dec66c390a1cc68aef59ac9164517b053cb4945;
    global OTHER_ACCOUNT: Field = 0x1234;
    global PAYEE: Field = 0xabc;
    global INTENT: [Field; 3] = [0x646e697764726f6e2d746e65746e69, 0, 0];
    global SOURCE: u128 = 313760000000000000000;
    /// The keys the address commits to: the supplier's DKIM key and Bridge's webhook key.
    global DKIM_KEY: Field = 2;
    global BRIDGE_KEY: Field = 3;
    global RELAYER_TIP: u128 = 1000000000000000000;
    global SWAP_FACTORY: Field = 0x1111111111111111111111111111111111111111;

    /// The least DAI whose worst swap still yields `source`.
    fn swap_input(source: u128) -> u128 {
        (source * BPS + (BPS - STABLE_SLIPPAGE_BPS) - 1) / (BPS - STABLE_SLIPPAGE_BPS)
    }

    fn terms() -> InvoiceTerms {
        InvoiceTerms {
            payer: AztecAddress::from_field(7),
            token: AztecAddress::from_field(8),
            payee_domain_hash: PAYEE,
            iban_hash: ACCOUNT,
            invoice_minor: 28785,
            currency: EUR,
            intent_len: 15,
            intent: INTENT,
            funded: swap_input(SOURCE) + WITHDRAW_TIP + FUNDING_CUT + RELAYER_TIP,
            swap_factory: EthAddress::from_field(SWAP_FACTORY),
            relayer_tip: RELAYER_TIP,
            dkim_key_hash: DKIM_KEY,
            bridge_key_hash: BRIDGE_KEY,
        }
    }

    /// What the PDF proves.
    fn pdf() -> InvoiceClaim {
        InvoiceClaim {
            payee_domain_hash: PAYEE,
            amount: 28785,
            currency: EUR,
            reference: 0,
            nullifier: 1,
            signer_key_hash: DKIM_KEY,
            iban_hash: ACCOUNT,
        }
    }

    /// Bridge's transfer for that invoice, funded by exactly what the escrow holds.
    fn payout() -> Payout {
        Payout {
            bridge_key_hash: BRIDGE_KEY,
            iban_hash: ACCOUNT,
            deposit_address_len: 42,
            deposit_address: [
                0x61646235323966323637316431666235666135643538613034383966317830,
                0x3438396631303234636464,
                0,
            ],
            commitment: payout_commitment(15, INTENT, ACCOUNT),
            destination_minor: 28785,
            destination_currency: EUR,
            source_amount: SOURCE as Field,
            source_currency: FUNDING_CURRENCY,
            source_rail: FUNDING_RAIL,
        }
    }

    #[test]
    fn a_transfer_that_pays_the_pdf_settles_to_its_deposit_address() {
        assert_eq(
            assert_settles(terms(), pdf(), payout()),
            EthAddress::from_field(0x1f9840a85d5af5bf1d1762f925bdaddc4201f984),
        );
    }

    #[test(should_fail_with = "the escrow does not hold what Bridge asks to be sent")]
    fn an_escrow_funded_for_the_source_alone_is_short_at_the_worst_rate() {
        let mut short = terms();
        short.funded = SOURCE + WITHDRAW_TIP + FUNDING_CUT + RELAYER_TIP;
        let _ = assert_settles(short, pdf(), payout());
    }

    #[test(should_fail_with = "the payout account is not the terms'")]
    fn a_payout_to_another_account_than_the_pdf_is_refused() {
        let mut other = payout();
        other.iban_hash = OTHER_ACCOUNT;
        let _ = assert_settles(terms(), pdf(), other);
    }

    #[test(should_fail_with = "the invoice account is not the terms'")]
    fn a_pdf_naming_another_account_than_the_terms_is_refused() {
        let mut invoice = pdf();
        invoice.iban_hash = OTHER_ACCOUNT;
        let _ = assert_settles(terms(), invoice, payout());
    }

    #[test(should_fail_with = "the payout amount is not the invoice total")]
    fn a_payout_amount_other_than_the_pdf_is_refused() {
        let mut other = payout();
        other.destination_minor = 28786;
        let _ = assert_settles(terms(), pdf(), other);
    }

    #[test(should_fail_with = "the payout currency is not the invoice currency")]
    fn a_payout_currency_other_than_the_pdf_is_refused() {
        let mut other = payout();
        other.destination_currency = USD;
        let _ = assert_settles(terms(), pdf(), other);
    }

    #[test(should_fail_with = "the invoice total is not the terms'")]
    fn terms_with_another_total_than_the_pdf_are_refused() {
        let mut bound = terms();
        bound.invoice_minor = 28700;
        let _ = assert_settles(bound, pdf(), payout());
    }

    #[test(should_fail_with = "the invoice currency is not the terms'")]
    fn terms_in_another_currency_than_the_pdf_are_refused() {
        let mut bound = terms();
        bound.currency = USD;
        let _ = assert_settles(bound, pdf(), payout());
    }

    #[test(should_fail_with = "the invoice names no currency")]
    fn a_pdf_with_no_currency_is_refused() {
        let mut invoice = pdf();
        invoice.currency = 0;
        let mut bound = terms();
        bound.currency = 0;
        let _ = assert_settles(bound, invoice, payout());
    }

    /// The supplier's key is a term, so an invoice signed under another key pays nothing here.
    #[test(should_fail_with = "the invoice key is not the terms'")]
    fn an_invoice_signed_under_another_key_is_refused() {
        let mut invoice = pdf();
        invoice.signer_key_hash = DKIM_KEY + 1;
        let _ = assert_settles(terms(), invoice, payout());
    }

    /// And Bridge's, so a transfer signed by anyone else is a transfer for another escrow.
    #[test(should_fail_with = "the payout key is not the terms'")]
    fn a_transfer_signed_under_another_key_is_refused() {
        let mut other = payout();
        other.bridge_key_hash = BRIDGE_KEY + 1;
        let _ = assert_settles(terms(), pdf(), other);
    }

    #[test(should_fail_with = "the payout reference is not this intent's")]
    fn a_transfer_minted_for_another_intent_is_refused() {
        let mut other = payout();
        other.commitment = payout_commitment(15, [INTENT[0] + 1, 0, 0], ACCOUNT);
        let _ = assert_settles(terms(), pdf(), other);
    }

    #[test(should_fail_with = "the escrow does not hold what Bridge asks to be sent")]
    fn a_transfer_asking_for_more_than_the_escrow_holds_is_refused() {
        let mut other = payout();
        other.source_amount = (SOURCE + 1) as Field;
        let _ = assert_settles(terms(), pdf(), other);
    }

    #[test(should_fail_with = "the payout is funded in another currency")]
    fn a_transfer_funded_in_another_currency_is_refused() {
        let mut other = payout();
        other.source_currency = 0x75736474;
        let _ = assert_settles(terms(), pdf(), other);
    }

    #[test(should_fail_with = "the payout is funded on another rail")]
    fn a_transfer_funded_on_another_rail_is_refused() {
        let mut other = payout();
        other.source_rail = 0x62617365;
        let _ = assert_settles(terms(), pdf(), other);
    }

    #[test(should_fail_with = "note lock is not the invoice's From domain")]
    fn an_invoice_from_another_domain_is_refused() {
        let mut invoice = pdf();
        invoice.payee_domain_hash = PAYEE + 1;
        let _ = assert_settles(terms(), invoice, payout());
    }
}

use aztec::macros::aztec;

/// The invoices that have funded an escrow, as nullifiers.
///
/// An escrow's own nullifiers are siloed to its counterfactual address, so they cannot stop a second
/// escrow funding the same invoice. This is the one address every escrow shares. Private-only and
/// initializerless, so its address is fixed by its class and it is never deployed.
///
/// Permissionless: the nullifier is derived from the invoice's DKIM signature, so spending one early
/// means already holding the email.
#[aztec]
pub contract InvoiceNullifiers {
    use aztec::macros::functions::external;
    use poseidon::poseidon2::Poseidon2;

    /// "invoice-spent". This contract holds no notes and no initializer, so the tag is the only
    /// thing keeping its nullifiers apart from anything else it could push.
    global SPENT_TAG: Field = 0x696e766f6963652d7370656e74;

    #[external("private")]
    fn consume(invoice_nullifier: Field) {
        self.context.push_nullifier_unsafe(Poseidon2::hash([SPENT_TAG, invoice_nullifier], 2));
    }
}

//! What an escrow's address commits to. The salt is `hash()`, and every function that moves funds
//! holds the instance it runs as to it, so the terms are the escrow's and never the caller's.

use aztec::protocol::{address::AztecAddress, traits::{Deserialize, Serialize, ToField}};
use poseidon::poseidon2::Poseidon2;

/// "invoice-terms".
global TERMS_TAG: Field = 0x696e766f6963652d7465726d73;

#[derive(Deserialize, Eq, Serialize)]
pub struct InvoiceTerms {
    /// Funds the escrow, and is the only one it refunds.
    pub payer: AztecAddress,
    pub token: AztecAddress,
    /// `invoice_dkim::payee_field` of the invoice's From domain.
    pub payee_domain_hash: Field,
    /// The account the invoice names, and the one Bridge pays.
    pub iban_hash: Field,
    /// The invoiced total in minor units, and its ISO-4217 code packed big-endian.
    pub invoice_minor: Field,
    pub currency: Field,
    /// The Bridge intent as `payoutAttest` packs it: byte length, then 31 bytes a field.
    pub intent_len: Field,
    pub intent: [Field; 3],
    /// What `fund` pulls: Bridge's source amount, the processor tip and the portal cut.
    pub funded: u128,
}

impl InvoiceTerms {
    pub fn hash(self) -> Field {
        Poseidon2::hash(
            [
                TERMS_TAG,
                self.payer.to_field(),
                self.token.to_field(),
                self.payee_domain_hash,
                self.iban_hash,
                self.invoice_minor,
                self.currency,
                self.intent_len,
                self.intent[0],
                self.intent[1],
                self.intent[2],
                self.funded as Field,
            ],
            12,
        )
    }
}

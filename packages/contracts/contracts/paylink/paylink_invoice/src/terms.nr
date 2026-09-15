//! What an escrow's address commits to. The salt is `hash()`, and every function that moves funds
//! holds the instance it runs as to it, so the terms are the escrow's and never the caller's.
//!
//! The two signing keys are terms like any other: the payer resolves the supplier's DKIM key over
//! DNS when it reads the invoice and holds Bridge's webhook key as configuration, and funding this
//! address is committing to both. A claim citing any other key belongs to a different escrow at a
//! different address and cannot touch these funds.

use aztec::protocol::{address::{AztecAddress, EthAddress}, traits::{Deserialize, Serialize, ToField}};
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
    /// What the claim pulls: the DAI the swap needs for Bridge's source amount at the escrow's
    /// worst rate, the processor tip, the portal cut and the relayer tip.
    pub funded: u128,
    /// The `SwapEscrowFactory` the withdrawal's swap escrow derives from, and the DAI it pays
    /// whoever runs the swap. A withdrawal to any other factory's escrow is a different address.
    pub swap_factory: EthAddress,
    pub relayer_tip: u128,
    /// `invoice_dkim::dkim_key_hash` of the key the invoice must be signed under.
    pub dkim_key_hash: Field,
    /// `payoutAttest::webhook::bridge_key_hash` of the key the transfer must be signed under.
    pub bridge_key_hash: Field,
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
                self.swap_factory.to_field(),
                self.relayer_tip as Field,
                self.dkim_key_hash,
                self.bridge_key_hash,
            ],
            16,
        )
    }
}

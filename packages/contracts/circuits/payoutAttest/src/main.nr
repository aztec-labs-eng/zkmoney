mod amount;
mod hash;
mod webhook;
mod tests;
mod vectors;

use amount::{currency_code, minor_units};
use hash::{deposit_address_hash, field_from_hex, pack_address, payout_commitment};
use webhook::{
    count_token, flat_object, lowercased, member, string_value, verify_webhook, WebhookWitness,
};

/// Longest signed preimage the scan covers: `"{timestamp}.{body}"`, as delivered.
///
/// SHA-256 is ~68 gates a byte and every block up to this bound is compressed whether the delivery
/// fills it or not, so this is the one number that sets what the proof costs. A delivery longer
/// than it cannot be proven, which is why it is not cut to today's event shape.
pub global SIGNED_MAX_LEN: u32 = 2048;

/// Bounds pinned to `pay/payoutAttestation.ts` and `pay/claim.ts`. Widening one moves every
/// commitment under it, on both sides of the seam.
pub global INTENT_ID_MAX_LEN: u32 = 64;
pub global ADDRESS_MAX_LEN: u32 = 66;
pub global INTENT_ID_FIELDS: u32 = (INTENT_ID_MAX_LEN + 30) / 31;
pub global ADDRESS_FIELDS: u32 = (ADDRESS_MAX_LEN + 30) / 31;

/// `0x` and 32 bytes of hex — the width `toFieldHex` writes, and the only reference shape accepted.
pub global REFERENCE_LEN: u32 = 66;

/// A destination amount as Bridge writes it: digits, one point, no sign. Twenty is seventeen
/// whole digits and two places, past any transfer the rails carry.
pub global AMOUNT_MAX_LEN: u32 = 20;
pub global CURRENCY_LEN: u32 = 3;

/// What the proof asserts about one signed payout instruction.
///
/// Flattened into the proof's public inputs in declaration order, so the on-chain verifier reads
/// them positionally: [bridge_key_hash, iban_hash, deposit_address_len, deposit_address[0..3],
/// deposit_address_hash, commitment, destination_minor, destination_currency]. It mirrors
/// `PayoutPublicInputs` in `invoice-scanner/src/pay/payoutAttestation.ts`, which is the same
/// statement written in TypeScript. New fields append, so an index a consumer already reads never
/// moves.
pub struct PayoutClaim {
    /// Which signing key the webhook verified under. The registry decides which keys ROLE_PAYOUT
    /// admits.
    pub bridge_key_hash: Field,
    /// Equal to the invoice proof's, which is what ties the two halves together. Determined by the
    /// signed reference, not chosen: a different one opens a different commitment.
    pub iban_hash: Field,
    /// The address itself, lowercased and packed, so a consumer recovers the bytes rather than
    /// needing a second channel to learn what the hash covers.
    pub deposit_address_len: Field,
    pub deposit_address: [Field; ADDRESS_FIELDS],
    /// The escrow pins its recipient to this.
    pub deposit_address_hash: Field,
    /// Recomputed here from the intent and the IBAN, then found in the bytes Bridge signed. The
    /// escrow has to recompute it too, against ITS OWN intent: a proof carrying someone else's
    /// intent is still a valid proof, and accepting one lets a single transfer stand in for two
    /// invoices to the same supplier.
    pub commitment: Field,
    /// What the payee receives, read from the `destination` object Bridge signed: minor units at
    /// two places, and the ISO-4217 code packed big-endian, both as the invoice leaves publish a
    /// figure. Under a fixed output this is the invoiced figure in the invoice's currency whatever
    /// funded it, and the escrow can hold it to the figure the leaves proved.
    pub destination_minor: Field,
    pub destination_currency: Field,
}

/// Prove that paying this address pays that bank account.
///
/// The escrow releases to an address, and nothing on chain knows that address is a payout
/// provider's deposit address for one particular account. Two signatures close it: the supplier's
/// domain DKIM-signed an invoice naming the IBAN, and Bridge signed a transfer carrying our own
/// binding of that IBAN to this intent. This proof is the second half. The escrow requires the
/// invoice proof's `iban_hash` to equal the one below, and pins its recipient to the address.
///
/// What it proves is the INSTRUCTION — a transfer exists, addressed to that account, and this is
/// the address that funds it. It does not prove settlement, because the euro leg happens in a
/// banking system with no witness on chain. The residual trust is Bridge honouring a statement it
/// signed, which is evidence rather than a log line.
///
/// The destination's amount and currency are read too, so what the payee receives is published
/// beside where it goes. One thing the service checks at delivery is deliberately not checked
/// here: the age of the signature, which protects the HTTP endpoint from replay and has nothing to
/// hold up once the commitment binds a single-use intent.
fn main(
    webhook: WebhookWitness,
    intent_id: BoundedVec<u8, INTENT_ID_MAX_LEN>,
    iban_hash: Field,
) -> pub PayoutClaim {
    attest(webhook, intent_id, iban_hash)
}

pub fn attest(
    webhook: WebhookWitness,
    intent_id: BoundedVec<u8, INTENT_ID_MAX_LEN>,
    iban_hash: Field,
) -> PayoutClaim {
    let event = verify_webhook(webhook);

    let reference_key = "\"client_reference_id\":".as_bytes();
    let address_key = "\"to_address\":".as_bytes();
    let destination_key = "\"destination\":".as_bytes();
    let (references, reference_at) = count_token(event, reference_key);
    assert(references == 1, "the signed event must carry exactly one client_reference_id");
    let (addresses, address_at) = count_token(event, address_key);
    assert(addresses == 1, "the signed event must name exactly one deposit address");
    let (destinations, destination_at) = count_token(event, destination_key);
    assert(destinations == 1, "the signed event must carry exactly one destination");

    let reference: BoundedVec<u8, REFERENCE_LEN> =
        string_value(event, reference_at + reference_key.len());
    let commitment = payout_commitment(intent_id, iban_hash);
    assert(
        field_from_hex(reference) == commitment,
        "the signed reference does not bind this invoice to this account",
    );

    let address: BoundedVec<u8, ADDRESS_MAX_LEN> =
        lowercased(string_value(event, address_at + address_key.len()));
    let packed = pack_address(address);

    // The payee's side is an object of its own, and `"amount":` and `"currency":` both occur at
    // the top of the event as well, so the read is scoped to the object rather than to the body.
    let destination = flat_object(event, destination_at + destination_key.len());

    let amount_key = "\"amount\":".as_bytes();
    let (has_amount, amount_at) = member(destination, amount_key);
    assert(has_amount, "the destination names no amount");
    let currency_key = "\"currency\":".as_bytes();
    let (has_currency, currency_at) = member(destination, currency_key);
    assert(has_currency, "the destination names no currency");

    let amount: BoundedVec<u8, AMOUNT_MAX_LEN> = string_value(event, amount_at + amount_key.len());
    let currency: BoundedVec<u8, CURRENCY_LEN> =
        string_value(event, currency_at + currency_key.len());

    PayoutClaim {
        bridge_key_hash: event.key_hash,
        iban_hash,
        deposit_address_len: address.len() as Field,
        deposit_address: packed,
        deposit_address_hash: deposit_address_hash(address.len() as Field, packed),
        commitment,
        destination_minor: minor_units(amount),
        destination_currency: currency_code(currency),
    }
}

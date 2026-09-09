//! Proving that paying address `0xa` pays IBAN `X`, when the payout rail is DUE.
//!
//! DUE signs each webhook with Ed25519 over the raw body - no timestamp, no prefix, just the JSON -
//! and the body of a `transfer.status_changed` event is the whole transfer object. That object
//! carries the IBAN literally, at `data.destination.details.IBAN`, and the per-transfer funding
//! address at `data.transferInstructions.details.address`. Both halves of the statement are inside
//! the bytes the signature covers, so this circuit reads them out rather than planting a reference
//! first, which is what the Bridge circuit next door has to do because Bridge signs only an opaque
//! `external_account_id` where the account should be.
//!
//! `packages/backend/invoice-scanner/src/pay/dueAttestation.ts` runs this same constraint set in
//! TypeScript, and `test/vectors` is what fails when the two sides disagree.
//!
//! ## Reading a field without a JSON parser
//!
//! A key is found by scanning the signed bytes for it and requiring **exactly one** occurrence in
//! the whole body. Uniqueness is the soundness argument: with two `"IBAN":"` keys the prover would
//! pick the friendlier one, so a second occurrence is a refusal rather than a choice. Each key
//! carries its own opening quote, so `"bankAddress":"` is not a match for `"address":"`, and every
//! byte of a value must be ASCII alphanumeric, so a `\"` escape cannot move the closing quote - a
//! backslash is not in the charset.
//!
//! `"amount"` and `"id"` occur more than once in a DUE event, so neither the amount nor the
//! transfer id can be read this way. They are not proven here; the service checks them.
//!
//! ## What this does not prove
//!
//! That DUE then does what it signed. The euro leg has no witness on chain, so the residual trust
//! is DUE honouring its own signed statement. The recourse is that the statement is signed.
//!
//! The escrow pins its recipient to the exposed address and nullifies `deposit_address_hash`, which
//! is what stops one funding address settling two invoices. DUE issues the address per transfer, so
//! spending the address is spending the transfer.

use bignum::bignum::BigNum;
use ed25519::{compress, ed25519_verify};
use edwards_bignum::ScalarField;
use edwards_bignum::ed25519::Ed25519;
use poseidon::poseidon2::Poseidon2;

/// The longest webhook body this proves over. A real DUE transfer event minifies to ~900 bytes.
pub global BODY_MAX_LEN: u32 = 1024;

/// Bounds shared with the service. Widening one changes the verifying key.
pub global IBAN_MAX_LEN: u32 = 34;
pub global ADDRESS_MAX_LEN: u32 = 66;

global BYTES_PER_FIELD: u32 = 31;
global IBAN_FIELDS: u32 = 2;
global ADDRESS_FIELDS: u32 = 3;
global KEY_FIELDS: u32 = 2;
global PUBLIC_KEY_BYTES: u32 = 32;

/// ASCII tags packed little-endian, matching `domainSeparator` in the service's `fields.ts`.
global SEP_IBAN: Field = 0x6e6162692f706965;
global SEP_ADDRESS: Field = 0x7469736f7065642f706965;
global SEP_KEY: Field = 0x79656b2f6575642f706965;

global QUOTE: u8 = 0x22;

/// `"IBAN":"`, opening quote included so the key cannot match the tail of a longer name.
global IBAN_KEY: [u8; 8] = [0x22, 0x49, 0x42, 0x41, 0x4e, 0x22, 0x3a, 0x22];
/// `"address":"`, which for the same reason does not match inside `"bankAddress":"`.
global ADDRESS_KEY: [u8; 11] = [0x22, 0x61, 0x64, 0x64, 0x72, 0x65, 0x73, 0x73, 0x22, 0x3a, 0x22];

/// `0x`, the prefix an EVM funding address must carry once lowercased.
global ZERO: u8 = 0x30;
global LOWER_X: u8 = 0x78;

/// The escrow reads these positionally, so the order is as load-bearing as the values.
pub struct PayoutPublicInputs {
    /// Names the signing key by the 32 bytes it verifies with. A rotated key is a new admission.
    pub due_key_hash: Field,
    /// Equal to the invoice proof's, which is what ties the two halves together.
    pub iban_hash: Field,
    pub address_length: Field,
    pub address: [Field; ADDRESS_FIELDS],
    /// The escrow pins its recipient to the address above and nullifies this.
    pub deposit_address_hash: Field,
}

fn main(
    body: BoundedVec<u8, BODY_MAX_LEN>,
    pubkey_x: [u128; 3],
    pubkey_y: [u128; 3],
    sig_point_x: [u128; 3],
    sig_point_y: [u128; 3],
    sig_scalar: Field,
) -> pub PayoutPublicInputs {
    let pubkey = Ed25519 { x: BigNum::from_limbs(pubkey_x), y: BigNum::from_limbs(pubkey_y) };
    let sig_point =
        Ed25519 { x: BigNum::from_limbs(sig_point_x), y: BigNum::from_limbs(sig_point_y) };

    assert(
        ed25519_verify(pubkey, ScalarField::<64>::from(sig_scalar), sig_point, body),
        "webhook signature did not verify",
    );

    let (iban, iban_len) = sole_value::<8, IBAN_MAX_LEN>(body, IBAN_KEY);
    let iban_fields: [Field; IBAN_FIELDS] = pack_le(iban);

    let (raw_address, address_len) = sole_value::<11, ADDRESS_MAX_LEN>(body, ADDRESS_KEY);
    let mut address_bytes = raw_address;
    for i in 0..ADDRESS_MAX_LEN {
        address_bytes[i] = to_lower(raw_address[i]);
    }
    assert(
        (address_bytes[0] == ZERO) & (address_bytes[1] == LOWER_X),
        "funding address is not 0x-prefixed",
    );
    let address_fields: [Field; ADDRESS_FIELDS] = pack_le(address_bytes);

    PayoutPublicInputs {
        due_key_hash: hash_key(pubkey),
        iban_hash: Poseidon2::hash(
            [SEP_IBAN, iban_len as Field, iban_fields[0], iban_fields[1]],
            2 + IBAN_FIELDS,
        ),
        address_length: address_len as Field,
        address: address_fields,
        deposit_address_hash: Poseidon2::hash(
            [
                SEP_ADDRESS,
                address_len as Field,
                address_fields[0],
                address_fields[1],
                address_fields[2],
            ],
            2 + ADDRESS_FIELDS,
        ),
    }
}

/// The key is named by its own compressed bytes, so the registry admits a key rather than a PEM.
fn hash_key(pubkey: Ed25519) -> Field {
    let bytes: [u8; PUBLIC_KEY_BYTES] = compress(pubkey);
    let fields: [Field; KEY_FIELDS] = pack_le(bytes);
    Poseidon2::hash([SEP_KEY, fields[0], fields[1]], 1 + KEY_FIELDS)
}

/// Where `key` occurs, when it occurs exactly once. Two occurrences would let the prover choose.
fn sole_offset<let K: u32>(body: BoundedVec<u8, BODY_MAX_LEN>, key: [u8; K]) -> u32 {
    let len = body.len();
    let mut count = 0;
    let mut at = 0;

    for i in 0..BODY_MAX_LEN {
        // A match cannot start where the key would run past the end of the body.
        let fits = i + K <= len;
        let mut matched = fits;
        for j in 0..K {
            let byte = body.get_unchecked(if fits { i + j } else { 0 });
            matched = matched & (byte == key[j]);
        }
        if matched {
            if count == 0 {
                at = i;
            }
            count += 1;
        }
    }

    assert(count == 1, "key does not occur exactly once in the signed body");
    at
}

/// The bytes between `key` and the next quote, and how many there are.
///
/// Every byte is ASCII alphanumeric. That is what makes the closing quote the real end of the
/// value: a backslash cannot appear, so no escape can carry a quote into the middle of one.
fn sole_value<let K: u32, let MAX: u32>(
    body: BoundedVec<u8, BODY_MAX_LEN>,
    key: [u8; K],
) -> ([u8; MAX], u32) {
    let at = sole_offset(body, key) + K;
    let len = body.len();

    let mut bytes: [u8; MAX] = [0; MAX];
    let mut count = 0;
    let mut ended = false;

    for j in 0..MAX {
        let index = at + j;
        let inside = index < len;
        let byte = body.get_unchecked(if inside { index } else { 0 });
        let stop = !inside | (byte == QUOTE);
        assert(ended | stop | is_alnum(byte), "value has a byte outside the charset");
        if !ended & !stop {
            bytes[j] = byte;
            count += 1;
        }
        ended = ended | stop;
    }

    // The byte just past the value is the closing quote. Checking it here rather than trusting
    // `ended` is what catches a value that filled the bound without terminating.
    let end = at + count;
    assert(end < len, "value runs past the end of the body");
    assert(body.get_unchecked(end) == QUOTE, "value is not terminated within its bound");
    assert(count != 0, "value is empty");

    (bytes, count)
}

/// Little-endian, `BYTES_PER_FIELD` to a field, zero-padded to a fixed count. The count is fixed by
/// the bound and not by the value, because a circuit's array width is a constant.
fn pack_le<let MAX: u32, let FIELDS: u32>(bytes: [u8; MAX]) -> [Field; FIELDS] {
    let mut fields: [Field; FIELDS] = [0; FIELDS];
    for f in 0..FIELDS {
        let mut acc: Field = 0;
        let mut offset: Field = 1;
        for j in 0..BYTES_PER_FIELD {
            let index = f * BYTES_PER_FIELD + j;
            if index < MAX {
                acc += (bytes[index] as Field) * offset;
            }
            offset *= 256;
        }
        fields[f] = acc;
    }
    fields
}

fn is_alnum(byte: u8) -> bool {
    ((byte >= 0x30) & (byte <= 0x39))
        | ((byte >= 0x41) & (byte <= 0x5a))
        | ((byte >= 0x61) & (byte <= 0x7a))
}

fn to_lower(byte: u8) -> u8 {
    if (byte >= 0x41) & (byte <= 0x5a) {
        byte + 32
    } else {
        byte
    }
}

mod test;

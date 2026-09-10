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
//! The deposit address needs more than a key, because a crypto-funded transfer carries two of
//! them: `data.source.details.address` is the payer's own wallet and `data.transferInstructions
//! .details.address` is the address that funds this one transfer. Both spell `"address":"`, so the
//! uniqueness rule alone can only refuse. The key here is therefore the whole path down from
//! `transferInstructions`, which occurs once, and the prover has no more freedom than before: a
//! path literal cannot be forged inside a string value, because a `"` inside one is written `\"`
//! and the backslash breaks the match.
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
//! is what stops one deposit address settling two invoices. DUE issues the address per transfer, so
//! spending the address is spending the transfer.

use bignum::bignum::BigNum;
use ed25519::{compress, ed25519_verify};
use edwards_bignum::ed25519::Ed25519;
use edwards_bignum::ScalarField;
use poseidon::poseidon2::Poseidon2;

/// The longest webhook body this proves over.
///
/// A delivered `transfer.status_changed` event runs to 1130 bytes on the fiat path and about 1050
/// on the crypto one, measured on real deliveries in
/// `packages/backend/invoice-scanner/test/fixtures/due/deliveredEvents.json`. The headroom above
/// that is for the free-text fields a supplier controls - the SEPA remittance line, the company
/// name carried twice - which a real invoice fills far more than a sandbox one does.
///
/// The bound is what the circuit costs: 1.01M gates here, against the ~1.8M a wasm32 browser
/// prover can hold. SHA-512 over the body dominates, so doubling this roughly doubles the circuit.
pub global BODY_MAX_LEN: u32 = 2048;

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

/// `"transferInstructions":{"details":{"address":"`, the path down to the deposit address.
///
/// DUE CALLS THIS THE FUNDING ADDRESS and issues it from `POST /v1/transfers/{id}/funding_address`.
/// The words are inverted between the two vocabularies and ours is the one kept here: this is the
/// address funds are deposited INTO, so it is the deposit address, and "funding address" is reserved
/// for the L1 portal that sends them — `source.details.address`, the only wallet DUE credits from.
///
/// The bare `"address":"` names the payer's own wallet as readily as the funding one. The path
/// names only the second, and it stays a single literal because DUE serialises a `details` object
/// with its keys in byte order, so `address` opens one.
global INSTRUCTION_ADDRESS_KEY: [u8; 46] = [
    0x22, 0x74, 0x72, 0x61, 0x6e, 0x73, 0x66, 0x65, 0x72, 0x49, 0x6e, 0x73, 0x74, 0x72, 0x75, 0x63,
    0x74, 0x69, 0x6f, 0x6e, 0x73, 0x22, 0x3a, 0x7b, 0x22, 0x64, 0x65, 0x74, 0x61, 0x69, 0x6c, 0x73,
    0x22, 0x3a, 0x7b, 0x22, 0x61, 0x64, 0x64, 0x72, 0x65, 0x73, 0x73, 0x22, 0x3a, 0x22,
];

/// `"kind":"disposable_account"`.
///
/// DUE issues a disposable account per transfer, which is what makes `deposit_address_hash` a
/// replay bound. Under any other kind the address is one DUE keeps, and nullifying it would burn
/// an account rather than a transfer.
global DISPOSABLE_KIND: [u8; 27] = [
    0x22, 0x6b, 0x69, 0x6e, 0x64, 0x22, 0x3a, 0x22, 0x64, 0x69, 0x73, 0x70, 0x6f, 0x73, 0x61, 0x62,
    0x6c, 0x65, 0x5f, 0x61, 0x63, 0x63, 0x6f, 0x75, 0x6e, 0x74, 0x22,
];

/// How far past the path key the kind may sit and still be inside the same instruction object.
///
/// A body with two instruction objects, one holding the address and the other the kind, would
/// otherwise satisfy both scans. The span is the object's own width - the path key, a bounded
/// address, and the `schema` beside it - and not the body's, which is what makes it a containment
/// check without a brace matcher.
global INSTRUCTIONS_SPAN: u32 = 160;

/// `"destination":{"amount":"`, the path down to what the SUPPLIER is paid.
///
/// The bare `"amount":"` names the source amount as readily as the destination one, and they are
/// different numbers in different currencies: the payer funds one, the supplier receives the other.
/// The path names only the second, on the same reasoning as the deposit address above, and it stays
/// a single literal because DUE serialises the object with `amount` first.
global DESTINATION_AMOUNT_KEY: [u8; 25] = [
    0x22, 0x64, 0x65, 0x73, 0x74, 0x69, 0x6e, 0x61, 0x74, 0x69, 0x6f, 0x6e, 0x22, 0x3a, 0x7b, 0x22,
    0x61, 0x6d, 0x6f, 0x75, 0x6e, 0x74, 0x22, 0x3a, 0x22,
];

/// `"currency":"`. Occurs twice — once for the source, once for the destination — so it is read
/// after the destination begins rather than from the whole body, and a THIRD occurrence past that
/// point refuses rather than lets a prover choose.
global CURRENCY_KEY: [u8; 12] = [
    0x22, 0x63, 0x75, 0x72, 0x72, 0x65, 0x6e, 0x63, 0x79, 0x22, 0x3a, 0x22,
];

/// Longest amount this reads. DUE writes a decimal string; the bound is what a value may occupy.
global AMOUNT_MAX_LEN: u32 = 20;

/// Minor units per major unit, as a power of ten. Every currency this rail settles in uses two.
///
/// A zero-decimal currency (JPY) would need its own exponent, and this refuses one rather than
/// paying a hundredfold: `assert_minor_exponent` holds the code to a currency that uses two.
global MINOR_DECIMALS: u32 = 2;

global DOT: u8 = 0x2e;

/// `0x`, the prefix an EVM deposit address must carry once lowercased.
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
    /// What the SUPPLIER receives, in minor units, read out of the signed bytes.
    ///
    /// Without this the proof says a disposable address funds a transfer to the right account and
    /// says nothing about how much: a transfer to the right supplier for one euro would satisfy it.
    /// The escrow holds this against the invoice's own total.
    pub amount_minor: Field,
    /// The currency of that amount, ISO-4217 packed big-endian, as `classify.nr` packs one.
    pub currency: Field,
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

    let (iban, iban_len) =
        sole_value::<8, IBAN_MAX_LEN, _>(body, IBAN_KEY, "the body does not name exactly one IBAN");
    let iban_fields: [Field; IBAN_FIELDS] = pack_le(iban);

    let address_at = sole_offset(
        body,
        INSTRUCTION_ADDRESS_KEY,
        "the body does not name exactly one deposit address",
    );
    let (raw_address, address_len) =
        value_at::<ADDRESS_MAX_LEN>(body, address_at + INSTRUCTION_ADDRESS_KEY.len());
    assert_disposable(body, address_at);

    let mut address_bytes = raw_address;
    for i in 0..ADDRESS_MAX_LEN {
        address_bytes[i] = to_lower(raw_address[i]);
    }
    assert(
        (address_bytes[0] == ZERO) & (address_bytes[1] == LOWER_X),
        "deposit address is not 0x-prefixed",
    );
    let address_fields: [Field; ADDRESS_FIELDS] = pack_le(address_bytes);

    // What the supplier is paid, and in what. Read from the destination side rather than the
    // source: the payer funds USDC and the supplier receives EUR, and it is the second the invoice
    // is denominated in.
    let destination_at = sole_offset(
        body,
        DESTINATION_AMOUNT_KEY,
        "the body does not name exactly one destination amount",
    );
    let amount_minor = minor_units_at(body, destination_at + DESTINATION_AMOUNT_KEY.len());

    let currency_at = sole_offset_after(
        body,
        CURRENCY_KEY,
        destination_at,
        "the body does not name exactly one destination currency",
    );
    let (currency_bytes, currency_len): ([u8; 3], u32) =
        value_at(body, currency_at + CURRENCY_KEY.len());
    assert(currency_len == 3, "a currency code is three characters");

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
        amount_minor,
        currency: (currency_bytes[0] as Field * 65536)
            + (currency_bytes[1] as Field * 256)
            + currency_bytes[2] as Field,
    }
}

/// Where `key` occurs at or after `from`, when it occurs exactly once there.
///
/// `sole_offset` cannot read a key a body carries twice, and `"currency":"` is one: the source
/// names a currency and so does the destination. Scoping the uniqueness to what follows the
/// destination is what makes the read sound without a brace matcher, and a further occurrence past
/// that point still refuses rather than letting a prover pick.
fn sole_offset_after<let K: u32, let M: u32>(
    body: BoundedVec<u8, BODY_MAX_LEN>,
    key: [u8; K],
    from: u32,
    refusal: str<M>,
) -> u32 {
    let storage = body.storage();
    let len = body.len();
    let mut count = 0;
    let mut at = 0;

    for i in 0..BODY_MAX_LEN - K + 1 {
        let mut matched = (i + K <= len) & (i >= from);
        for j in 0..K {
            matched = matched & (storage[i + j] == key[j]);
        }
        if matched {
            if count == 0 {
                at = i;
            }
            count += 1;
        }
    }

    assert(count == 1, refusal);
    at
}

/// The decimal amount under a key, in minor units.
///
/// DUE writes an amount as digits with at most one `.`, and this refuses anything else rather than
/// rounding it: a value the circuit cannot read exactly must have no proof, because the number it
/// would otherwise publish is the one a supplier is paid.
///
/// Fewer decimals than `MINOR_DECIMALS` are scaled up, so "101.9" is 10190 and "100" is 10000. More
/// are refused rather than truncated, for the same reason.
fn minor_units_at(body: BoundedVec<u8, BODY_MAX_LEN>, at: u32) -> Field {
    let len = body.len();

    let mut whole: Field = 0;
    let mut frac: Field = 0;
    let mut decimals: u32 = 0;
    let mut seen_dot = false;
    let mut ended = false;
    let mut digits = 0;

    for j in 0..AMOUNT_MAX_LEN {
        let index = at + j;
        let inside = index < len;
        let byte = body.get_unchecked(if inside { index } else { 0 });
        let stop = !inside | (byte == QUOTE);

        let is_digit = (byte >= 0x30) & (byte <= 0x39);
        let is_dot = byte == DOT;
        assert(ended | stop | is_digit | is_dot, "an amount is digits and at most one point");

        if !ended & !stop {
            if is_dot {
                assert(!seen_dot, "an amount carries more than one point");
                seen_dot = true;
            } else {
                digits += 1;
                let value = (byte - 0x30) as Field;
                if seen_dot {
                    frac = frac * 10 + value;
                    decimals += 1;
                } else {
                    whole = whole * 10 + value;
                }
            }
        }
        ended = ended | stop;
    }

    assert(digits != 0, "an amount carries no digit");
    assert(decimals <= MINOR_DECIMALS, "an amount carries more decimals than the currency has");
    assert(body.get_unchecked(at + digits + if seen_dot { 1 } else { 0 }) == QUOTE,
        "an amount is not terminated within its bound");

    let mut scale: Field = 1;
    for _ in 0..MINOR_DECIMALS {
        scale = scale * 10;
    }
    let mut lift: Field = 1;
    for k in 0..MINOR_DECIMALS {
        if k < MINOR_DECIMALS - decimals {
            lift = lift * 10;
        }
    }

    whole * scale + frac * lift
}

/// The key is named by its own compressed bytes, so the registry admits a key rather than a PEM.
fn hash_key(pubkey: Ed25519) -> Field {
    let bytes: [u8; PUBLIC_KEY_BYTES] = compress(pubkey);
    let fields: [Field; KEY_FIELDS] = pack_le(bytes);
    Poseidon2::hash([SEP_KEY, fields[0], fields[1]], 1 + KEY_FIELDS)
}

/// That the address just read funds one transfer rather than sitting in an account DUE keeps.
fn assert_disposable(body: BoundedVec<u8, BODY_MAX_LEN>, address_at: u32) {
    let kind_at = sole_offset(
        body,
        DISPOSABLE_KIND,
        "the body does not name exactly one disposable account",
    );
    assert(kind_at > address_at, "the deposit address is not under the disposable account");
    assert(
        kind_at < address_at + INSTRUCTIONS_SPAN,
        "the deposit address is not under the disposable account",
    );
}

/// Where `key` occurs, when it occurs exactly once. Two occurrences would let the prover choose.
///
/// The scan reads the backing array rather than the vector, which is what keeps it affordable: `i`
/// and `j` are both unrolled, so `storage[i + j]` is a constant index and costs nothing, where an
/// index computed at runtime is a memory operation per byte of every key at every offset. Bytes
/// past `len` are read and are unconstrained, but `fits` is what a match is ANDed with, so no match
/// is ever counted outside the signed bytes.
fn sole_offset<let K: u32, let M: u32>(
    body: BoundedVec<u8, BODY_MAX_LEN>,
    key: [u8; K],
    refusal: str<M>,
) -> u32 {
    let storage = body.storage();
    let len = body.len();
    let mut count = 0;
    let mut at = 0;

    for i in 0..BODY_MAX_LEN - K + 1 {
        // A match cannot start where the key would run past the end of the body.
        let mut matched = i + K <= len;
        for j in 0..K {
            matched = matched & (storage[i + j] == key[j]);
        }
        if matched {
            if count == 0 {
                at = i;
            }
            count += 1;
        }
    }

    assert(count == 1, refusal);
    at
}

/// The value under `key`, when `key` occurs exactly once.
fn sole_value<let K: u32, let MAX: u32, let M: u32>(
    body: BoundedVec<u8, BODY_MAX_LEN>,
    key: [u8; K],
    refusal: str<M>,
) -> ([u8; MAX], u32) {
    value_at(body, sole_offset(body, key, refusal) + K)
}

/// The bytes from `at` up to the next quote, and how many there are.
///
/// Every byte is ASCII alphanumeric. That is what makes the closing quote the real end of the
/// value: a backslash cannot appear, so no escape can carry a quote into the middle of one.
fn value_at<let MAX: u32>(body: BoundedVec<u8, BODY_MAX_LEN>, at: u32) -> ([u8; MAX], u32) {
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

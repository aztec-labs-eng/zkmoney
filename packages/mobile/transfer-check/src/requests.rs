//! Payment requests that a contact posted to the account on the Noticeboard, and a payer's reports
//! that they paid one of the account's another way.
//!
//! Reads what sdk `AccountMessages` seals and front-core `requestMessages` encodes. A contact with
//! history writes under tags of the pair's shared secret, and any other under a tag of the
//! recipient's address. `requests.fixture.json` holds posts the sdk sealed, which both sides open.

use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit};
use ark_ec::CurveGroup;
use ark_ff::PrimeField;
use ciborium::Value as Cbor;
use ctr::cipher::{KeyIvInit, StreamCipher};
use ed25519_dalek::{Signature, SigningKey, VerifyingKey};
use hkdf::Hkdf;
use sha2::{Digest, Sha256};

use crate::field::{fr_be, fr_hex, point_from_x_positive, xy, Fr, GScalar};
use crate::poseidon2::hash_with_sep;

type Aes256Ctr = ctr::Ctr128BE<aes::Aes256>;

/// Indexes of a contact's sequence read at a time, as sdk `SEQUENCE_WINDOW`.
pub const WINDOW: u64 = 4;

/// sdk linkLocator.ts "LKSE" and "LKTG", and `LinkKind.Request`.
const SECRET_SEPARATOR: u64 = 0x4c4b5345;
const TAG_SEPARATOR: u64 = 0x4c4b5447;
const KIND: u8 = 2;
const ENVELOPE_VERSION: u8 = 1;

const LOG_FIELDS: usize = 15;
const CHUNK_BYTES: usize = 31;
const NONCE_BYTES: usize = 12;
/// length (2) ‖ public key (32) ‖ signature (64).
const DATA_OFFSET: usize = 98;
/// The sender's address and its MAC, which open a first message.
const SENDER_BYTES: usize = 48;

/// front-core `requestMessages`: the format, and the types of a request and a payer's report.
const MESSAGE_FORMAT: u64 = 1;
const REQUEST: u64 = 1;
const PAID_ANOTHER_WAY: u64 = 5;
/// front-core `requestInlineCodec`, format 3.
const PACKET_FORMAT: u64 = 3;

#[derive(Debug, PartialEq)]
pub struct Request {
    pub id: String,
    pub requester_tag: String,
    pub amount: u128,
    pub network_id: String,
    pub token: Fr,
    pub note: Option<String>,
}

fn hash(label: &str, parts: &[&[u8]]) -> [u8; 32] {
    let mut sha = Sha256::new();
    sha.update(b"zk.money message:");
    sha.update(label);
    for part in parts {
        sha.update(part);
    }
    sha.finalize().into()
}

/// The x both sides get, each from its own key and the other's point.
fn agree(address_secret: GScalar, their_x: Fr) -> Option<[u8; 32]> {
    let point = point_from_x_positive(their_x)?;
    Some(fr_be(&xy(&(point * address_secret).into_affine())?.0))
}

/// The tag of a first message to `recipient`.
pub fn first_tag(recipient: Fr) -> Fr {
    Fr::from_be_bytes_mod_order(&hash("first", &[&fr_be(&recipient)]))
}

/// One post under a secret both sides hold: the tag it goes under, and the seed that opens it.
pub struct Slot {
    pub tag: Fr,
    seed: [u8; 16],
}

/// The posts `from` sends the account at `indexes`, in order. None when `from` is no account.
pub fn pair_slots(
    address_secret: GScalar,
    recipient: Fr,
    from: Fr,
    indexes: std::ops::Range<u64>,
) -> Option<Vec<Slot>> {
    let shared = agree(address_secret, from)?;
    let slot = |index: u64| {
        let parts: [&[u8]; 4] = [
            &shared,
            &fr_be(&from),
            &fr_be(&recipient),
            &fr_be(&Fr::from(index)),
        ];
        slot_of(&hash("pair", &parts))
    };
    Some(indexes.map(slot).collect())
}

/// Where a payer with no account answers request `id`. Anyone who holds the id can.
pub fn answer_slot(id: Fr) -> Slot {
    slot_of(&hash("answer", &[&fr_be(&id)]))
}

fn slot_of(secret: &[u8; 32]) -> Slot {
    let seed = seed_of(SigningKey::from_bytes(secret).verifying_key().as_bytes());
    let value = Fr::from(u128::from_be_bytes(seed));
    let secret = hash_with_sep(&[Fr::from(KIND), value], SECRET_SEPARATOR);
    Slot {
        tag: hash_with_sep(&[secret], TAG_SEPARATOR),
        seed,
    }
}

fn seed_of(public_key: &[u8]) -> [u8; 16] {
    let digest: [u8; 32] = Sha256::digest(public_key).into();
    std::array::from_fn(|i| digest[i])
}

/// The low 31 bytes of each field, or None when one holds more.
fn bytes_of(fields: &[Fr]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(fields.len() * CHUNK_BYTES);
    for field in fields {
        let be = fr_be(field);
        if be[0] != 0 {
            return None;
        }
        out.extend_from_slice(&be[1..]);
    }
    Some(out)
}

/// sdk `openLinkPayload`. A tag is public once used, so the signature is what proves the post came
/// from someone who holds the slot's secret.
pub fn open_slot(slot: &Slot, payload: &[Fr]) -> Option<Vec<u8>> {
    let mut envelope = bytes_of(payload.get(..LOG_FIELDS)?)?;
    let (nonce, plain) = envelope.split_at_mut(NONCE_BYTES);
    let mut info = b"zk.money link cipher".to_vec();
    info.extend([ENVELOPE_VERSION, KIND]);
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(None, &slot.seed)
        .expand(&info, &mut key)
        .ok()?;
    let mut counter = [0u8; 16];
    counter[..NONCE_BYTES].copy_from_slice(nonce);
    Aes256Ctr::new(&key.into(), &counter.into()).apply_keystream(plain);

    let end = DATA_OFFSET + u16::from_be_bytes([plain[0], plain[1]]) as usize;
    let data = plain.get(DATA_OFFSET..end)?;
    let public_key: [u8; 32] = plain[2..34].try_into().ok()?;
    if seed_of(&public_key) != slot.seed {
        return None;
    }
    let mut signed = b"zk.money link".to_vec();
    signed.extend([ENVELOPE_VERSION, KIND]);
    signed.extend_from_slice(data);
    let signature = Signature::from_slice(&plain[34..DATA_OFFSET]).ok()?;
    VerifyingKey::from_bytes(&public_key)
        .ok()?
        .verify_strict(&signed, &signature)
        .ok()?;
    Some(data.to_vec())
}

/// The sender and bytes of a first message to the account. Only the two accounts can compute the
/// body's key, so a body that opens proves who sent it.
pub fn open_first(address_secret: GScalar, payload: &[Fr]) -> Option<(Fr, Vec<u8>)> {
    let sealed = bytes_of(payload.get(1..LOG_FIELDS)?)?;
    let one_time = agree(address_secret, payload[0])?;
    let sender = open(&hash("first sender", &[&one_time]), &sealed[..SENDER_BYTES])?;
    let from = Fr::from_be_bytes_mod_order(&sender);
    if fr_be(&from)[..] != sender[..] {
        return None;
    }
    let pair = agree(address_secret, from)?;
    let body = open(
        &hash("first body", &[&one_time, &pair]),
        &sealed[SENDER_BYTES..],
    )?;
    let length = u16::from_be_bytes([body[0], body[1]]) as usize;
    Some((from, body.get(2..2 + length)?.to_vec()))
}

/// The nonce is constant because every key encrypts one message.
fn open(key: &[u8; 32], sealed: &[u8]) -> Option<Vec<u8>> {
    Aes256Gcm::new(key.into())
        .decrypt(&[0u8; 12].into(), sealed)
        .ok()
}

/// The one field of a message of type `kind`, or None for any other message.
fn field_of(bytes: &[u8], kind: u64) -> Option<Cbor> {
    let message: Cbor = ciborium::from_reader(bytes).ok()?;
    let [format, found, field] = message.as_array()?.as_slice() else {
        return None;
    };
    (uint(format)? == MESSAGE_FORMAT && uint(found)? == kind).then(|| field.clone())
}

/// The requester's pay method that a payer says they paid with.
pub fn decode_report(bytes: &[u8]) -> Option<u64> {
    uint(&field_of(bytes, PAID_ANOTHER_WAY)?).filter(|method| (1..=255).contains(method))
}

/// The request `bytes` holds, or None for a split share, a decline or anything else.
pub fn decode(bytes: &[u8]) -> Option<Request> {
    let packet = field_of(bytes, REQUEST)?;
    let packet: Cbor = ciborium::from_reader(untagged(&packet).as_bytes()?.as_slice()).ok()?;
    let map = untagged(&packet).as_map()?;
    let get = |key: u64| {
        map.iter()
            .find(|(k, _)| uint(k) == Some(key))
            .map(|(_, v)| untagged(v))
    };
    if uint(get(1)?)? != PACKET_FORMAT {
        return None;
    }
    let field = |key: u64| <[u8; 32]>::try_from(get(key)?.as_bytes()?.as_slice()).ok();
    let amount = u128::from_be_bytes(get(4)?.as_bytes()?.as_slice().try_into().ok()?);
    // Zero asks for any amount, which only a link does.
    if amount == 0 {
        return None;
    }
    Some(Request {
        id: format!("0x{}", hex::encode(field(2)?)),
        requester_tag: get(3)?.as_text()?.to_string(),
        amount,
        note: get(6).and_then(Cbor::as_text).map(str::to_string),
        network_id: get(8)?.as_text()?.to_string(),
        token: fr_hex(&hex::encode(field(10)?)),
    })
}

/// cbor-x writes bytes and maps under a tag that names their JavaScript type.
fn untagged(value: &Cbor) -> &Cbor {
    match value {
        Cbor::Tag(_, inner) => inner,
        _ => value,
    }
}

fn uint(value: &Cbor) -> Option<u64> {
    value.as_integer()?.try_into().ok()
}

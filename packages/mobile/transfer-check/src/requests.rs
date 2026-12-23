//! Payment requests and split shares that a contact posted to the account on the Noticeboard, and
//! what the payers of the account's own requests answer: a decline, or that they paid another way.
//!
//! Reads what sdk `AccountMessages` seals and front-core `requestMessages` encodes. A contact with
//! history writes under tags of the pair's shared secret, and any other under a tag of the
//! recipient's address. `requests.fixture.json` holds posts the sdk sealed, which both sides open.

use std::collections::BTreeMap;

use acvm_blackbox_solver::keccakf1600;
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit};
use ark_ec::CurveGroup;
use ark_ff::PrimeField;
use ciborium::Value as Cbor;
use ctr::cipher::{KeyIvInit, StreamCipher};
use ed25519_dalek::{Signature, SigningKey, VerifyingKey};
use hkdf::Hkdf;
use sha2::{Digest, Sha256};

use crate::field::{fr_be, fr_hex, fr_to_hex, point_from_x_positive, xy, Fr, GScalar};
use crate::poseidon2::hash_with_sep;

type Aes256Ctr = ctr::Ctr128BE<aes::Aes256>;

/// Indexes of a contact's sequence read at a time, as sdk `SEQUENCE_WINDOW`.
pub const WINDOW: u64 = 4;

/// sdk linkLocator.ts "LKSE" and "LKTG", and `LinkKind`'s `Request` and `Split`.
const SECRET_SEPARATOR: u64 = 0x4c4b5345;
const TAG_SEPARATOR: u64 = 0x4c4b5447;
const REQUEST_LINK: u8 = 2;
const SPLIT_LINK: u8 = 4;
const ENVELOPE_VERSION: u8 = 1;

const LOG_FIELDS: usize = 15;
const CHUNK_BYTES: usize = 31;
const NONCE_BYTES: usize = 12;
/// length (2) ‖ public key (32) ‖ signature (64).
const DATA_OFFSET: usize = 98;
/// The sender's address and its MAC, which open a first message.
const SENDER_BYTES: usize = 48;

/// sdk linkRecord.ts: version (4) ‖ publish id (4) ‖ index ‖ count open each part of a record.
const PART_HEADER_BYTES: usize = 10;
const MAX_PARTS: u8 = 4;

/// front-core `requestMessages`: the format and the types.
const MESSAGE_FORMAT: u64 = 1;
const REQUEST: u64 = 1;
const SPLIT_SHARE: u64 = 3;
const DECLINED: u64 = 4;
const PAID_ANOTHER_WAY: u64 = 5;
/// front-core `splitCodec`: the format, a payer who is a tag, and a share still owed.
const SPLIT_FORMAT: u64 = 1;
const TAG_PAYER: u64 = 1;
const OWED: u64 = 0;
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

/// A share of the split under `seed`, by its place in the split's list.
#[derive(Debug, PartialEq)]
pub struct Share {
    pub seed: [u8; 16],
    pub index: u8,
}

/// What one share of a split asks for, off the split's record.
#[derive(Debug, PartialEq)]
pub struct OwedShare {
    pub payer_tag: String,
    pub requester_tag: String,
    /// The account the requester pinned, if any.
    pub requester: Option<Fr>,
    pub amount: u128,
    pub token: Fr,
    pub note: String,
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

/// A place on the Noticeboard or the LinkLocator: the tag its posts go under, and the seed that
/// opens them.
pub struct Slot {
    pub tag: Fr,
    seed: [u8; 16],
    kind: u8,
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
    link_slot(REQUEST_LINK, seed)
}

/// Where the LinkLocator holds the record of the split under `seed`.
pub fn split_slot(seed: [u8; 16]) -> Slot {
    link_slot(SPLIT_LINK, seed)
}

fn link_slot(kind: u8, seed: [u8; 16]) -> Slot {
    let value = Fr::from(u128::from_be_bytes(seed));
    let secret = hash_with_sep(&[Fr::from(kind), value], SECRET_SEPARATOR);
    Slot {
        tag: hash_with_sep(&[secret], TAG_SEPARATOR),
        seed,
        kind,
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
    info.extend([ENVELOPE_VERSION, slot.kind]);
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
    signed.extend([ENVELOPE_VERSION, slot.kind]);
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

/// The `N` fields of a message of type `kind`, or None for any other message.
fn fields_of<const N: usize>(bytes: &[u8], kind: u64) -> Option<[Cbor; N]> {
    let message: Cbor = ciborium::from_reader(bytes).ok()?;
    let [format, found, fields @ ..] = message.as_array()?.as_slice() else {
        return None;
    };
    if uint(format)? != MESSAGE_FORMAT || uint(found)? != kind {
        return None;
    }
    fields.to_vec().try_into().ok()
}

/// The requester's pay method that a payer says they paid with.
pub fn decode_report(bytes: &[u8]) -> Option<u64> {
    let [method] = fields_of(bytes, PAID_ANOTHER_WAY)?;
    uint(&method).filter(|method| (1..=255).contains(method))
}

/// The id of the request its payer declines.
pub fn decode_decline(bytes: &[u8]) -> Option<String> {
    let [id] = fields_of(bytes, DECLINED)?;
    Some(format!("0x{}", hex::encode(fixed::<32>(&id)?)))
}

/// The split share a requester asks the account for.
pub fn decode_share(bytes: &[u8]) -> Option<Share> {
    let [seed, index] = fields_of(bytes, SPLIT_SHARE)?;
    Some(Share {
        seed: fixed(&seed)?,
        index: uint(&index)?.try_into().ok()?,
    })
}

/// front-core `splitShareRequestId`: the keccak256 of its label, the seed and the index, as a field.
pub fn share_id(share: &Share) -> String {
    let mut block = [0u8; 136];
    let text = [b"zk.money:split-share", &share.seed[..], &[share.index]].concat();
    block[..text.len()].copy_from_slice(&text);
    block[text.len()] = 0x01;
    block[135] |= 0x80;
    let mut state = [0u64; 25];
    for (lane, bytes) in state.iter_mut().zip(block.chunks_exact(8)) {
        *lane = u64::from_le_bytes(bytes.try_into().unwrap());
    }
    let state = keccakf1600(state).expect("keccak");
    let digest: Vec<u8> = state[..4]
        .iter()
        .flat_map(|lane| lane.to_le_bytes())
        .collect();
    fr_to_hex(&Fr::from_be_bytes_mod_order(&digest))
}

/// sdk `latestLinkRecord`: the newest complete record among a link's opened `parts`, each with its
/// block. The later publish wins a tied version.
pub fn latest_record(parts: &[(u64, Vec<u8>)]) -> Option<Vec<u8>> {
    struct Publish<'a> {
        count: u8,
        block: u64,
        parts: BTreeMap<u8, &'a [u8]>,
    }
    let mut publishes: BTreeMap<[u8; 8], Publish> = BTreeMap::new();
    for (block, bytes) in parts {
        let Some((header, chunk)) = bytes.split_at_checked(PART_HEADER_BYTES) else {
            continue;
        };
        let (index, count) = (header[8], header[9]);
        if header[..4] == [0; 4] || !(1..=MAX_PARTS).contains(&count) || index >= count {
            continue;
        }
        let publish = publishes
            .entry(header[..8].try_into().unwrap())
            .or_insert(Publish {
                count,
                block: *block,
                parts: BTreeMap::new(),
            });
        if publish.count != count {
            continue;
        }
        publish.block = publish.block.max(*block);
        publish.parts.insert(index, chunk);
    }
    publishes
        .iter()
        .filter(|(_, p)| p.parts.len() == usize::from(p.count))
        .max_by_key(|(key, p)| (key[..4].to_vec(), p.block))
        .map(|(_, p)| p.parts.values().copied().collect::<Vec<_>>().concat())
}

/// The share at `index` of the split that `record` holds, or None once nobody owes it.
pub fn decode_owed(record: &[u8], index: u8) -> Option<OwedShare> {
    let split: Cbor = ciborium::from_reader(record).ok()?;
    let [format, _, note, token, requester, _, shares, _, _, cancelled] =
        split.as_array()?.as_slice()
    else {
        return None;
    };
    let [address, ..] = token.as_array()?.as_slice() else {
        return None;
    };
    let [requester_tag, pinned, ..] = requester.as_array()?.as_slice() else {
        return None;
    };
    let share = shares.as_array()?.get(usize::from(index))?;
    let [payer, who, amount, state] = share.as_array()?.as_slice() else {
        return None;
    };
    if uint(format)? != SPLIT_FORMAT
        || cancelled.as_bool()?
        || uint(payer)? != TAG_PAYER
        || uint(state)? != OWED
    {
        return None;
    }
    let requester = match pinned {
        Cbor::Null => None,
        pinned => Some(Fr::from_be_bytes_mod_order(&fixed::<32>(pinned)?)),
    };
    let amount = untagged(amount).as_bytes()?;
    let mut padded = [0u8; 16];
    padded[16usize.checked_sub(amount.len())?..].copy_from_slice(amount);
    let amount = u128::from_be_bytes(padded);
    (amount > 0).then_some(OwedShare {
        payer_tag: who.as_text()?.to_string(),
        requester_tag: requester_tag.as_text()?.to_string(),
        requester,
        amount,
        token: Fr::from_be_bytes_mod_order(&fixed::<32>(address)?),
        note: note.as_text()?.to_string(),
    })
}

/// The request `bytes` holds, or None for any other message.
pub fn decode(bytes: &[u8]) -> Option<Request> {
    let [packet] = fields_of(bytes, REQUEST)?;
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

fn fixed<const N: usize>(value: &Cbor) -> Option<[u8; N]> {
    untagged(value).as_bytes()?.as_slice().try_into().ok()
}

fn uint(value: &Cbor) -> Option<u64> {
    value.as_integer()?.try_into().ok()
}

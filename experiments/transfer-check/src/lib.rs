//! transfer-check: finds and decrypts a recipient's incoming oxide-token `Transfer` events with no
//! PXE. Input is a "check bundle" exported from the recipient's PXE (see ../demo.sandbox.ts).
//! `check_transfers` is the Android app's entry point, through UniFFI; `src/main.rs` is the CLI.
//!
//! Derivations mirror aztec-nr v6 `messages/encryption/aes128.nr` and stdlib `logs/`.

use std::collections::HashSet;
use std::time::Duration;

use acir_field::GenericFieldElement;
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use ark_ec::{AffineRepr, CurveGroup};
use ark_ff::{BigInteger, Field, PrimeField};
use bn254_blackbox_solver::poseidon2_permutation;
use serde_json::{json, Value};

type Fr = ark_bn254::Fr; // BN254 scalar field = Grumpkin base field
type GScalar = ark_grumpkin::Fr;
type Fe = GenericFieldElement<Fr>;

// @aztec-labs/constants DomainSeparator and aztec-nr keys/ecdh_shared_secret.nr.
const DOM_SEP_APP_SILOED_ECDH_SHARED_SECRET: u64 = 1707851664;
const DOM_SEP_ECDH_SUBKEY: u64 = 4277646631;
const DOM_SEP_ECDH_FIELD_MASK: u64 = 190532684;
const PRIVATE_EVENT_MSG_TYPE_ID: u64 = 2;
/// Private log = [siloed tag, eph_pk.x, 14 masked fields] (PRIVATE_LOG_SIZE_IN_FIELDS = 16).
const HEADER_CIPHERTEXT_BYTES: usize = 16;

type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;

/// Noir `std::hash::poseidon2::Poseidon2::hash`: sponge, rate 3, IV = len << 64 in the capacity slot.
fn poseidon2_hash(inputs: &[Fr]) -> Fr {
    let iv = Fr::from(inputs.len() as u64) * Fr::from(2u64).pow([64]);
    let mut state = [Fr::from(0u64), Fr::from(0u64), Fr::from(0u64), iv];
    let chunks: Vec<&[Fr]> = if inputs.is_empty() {
        vec![&[]]
    } else {
        inputs.chunks(3).collect()
    };
    for chunk in chunks {
        for (i, x) in chunk.iter().enumerate() {
            state[i] += x;
        }
        let out = poseidon2_permutation(&state.map(Fe::from_repr)).expect("poseidon2");
        for i in 0..4 {
            state[i] = out[i].into_repr();
        }
    }
    state[0]
}

/// stdlib `poseidon2HashWithSeparator`: the separator is the first input.
fn hash_with_sep(inputs: &[Fr], sep: u64) -> Fr {
    let mut v = vec![Fr::from(sep)];
    v.extend_from_slice(inputs);
    poseidon2_hash(&v)
}

fn bytes_hex(s: &str) -> Result<Vec<u8>, String> {
    hex::decode(s.trim_start_matches("0x")).map_err(|e| format!("{s}: {e}"))
}

fn fr_hex(s: &str) -> Result<Fr, String> {
    Ok(Fr::from_be_bytes_mod_order(&bytes_hex(s)?))
}

fn str_at<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key].as_str().ok_or_else(|| format!("no {key}"))
}

fn fr_be(x: &Fr) -> [u8; 32] {
    x.into_bigint().to_bytes_be().try_into().unwrap()
}

fn fr_to_hex(x: &Fr) -> String {
    format!("0x{}", hex::encode(fr_be(x)))
}

/// aztec-nr `point_from_x_coord_and_sign(x, true)`: y <= (p-1)/2.
fn point_from_x_positive(x: Fr) -> Option<ark_grumpkin::Affine> {
    let rhs = x * x * x - Fr::from(17u64);
    let mut y = rhs.sqrt()?;
    let half: ark_ff::BigInt<4> = Fr::MODULUS_MINUS_ONE_DIV_TWO;
    if y.into_bigint() > half {
        y = -y;
    }
    let p = ark_grumpkin::Affine::new_unchecked(x, y);
    p.is_on_curve().then_some(p)
}

/// s_app = h(DOM_SEP__APP_SILOED_ECDH_SHARED_SECRET, S.x, S.y, app), S = address_secret * eph_pk.
fn app_siloed_secret(address_secret: GScalar, eph_pk: ark_grumpkin::Affine, app: Fr) -> Fr {
    let s = (eph_pk * address_secret).into_affine();
    let (x, y) = s.xy().expect("shared secret at infinity");
    hash_with_sep(&[x, y, app], DOM_SEP_APP_SILOED_ECDH_SHARED_SECRET)
}

/// aztec-nr `derive_aes_symmetric_key_and_iv_from_shared_secret::<2>`: [(body key, iv), (header key, iv)].
fn aes_pairs(s_app: Fr) -> [([u8; 16], [u8; 16]); 2] {
    let mut out = [([0u8; 16], [0u8; 16]); 2];
    for (k, pair) in out.iter_mut().enumerate() {
        let r1 = fr_be(&hash_with_sep(&[s_app], DOM_SEP_ECDH_SUBKEY + 2 * k as u64));
        let r2 = fr_be(&hash_with_sep(
            &[s_app],
            DOM_SEP_ECDH_SUBKEY + 2 * k as u64 + 1,
        ));
        for i in 0..16 {
            pair.0[i] = r1[31 - i];
            pair.1[i] = r2[31 - i];
        }
    }
    out
}

fn aes_decrypt(ct: &[u8], key: &[u8; 16], iv: &[u8; 16]) -> Option<Vec<u8>> {
    let mut buf = ct.to_vec();
    let n = Aes128CbcDec::new(key.into(), iv.into())
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .ok()?
        .len();
    buf.truncate(n);
    Some(buf)
}

/// aztec-nr `AES128::decrypt`; `ciphertext` excludes the tag. Returns the message plaintext fields.
fn decrypt_message(ciphertext: &[Fr], address_secret: GScalar, app: Fr) -> Option<Vec<Fr>> {
    let eph_pk = point_from_x_positive(*ciphertext.first()?)?;
    let s_app = app_siloed_secret(address_secret, eph_pk, app);
    let two_pow_248 = Fr::from(2u64).pow([248]).into_bigint();
    let mut bytes = Vec::with_capacity(31 * ciphertext.len());
    for (i, masked) in ciphertext[1..].iter().enumerate() {
        let unmasked = *masked - hash_with_sep(&[s_app], DOM_SEP_ECDH_FIELD_MASK + i as u64);
        let unmasked = if unmasked.into_bigint() < two_pow_248 {
            unmasked
        } else {
            Fr::from(0u64)
        };
        bytes.extend_from_slice(&fr_be(&unmasked)[1..]);
    }
    let [(body_key, body_iv), (header_key, header_iv)] = aes_pairs(s_app);
    let header = aes_decrypt(&bytes[..HEADER_CIPHERTEXT_BYTES], &header_key, &header_iv)?;
    let len = ((*header.first()? as usize) << 8) | *header.get(1)? as usize;
    let body = bytes.get(HEADER_CIPHERTEXT_BYTES..HEADER_CIPHERTEXT_BYTES + len)?;
    let plaintext = aes_decrypt(body, &body_key, &body_iv)?;
    if plaintext.len() % 32 != 0 {
        return None;
    }
    plaintext
        .chunks(32)
        .map(|c| {
            let f = Fr::from_be_bytes_mod_order(c);
            (fr_be(&f) == c).then_some(f) // rejects values >= p, like try_decode_fields_from_bytes
        })
        .collect()
}

fn rpc(node: &str, api_key: Option<&str>, method: &str, params: Value) -> Result<Value, String> {
    let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
    let mut req = ureq::post(node)
        .timeout(Duration::from_secs(30))
        .set("content-type", "application/json");
    if let Some(key) = api_key {
        req = req.set("x-api-key", key); // AZTEC_API_KEY_HEADER
    }
    let text = req
        .send_string(&body.to_string())
        .and_then(|r| Ok(r.into_string()?))
        .map_err(|e| format!("{method}: {e}"))?;
    let resp: Value = serde_json::from_str(&text).map_err(|e| format!("{method}: {e}"))?;
    if let Some(e) = resp.get("error") {
        return Err(format!("{method}: {e}"));
    }
    Ok(resp["result"].clone())
}

/// What one check read, for its summary line.
pub struct Summary {
    pub tags: usize,
    pub logs: usize,
    pub dropped: usize,
}

/// The bundle's `Transfer` events, each with its `tagIndex`. With `confirm`, each also carries the
/// `confirmedBlock` that `node_getTxEffect` reports for its tx.
pub fn check(bundle: &Value, confirm: bool) -> Result<(Vec<Value>, Summary), String> {
    let node = str_at(bundle, "nodeUrl")?;
    let api_key = bundle["nodeApiKey"].as_str();
    let app = fr_hex(str_at(bundle, "tokenAddress")?)?;
    let selector = fr_hex(str_at(bundle, "transferEventSelector")?)?;
    let address_secret =
        GScalar::from_be_bytes_mod_order(&bytes_hex(str_at(bundle, "addressSecret")?)?);
    let entries = bundle["tags"].as_array().ok_or("no tags")?;
    let tags = entries
        .iter()
        .map(|t| str_at(t, "tag").map(str::to_string))
        .collect::<Result<Vec<_>, _>>()?;

    // One inner array per tag, in order. The node takes at most 100 tags a call (MAX_RPC_LEN).
    let mut results = Vec::with_capacity(tags.len());
    for c in tags.chunks(100) {
        let found = rpc(
            node,
            api_key,
            "node_getPrivateLogsByTags",
            json!([{ "tags": c }]),
        )?;
        results.extend(
            found
                .as_array()
                .ok_or("logs are not a list")?
                .iter()
                .cloned(),
        );
    }
    let mut events = Vec::new();
    let mut summary = Summary {
        tags: tags.len(),
        logs: 0,
        dropped: 0,
    };
    for (i, logs) in results.iter().enumerate() {
        for log in logs.as_array().ok_or("logs are not a list")? {
            summary.logs += 1;
            let fields = log["logData"]
                .as_array()
                .ok_or("no logData")?
                .iter()
                .map(|f| fr_hex(f.as_str().unwrap_or_default()))
                .collect::<Result<Vec<Fr>, _>>()?;
            if fields.len() < 2 || fr_to_hex(&fields[0]) != tags[i].to_lowercase() {
                return Err(format!("tag #{i}: the log's first field is not its tag"));
            }
            let Some(msg) = decrypt_message(&fields[1..], address_secret, app) else {
                eprintln!("tag #{i}: could not decrypt");
                continue;
            };
            // A Transfer event message is 12 fields: [header, randomness, from, to, amount, meta[7]].
            if msg.len() < 12 {
                summary.dropped += 1;
                continue;
            }
            // aztec-nr decode_message: msg[0] = msg_type << 64 | msg_metadata (< 2^128).
            let meta_bytes = fr_be(&msg[0]);
            let msg_type = u64::from_be_bytes(meta_bytes[16..24].try_into().unwrap());
            let msg_metadata = u64::from_be_bytes(meta_bytes[24..32].try_into().unwrap());
            if msg_type != PRIVATE_EVENT_MSG_TYPE_ID || Fr::from(msg_metadata) != selector {
                summary.dropped += 1; // note message (or another event type)
                continue;
            }
            let ev = &msg[2..];
            let tx_hash = str_at(log, "txHash")?.to_string();
            let mut out = json!({
                "txHash": tx_hash,
                "blockNumber": log["blockNumber"],
                "from": fr_to_hex(&ev[0]),
                "to": fr_to_hex(&ev[1]),
                "amount": ev[2].into_bigint().to_string(),
                "meta": ev[3..10].iter().map(fr_to_hex).collect::<Vec<_>>(),
                "tagIndex": entries[i]["index"],
            });
            if confirm {
                let effect = rpc(node, api_key, "node_getTxEffect", json!([tx_hash]))?;
                out["confirmedBlock"] = effect["l2BlockNumber"].clone();
            }
            events.push(out);
        }
    }
    Ok((events, summary))
}

/// The memo of sdk `transferMeta.ts`: the TLV stream in each meta field's low 31 bytes, version 1,
/// entry type 1.
fn memo(meta: &[Fr]) -> Option<String> {
    let buf: Vec<u8> = meta.iter().flat_map(|f| fr_be(f)[1..].to_vec()).collect();
    if buf.first() != Some(&1) {
        return None;
    }
    let mut pos = 1;
    while pos + 1 < buf.len() && buf[pos] != 0 {
        let end = pos + 2 + buf[pos + 1] as usize;
        let value = buf.get(pos + 2..end)?;
        if buf[pos] == 1 && !value.is_empty() {
            return String::from_utf8(value.to_vec()).ok();
        }
        pos = end;
    }
    None
}

uniffi::setup_scaffolding!();

#[derive(Debug, uniffi::Error)]
pub enum CheckError {
    Failed { reason: String },
}

impl std::fmt::Display for CheckError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let CheckError::Failed { reason } = self;
        f.write_str(reason)
    }
}

impl From<String> for CheckError {
    fn from(reason: String) -> Self {
        CheckError::Failed { reason }
    }
}

/// The bundle's incoming `Transfer` events (`to` is the bundle's `recipient`, which drops the
/// sender's copy of its own sends) whose id, `<txHash>:<tagIndex>`, is not in `seen_json` (a JSON
/// list of ids), as a JSON list. Each event also carries its `id` and its `memo` (or null).
/// Blocking: call it off the main thread.
#[uniffi::export]
pub fn check_transfers(bundle_json: String, seen_json: String) -> Result<String, CheckError> {
    let bundle: Value = serde_json::from_str(&bundle_json).map_err(|e| format!("bundle: {e}"))?;
    let seen: HashSet<String> =
        serde_json::from_str(&seen_json).map_err(|e| format!("seen ids: {e}"))?;
    let recipient = str_at(&bundle, "recipient")?.to_lowercase();
    let (events, _) = check(&bundle, false)?;
    let mut fresh = Vec::new();
    for mut e in events {
        let id = format!("{}:{}", str_at(&e, "txHash")?, e["tagIndex"]);
        if seen.contains(&id) || str_at(&e, "to")? != recipient {
            continue;
        }
        let meta = e["meta"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| fr_hex(f.as_str().unwrap_or_default()))
            .collect::<Result<Vec<_>, _>>()?;
        e["memo"] = memo(&meta).into();
        e["id"] = id.into();
        fresh.push(e);
    }
    Ok(Value::from(fresh).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// aztec-nr keys/ecdh_shared_secret.nr `test_consistency_with_typescript`.
    #[test]
    fn ecdh_matches_aztec_nr_vector() {
        let lo = fr_hex("0x649e7ca01d9de27b21624098b897babd").unwrap();
        let hi = fr_hex("0x23b3127c127b1f29a7adff5cccf8fb06").unwrap();
        let scalar =
            GScalar::from_be_bytes_mod_order(&fr_be(&(hi * Fr::from(2u64).pow([128]) + lo)));
        let point = ark_grumpkin::Affine::new(
            fr_hex("0x2688431c705a5ff3e6c6f2573c9e3ba1c1026d2251d0dbbf2d810aa53fd1d186").unwrap(),
            fr_hex("0x1e96887b117afca01c00468264f4f80b5bb16d94c1808a448595f115556e5c8e").unwrap(),
        );
        let s = (point * scalar).into_affine();
        assert_eq!(
            fr_to_hex(&s.x),
            "0x15d55a5b3b2caa6a6207f313f05c5113deba5da9927d6421bcaa164822b911bc"
        );
        assert_eq!(
            fr_to_hex(&s.y),
            "0x0974c3d0825031ae933243d653ebb1a0b08b90ee7f228f94c5c74739ea3c871e"
        );
    }

    /// sdk `buildTransferMeta({ senderTag: "alice", memo: "hi" })`.
    #[test]
    fn reads_the_memo_lane() {
        let mut buf = vec![0u8; 7 * 31];
        buf[..12].copy_from_slice(&[1, 3, 5, b'a', b'l', b'i', b'c', b'e', 1, 2, b'h', b'i']);
        let meta: Vec<Fr> = buf.chunks(31).map(Fr::from_be_bytes_mod_order).collect();
        assert_eq!(memo(&meta).as_deref(), Some("hi"));
        assert_eq!(memo(&[Fr::from(0u64); 7]), None);
    }
}

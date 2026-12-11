//! transfer-check: finds and decrypts a recipient's incoming oxide-token `Transfer` events with no
//! PXE. Input is a "check bundle" exported from the recipient's PXE (see ../demo.sandbox.ts).
//!
//! Derivations mirror aztec-nr v6 `messages/encryption/aes128.nr` and stdlib `logs/`.

use std::time::Instant;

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
const DOM_SEP_UNCONSTRAINED_MSG_LOG_TAG: u64 = 1485357192;
const DOM_SEP_NON_INTERACTIVE_HANDSHAKE_LOG_TAG: u64 = 4046403018;
const DOM_SEP_HANDSHAKE_FORGERY_PROTECTION: u64 = 2291983127;
const DOM_SEP_PRIVATE_LOG_FIRST_FIELD: u64 = 2769976252;
/// aztec-nr `STANDARD_HANDSHAKE_REGISTRY_ADDRESS`.
const HANDSHAKE_REGISTRY: &str =
    "0x20dfae8b5be70f13680b37dd346752517db43ebfc02bd5686fc11b3c5cba32b9";
/// Tags scanned per handshake found by its announcement, from index 0.
const DEFAULT_WINDOW: u64 = 20;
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

fn fr_hex(s: &str) -> Fr {
    let b = hex::decode(s.trim_start_matches("0x")).expect("hex");
    Fr::from_be_bytes_mod_order(&b)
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

/// stdlib `SiloedTag`: `h(PRIVATE_LOG_FIRST_FIELD, app, h(sep, raw))`.
fn siloed_tag(app: Fr, raw: Fr, sep: u64) -> Fr {
    hash_with_sep(
        &[app, hash_with_sep(&[raw], sep)],
        DOM_SEP_PRIVATE_LOG_FIRST_FIELD,
    )
}

/// The tag of message `index` under an unconstrained tagging secret.
fn message_tag(app: Fr, secret: Fr, index: u64) -> Fr {
    siloed_tag(
        app,
        poseidon2_hash(&[secret, Fr::from(index)]),
        DOM_SEP_UNCONSTRAINED_MSG_LOG_TAG,
    )
}

/// The token's tagging secret for a handshake announced to `recipient` with `eph_pk`: aztec-nr
/// `forgery_protected_eph_pk`, then the app-siloed ECDH secret, which the tag uses as is.
fn handshake_tag_secret(
    address_secret: GScalar,
    eph_pk: ark_grumpkin::Affine,
    recipient: Fr,
    app: Fr,
) -> Option<Fr> {
    let r = point_from_x_positive(recipient)?;
    let (ex, ey) = eph_pk.xy()?;
    let (rx, ry) = r.xy()?;
    let k = hash_with_sep(&[ex, ey, rx, ry], DOM_SEP_HANDSHAKE_FORGERY_PROTECTION);
    let protected = (eph_pk * GScalar::from_be_bytes_mod_order(&fr_be(&k))).into_affine();
    Some(app_siloed_secret(address_secret, protected, app))
}

fn rpc(node: &str, method: &str, params: Value) -> Value {
    let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
    let resp = ureq::post(node)
        .set("content-type", "application/json")
        .send_string(&body.to_string());
    let resp: Value =
        serde_json::from_str(&resp.expect("rpc").into_string().unwrap()).expect("json");
    if let Some(e) = resp.get("error") {
        panic!("{method}: {e}");
    }
    resp["result"].clone()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bundle_path = args
        .get(1)
        .expect("usage: transfer-check <bundle.json> [--from-block N] [--confirm]");
    let confirm = args.iter().any(|a| a == "--confirm");
    let started = Instant::now();

    let bundle: Value = serde_json::from_slice(&std::fs::read(bundle_path).unwrap()).unwrap();
    let node = bundle["nodeUrl"].as_str().unwrap();
    let app = fr_hex(bundle["tokenAddress"].as_str().unwrap());
    let selector = fr_hex(bundle["transferEventSelector"].as_str().unwrap());
    let address_secret = {
        let b = hex::decode(
            bundle["addressSecret"]
                .as_str()
                .unwrap()
                .trim_start_matches("0x"),
        )
        .unwrap();
        GScalar::from_be_bytes_mod_order(&b)
    };
    let recipient = fr_hex(bundle["recipient"].as_str().unwrap());
    let window = bundle["window"].as_u64().unwrap_or(DEFAULT_WINDOW);
    // Both lookups read only blocks [from_block, head]. The next run starts at head + 1.
    let from_block = args
        .iter()
        .position(|a| a == "--from-block")
        .map(|i| args[i + 1].parse::<u64>().expect("--from-block"))
        .or(bundle["fromBlock"].as_u64())
        .unwrap_or(1);
    let head = rpc(node, "node_getBlockNumber", json!([]))
        .as_u64()
        .unwrap();
    let fetch = |tags: &[String]| -> Vec<Value> {
        // One inner array per tag, in order. The node takes at most 100 tags a call (MAX_RPC_LEN).
        tags.chunks(100)
            .flat_map(|c| {
                let q = json!({ "tags": c, "fromBlock": from_block, "toBlock": head + 1 });
                rpc(node, "node_getPrivateLogsByTags", json!([q]))
                    .as_array()
                    .unwrap()
                    .clone()
            })
            .collect()
    };

    // Tags the PXE expects from the senders it knows.
    let mut tags: Vec<String> = Vec::new();
    let mut tag_info: Vec<Value> = Vec::new();
    for t in bundle["tags"].as_array().unwrap() {
        tags.push(t["tag"].as_str().unwrap().to_lowercase());
        tag_info.push(json!({ "index": t["index"], "source": "bundle" }));
    }

    // New senders: handshakes announced to the recipient since the export. Each announcement is a
    // registry log under one recipient-keyed tag, carrying the sender's ephemeral key.
    let registry = fr_hex(HANDSHAKE_REGISTRY);
    let announce_tag = siloed_tag(
        registry,
        recipient,
        DOM_SEP_NON_INTERACTIVE_HANDSHAKE_LOG_TAG,
    );
    let announcements = fetch(&[fr_to_hex(&announce_tag)]);
    let mut handshakes = 0;
    for log in announcements[0].as_array().unwrap() {
        let fields: Vec<Fr> = log["logData"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| fr_hex(f.as_str().unwrap()))
            .collect();
        let Some(eph_x) = decrypt_message(&fields[1..], address_secret, registry)
            .and_then(|m| m.first().copied())
        else {
            eprintln!("announcement in {}: could not decrypt", log["txHash"]);
            continue;
        };
        let Some(secret) = point_from_x_positive(eph_x)
            .and_then(|pk| handshake_tag_secret(address_secret, pk, recipient, app))
        else {
            continue;
        };
        handshakes += 1;
        for index in 0..window {
            let tag = fr_to_hex(&message_tag(app, secret, index));
            if !tags.contains(&tag) {
                tags.push(tag);
                tag_info.push(json!({ "index": index, "source": "handshake" }));
            }
        }
    }

    let results = fetch(&tags);
    let mut events = Vec::new();
    let (mut logs_seen, mut notes_dropped) = (0, 0);
    for (i, logs) in results.iter().enumerate() {
        for log in logs.as_array().unwrap() {
            logs_seen += 1;
            let fields: Vec<Fr> = log["logData"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| fr_hex(f.as_str().unwrap()))
                .collect();
            assert_eq!(
                fr_to_hex(&fields[0]),
                tags[i],
                "first log field is the siloed tag"
            );
            let Some(msg) = decrypt_message(&fields[1..], address_secret, app) else {
                eprintln!("tag #{i}: could not decrypt");
                continue;
            };
            // aztec-nr decode_message: msg[0] = msg_type << 64 | msg_metadata (< 2^128).
            let meta_bytes = fr_be(&msg[0]);
            let msg_type = u64::from_be_bytes(meta_bytes[16..24].try_into().unwrap());
            let msg_metadata = u64::from_be_bytes(meta_bytes[24..32].try_into().unwrap());
            if msg_type != PRIVATE_EVENT_MSG_TYPE_ID || Fr::from(msg_metadata) != selector {
                notes_dropped += 1; // note message (or another event type)
                continue;
            }
            // Event message content: [randomness, from, to, amount, meta[7]].
            let ev = &msg[2..];
            let tx_hash = log["txHash"].as_str().unwrap().to_string();
            let mut out = json!({
                "txHash": tx_hash,
                "blockNumber": log["blockNumber"],
                "from": fr_to_hex(&ev[0]),
                "to": fr_to_hex(&ev[1]),
                "amount": ev[2].into_bigint().to_string(),
                "meta": ev[3..10].iter().map(fr_to_hex).collect::<Vec<_>>(),
                "tagIndex": tag_info[i]["index"],
                "tagSource": tag_info[i]["source"],
            });
            if confirm {
                let effect = rpc(node, "node_getTxEffect", json!([tx_hash]));
                out["confirmedBlock"] = effect["l2BlockNumber"].clone();
            }
            events.push(out);
        }
    }
    let elapsed = started.elapsed();
    let out = json!({ "checkedUpTo": head, "events": events });
    println!("{}", serde_json::to_string_pretty(&out).unwrap());
    eprintln!(
        "transfer-check: blocks {}..={}, {} new handshakes, {} tags, {} logs, {} non-Transfer messages dropped, {} Transfer events, {:?}",
        from_block,
        head,
        handshakes,
        tags.len(),
        logs_seen,
        notes_dropped,
        events.len(),
        elapsed
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    /// aztec-nr keys/ecdh_shared_secret.nr `test_consistency_with_typescript`.
    #[test]
    fn ecdh_matches_aztec_nr_vector() {
        let lo = fr_hex("0x649e7ca01d9de27b21624098b897babd");
        let hi = fr_hex("0x23b3127c127b1f29a7adff5cccf8fb06");
        let scalar =
            GScalar::from_be_bytes_mod_order(&fr_be(&(hi * Fr::from(2u64).pow([128]) + lo)));
        let point = ark_grumpkin::Affine::new(
            fr_hex("0x2688431c705a5ff3e6c6f2573c9e3ba1c1026d2251d0dbbf2d810aa53fd1d186"),
            fr_hex("0x1e96887b117afca01c00468264f4f80b5bb16d94c1808a448595f115556e5c8e"),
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
}

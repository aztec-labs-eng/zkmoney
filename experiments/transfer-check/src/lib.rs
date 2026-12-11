//! The check's modules as a library, and the `Transfer` check the Android app calls through
//! UniFFI (`check_transfers`). The CLI (main.rs) runs the whole check: transfers, SIPA deposits and
//! withdrawals.

pub mod bundle;
pub mod decrypt;
pub mod event;
pub mod field;
pub mod handshake;
pub mod l1;
pub mod node;
pub mod poseidon2;
pub mod sipa;
pub mod tags;
pub mod transfer;
pub mod withdrawal;

use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};

use serde_json::{json, Value};

use field::{fr_be, fr_hex, fr_to_hex, scalar_hex, Fr};
use node::Node;
use transfer::Transfer;

/// Tags scanned per handshake found by its announcement, from index 0 (bundle.rs).
const DEFAULT_WINDOW: u64 = 20;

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

/// The incoming `Transfer` events since the bundle's `fromBlock`, from the senders the bundle's
/// tags cover and from senders who handshaked since, as a JSON list. It drops events whose `to` is
/// not the bundle's `recipient` (the sender's copy of a send) and events whose id,
/// `<txHash>:<tagIndex>`, is in `seen_json`. Each event also carries its `id`, its `memo` and the
/// `senderTag` the sender claims (each or null). Nothing here checks the claimed tag.
#[uniffi::export]
pub fn check_transfers(bundle_json: String, seen_json: String) -> Result<String, CheckError> {
    // The modules panic on a bad bundle or a failed call: the check is all or nothing.
    catch_unwind(AssertUnwindSafe(|| check(&bundle_json, &seen_json))).map_err(|e| {
        let reason = e
            .downcast_ref::<String>()
            .cloned()
            .or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string()))
            .unwrap_or_else(|| "the check panicked".into());
        CheckError::Failed { reason }
    })
}

fn check(bundle_json: &str, seen_json: &str) -> String {
    let b: Value = serde_json::from_str(bundle_json).expect("bundle json");
    let seen: HashSet<String> = serde_json::from_str(seen_json).expect("seen ids json");
    let str_of = |k: &str| b[k].as_str().unwrap_or_else(|| panic!("bundle.{k}"));
    let token = fr_hex(str_of("tokenAddress"));
    let selector = fr_hex(str_of("transferEventSelector"));
    let recipient = fr_hex(str_of("recipient"));
    let address_secret = scalar_hex(str_of("addressSecret"));
    let window = b["window"].as_u64().unwrap_or(DEFAULT_WINDOW);
    let node = Node {
        url: str_of("nodeUrl"),
        api_key: b["nodeApiKey"].as_str(),
    };
    let from = b["fromBlock"].as_u64().unwrap_or(1);
    let head = node.block_number();

    // Tags of the senders the PXE knows, then of each sender who handshaked since.
    let mut tags: Vec<(String, Value)> = b["tags"]
        .as_array()
        .expect("bundle.tags")
        .iter()
        .map(|t| (t["tag"].as_str().unwrap().to_lowercase(), t["index"].clone()))
        .collect();
    let announcement = fr_to_hex(&tags::handshake_announcement(handshake::registry(), recipient));
    for log in node.logs_by_tags(&[announcement], from, head).remove(0) {
        let Some(secret) =
            handshake::tag_secret(&log.fields[1..], address_secret, recipient, token)
        else {
            continue;
        };
        for index in 0..window {
            let tag = fr_to_hex(&tags::message(token, secret, index));
            if !tags.iter().any(|(t, _)| *t == tag) {
                tags.push((tag, json!(index)));
            }
        }
    }

    let tag_list: Vec<String> = tags.iter().map(|(t, _)| t.clone()).collect();
    let mut events = Vec::new();
    for ((_, index), logs) in tags.iter().zip(node.logs_by_tags(&tag_list, from, head)) {
        for log in logs {
            let Some(msg) = decrypt::message(&log.fields[1..], address_secret, token) else {
                continue;
            };
            let Some(transfer) = Transfer::decode(&msg, selector) else {
                continue; // a note, or another event
            };
            let id = format!("{}:{}", log.tx_hash, index);
            if transfer.to != recipient || seen.contains(&id) {
                continue;
            }
            let mut out = transfer.to_json();
            out["id"] = json!(id);
            out["txHash"] = json!(log.tx_hash);
            out["blockNumber"] = log.block.clone();
            out["memo"] = memo(&transfer.meta).into();
            out["senderTag"] = sender_tag(&transfer.meta).into();
            events.push(out);
        }
    }
    serde_json::to_string(&events).unwrap()
}

/// The memo of sdk `transferMeta.ts`: entry type 1.
fn memo(meta: &[Fr]) -> Option<String> {
    entry(meta, 1)
}

/// The tag the sender claims, as sdk `transferMeta.ts` reads it: entry type 3, at most 31 bytes of
/// `[a-z0-9_-]`.
fn sender_tag(meta: &[Fr]) -> Option<String> {
    entry(meta, 3).filter(|t| {
        t.len() <= 31 && t.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
    })
}

/// The first non-empty text entry of `kind` in sdk `transferMeta.ts`'s TLV stream: each meta
/// field's low 31 bytes, version 1.
fn entry(meta: &[Fr], kind: u8) -> Option<String> {
    let buf: Vec<u8> = meta.iter().flat_map(|f| fr_be(f)[1..].to_vec()).collect();
    if buf.first() != Some(&1) {
        return None;
    }
    let mut pos = 1;
    while pos + 1 < buf.len() && buf[pos] != 0 {
        let end = pos + 2 + buf[pos + 1] as usize;
        let value = buf.get(pos + 2..end)?;
        if buf[pos] == kind && !value.is_empty() {
            return String::from_utf8(value.to_vec()).ok();
        }
        pos = end;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use ark_ff::PrimeField;

    /// sdk `buildTransferMeta({ senderTag: "alice", memo: "hi" })`.
    #[test]
    fn reads_the_memo_lane() {
        let mut buf = vec![0u8; 7 * 31];
        buf[..12].copy_from_slice(&[1, 3, 5, b'a', b'l', b'i', b'c', b'e', 1, 2, b'h', b'i']);
        let meta: Vec<Fr> = buf.chunks(31).map(Fr::from_be_bytes_mod_order).collect();
        assert_eq!(memo(&meta).as_deref(), Some("hi"));
        assert_eq!(sender_tag(&meta).as_deref(), Some("alice"));
        assert_eq!(memo(&[Fr::from(0u64); 7]), None);
        assert_eq!(sender_tag(&[Fr::from(0u64); 7]), None);
    }
}

//! The check's modules as a library, and the check the Android and iOS apps call through UniFFI
//! (`check_transfers`): transfers, deposits and withdrawals. The CLI (main.rs) also reports the
//! steps before each ends.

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

use std::any::Any;
use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::{Duration, Instant};

use ark_ff::PrimeField;
use serde_json::{json, Value};

use bundle::DEFAULT_WINDOW;
use field::{fr_be, fr_hex, fr_to_hex, scalar_hex, Fr};
use l1::L1;
use node::{make_agent, Node};
use transfer::Transfer;

/// The most L1 blocks one run reads, as sdk `L1_LOG_RANGE_BLOCKS`: about 33 hours.
const L1_LOG_RANGE: u64 = 10_000;
/// Overall wall-clock budget for one background check run, staying within iOS's ~30s window.
const TOTAL_BUDGET: Duration = Duration::from_secs(22);
/// Cap on newly announced handshake senders scanned per run.
const MAX_NEW_HANDSHAKES: usize = 20;
/// Cap on topic filter entries per `eth_getLogs` call.
const MAX_L1_TOPICS: usize = 200;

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

/// Finds what reached the account with the app's check bundle, and moves the bundle past it.
/// Returns `{ events, bundle, l1Error? }`:
/// - `events`, each with its `kind`, an `id` that names it across runs, and the `title` and
///   `description` the bell shows for it:
///   - `transfer`: each authenticated incoming `Transfer` to the bundle's `recipient` in blocks
///     `fromBlock` to the node's tip. Its id is `<txHash>:<tagIndex>`.
///   - `deposit`: each deposit in `pendingDeposits`, and each portal `Deposit` to one of the
///     account's deposit addresses in L1 blocks `l1FromBlock` to the L1 tip, once the L2 can claim
///     it. Its id is the L1→L2 message key.
///   - `withdrawal`: each pending withdrawal the portals released in those L1 blocks, with the
///     words the page wrote for it. Its id is the withdrawal id.
/// - `bundle`: the same bundle with `fromBlock` past the tip, each sender's `next` index past its
///   last log, and each newly handshaked sender that delivered an authenticated transfer added.
///   `l1FromBlock` moves past the L1 tip, `pendingDeposits` holds each deposit the L2 cannot claim
///   yet, and released withdrawals are pruned from `withdrawals`.
/// - `l1Error`: why the L1 checks failed. The transfers still report, and `l1FromBlock` stays.
///
/// The L1 checks run only when the bundle has `l1Url`. The check reads the next `DEFAULT_WINDOW`
/// tags of each sender. Errors return `Err(CheckError::Failed { reason })`.
#[uniffi::export]
pub fn check_transfers(bundle_json: String) -> Result<String, CheckError> {
    catch_unwind(AssertUnwindSafe(|| check(&bundle_json)))
        .map_err(|e| CheckError::Failed { reason: panic_text(e) })
}

fn check(bundle_json: &str) -> String {
    let mut b: Value = serde_json::from_str(bundle_json).expect("bundle json");
    let str_of = |k: &str| b[k].as_str().unwrap_or_else(|| panic!("bundle.{k}"));
    let token = fr_hex(str_of("tokenAddress"));
    let selector = fr_hex(str_of("transferEventSelector"));
    let recipient = fr_hex(str_of("recipient"));
    let address_secret = scalar_hex(str_of("addressSecret"));
    let decimals = b["decimals"].as_u64().expect("bundle.decimals") as u32;
    let agent = make_agent();
    let deadline = Some(Instant::now() + TOTAL_BUDGET);
    let node = Node::with_agent(
        str_of("nodeUrl"),
        b["nodeApiKey"].as_str(),
        agent.clone(),
        deadline,
    );
    let from = b["fromBlock"].as_u64().expect("bundle.fromBlock");
    let head = node.block_number();

    // Each sender's tagging secret and the index of its next payment: the senders the PXE knows,
    // then each sender who handshaked since.
    let mut senders: Vec<(Fr, u64)> = b["senders"]
        .as_array()
        .expect("bundle.senders")
        .iter()
        .map(|s| {
            (
                fr_hex(s["secret"].as_str().unwrap()),
                s["next"].as_u64().unwrap(),
            )
        })
        .collect();
    let known_count = senders.len();
    let mut seen_secrets: HashSet<Fr> = senders.iter().map(|(s, _)| *s).collect();
    let mut events = Vec::new();
    let mut verified_senders: Vec<bool> = vec![false; known_count];

    if from <= head {
        let announcement = fr_to_hex(&tags::handshake_announcement(
            handshake::registry(),
            recipient,
        ));
        let mut added = 0usize;
        for log in node.logs_by_tags(&[announcement], from, head).remove(0) {
            if added >= MAX_NEW_HANDSHAKES {
                break;
            }
            let Some(fields) = log.fields.get(1..) else {
                continue;
            };
            let Some(secret) = handshake::tag_secret(fields, address_secret, recipient, token)
            else {
                continue;
            };
            if seen_secrets.insert(secret) {
                senders.push((secret, 0));
                verified_senders.push(false);
                added += 1;
            }
        }

        // (sender, index, tag) for each sender's next tags.
        let tags: Vec<(usize, u64, String)> = senders
            .iter()
            .enumerate()
            .flat_map(|(i, &(secret, next))| {
                (next..next + DEFAULT_WINDOW)
                    .map(move |index| (i, index, fr_to_hex(&tags::message(token, secret, index))))
            })
            .collect();
        let tag_list: Vec<String> = tags.iter().map(|(_, _, t)| t.clone()).collect();
        for ((i, index, _), logs) in tags.iter().zip(node.logs_by_tags(&tag_list, from, head)) {
            if !logs.is_empty() {
                senders[*i].1 = senders[*i].1.max(index + 1);
            }
            for log in logs {
                let Some(fields) = log.fields.get(1..) else {
                    continue;
                };
                let Some(msg) = decrypt::message(fields, address_secret, token) else {
                    continue;
                };
                let Some(transfer) = Transfer::decode(&msg, selector) else {
                    continue; // a note, or another event
                };
                if transfer.to != recipient || transfer.from == recipient {
                    continue;
                }
                if !node.has_nullifier(&log.tx_hash, transfer.commitment(token, selector)) {
                    continue;
                }
                verified_senders[*i] = true;
                // As the bell names a sender: the contact's tag (the page names the zero address, a
                // mint, as the faucet), then the tag the sender claims, unchecked, then the cut address.
                let from = fr_to_hex(&transfer.from);
                let name = b["names"][&from]
                    .as_str()
                    .map(str::to_string)
                    .or_else(|| sender_tag(&transfer.meta))
                    .unwrap_or_else(|| truncate_middle(&from, 15));
                let Ok(amount) = transfer.amount.into_bigint().to_string().parse::<u128>() else {
                    continue;
                };
                let id = format!("{}:{}", log.tx_hash, index);
                events.push(event(
                    "transfer",
                    &id,
                    &b["notice"],
                    amount,
                    decimals,
                    &name,
                ));
            }
        }
    }

    let mut l1_error = None;
    if b["l1Url"].is_string() {
        match catch_unwind(AssertUnwindSafe(|| {
            l1_events(&b, &node, decimals, agent, deadline)
        })) {
            Ok((found, waiting, remaining_withdrawals, next)) => {
                events.extend(found);
                b["pendingDeposits"] = json!(waiting);
                b["withdrawals"] = json!(remaining_withdrawals);
                b["l1FromBlock"] = json!(next);
            }
            // The next run reads the same L1 blocks again.
            Err(e) => l1_error = Some(panic_text(e)),
        }
    }
    b["fromBlock"] = json!(from.max(head + 1));
    // Keep all senders from the input bundle, plus newly handshaked senders that delivered an
    // authenticated transfer so spam handshakes never bloat the persisted bundle.
    b["senders"] = senders
        .iter()
        .enumerate()
        .filter(|(i, _)| *i < known_count || verified_senders[*i])
        .map(|(_, (secret, next))| json!({ "secret": fr_to_hex(secret), "next": next }))
        .collect();
    let mut out = json!({ "events": events, "bundle": b });
    if let Some(e) = l1_error {
        out["l1Error"] = json!(e);
    }
    out.to_string()
}

/// The deposits the L2 can now claim and the withdrawals released in L1 blocks `l1FromBlock` to the
/// L1 tip, the deposits it cannot claim yet, the unreleased withdrawals, and the next L1 block.
fn l1_events(
    b: &Value,
    node: &Node,
    decimals: u32,
    agent: ureq::Agent,
    deadline: Option<Instant>,
) -> (Vec<Value>, Vec<Value>, Vec<Value>, u64) {
    let l1 = L1::with_agent(b["l1Url"].as_str().unwrap(), agent, deadline);
    let head = l1.block_number();
    // ponytail: a phone off for longer than L1_LOG_RANGE blocks misses what came before them,
    // which the app shows once open. Reading in chunks would find it.
    let from = b["l1FromBlock"]
        .as_u64()
        .expect("bundle.l1FromBlock")
        .max(head.saturating_sub(L1_LOG_RANGE - 1));
    let pending = b["withdrawals"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let ids: Vec<String> = pending.iter().map(|w| lower(&w["withdrawalId"])).collect();
    // The swept deposits the page or an earlier run left waiting, then the new ones.
    let mut deposits = b["pendingDeposits"].as_array().cloned().unwrap_or_default();
    let mut releases = vec![];
    // No new L1 block: an RPC may refuse a range that ends before it starts.
    if from <= head {
        let deposit_portal = lower(&b["depositPortal"]);
        if !deposit_portal.is_empty() {
            let portal = [deposit_portal];
            let commitments = strings(&b["sipaCommitments"]);
            for batch in commitments.chunks(MAX_L1_TOPICS) {
                deposits.extend(sipa::deposits(&l1, &portal, batch, from, head));
            }
        }
        let portals = strings(&b["portals"]);
        for batch in ids.chunks(MAX_L1_TOPICS) {
            releases.extend(withdrawal::releases(&l1, &portals, batch, from, head));
        }
    }
    let mut events = Vec::new();
    let mut waiting = Vec::new();
    let mut seen_keys = HashSet::new();
    for d in deposits {
        let Some(raw_key) = d["messageKey"].as_str() else {
            continue;
        };
        let key = raw_key.to_lowercase();
        if !seen_keys.insert(key.clone()) {
            continue;
        }
        let Some(amount_str) = d["amount"].as_str() else {
            continue;
        };
        if node.message_ready(&key) {
            let Ok(amount) = amount_str.parse::<u128>() else {
                continue;
            };
            events.push(event("deposit", &key, &b["deposit"], amount, decimals, ""));
        } else {
            waiting.push(json!({ "messageKey": key, "amount": amount_str }));
        }
    }
    let released_ids: HashSet<&str> = releases
        .iter()
        .filter_map(|r| r.topics.get(2).map(String::as_str))
        .collect();
    let mut remaining_withdrawals = Vec::new();
    for (w, id) in pending.iter().zip(&ids) {
        if released_ids.contains(id.as_str()) {
            events.push(json!({
                "kind": "withdrawal",
                "id": id,
                "title": w["title"],
                "description": w["description"],
            }));
        } else {
            remaining_withdrawals.push(w.clone());
        }
    }
    (events, waiting, remaining_withdrawals, from.max(head + 1))
}

/// An event the app posts: the bell's `template` with `{amount}` in dollars and `{from}` filled.
fn event(kind: &str, id: &str, template: &Value, amount: u128, decimals: u32, from: &str) -> Value {
    let description = template["description"]
        .as_str()
        .unwrap_or_else(|| panic!("bundle words for {kind}"))
        .replace("{amount}", &dollars(amount, decimals))
        .replace("{from}", from);
    json!({ "kind": kind, "id": id, "title": template["title"], "description": description })
}

// ponytail: copies of wallet-features' `dollars` (notificationText.ts) and `truncateMiddle`, for
// this test only. A shipped version takes the words from the page, as the full sync does.

/// `$12`, or `$12.35` rounded half up to cents.
fn dollars(atomic: u128, decimals: u32) -> String {
    let Some(unit) = 10u128.checked_pow(decimals) else {
        return "$0".to_string();
    };
    if atomic % unit == 0 {
        return format!("${}", atomic / unit);
    }
    if decimals < 2 {
        let cents = atomic.saturating_mul(10u128.pow(2 - decimals));
        return format!("${}.{:02}", cents / 100, cents % 100);
    }
    let cent = unit / 100;
    let q = atomic / cent;
    let r = atomic % cent;
    let cents = q.saturating_add(u128::from(r >= cent.div_ceil(2)));
    format!("${}.{:02}", cents / 100, cents % 100)
}

/// `text` cut to `max` characters, with `...` in the middle.
fn truncate_middle(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let shown = max - 3;
    format!(
        "{}...{}",
        &text[..(shown + 1) / 2],
        &text[text.len() - shown / 2..]
    )
}

fn panic_text(e: Box<dyn Any + Send>) -> String {
    e.downcast_ref::<String>()
        .cloned()
        .or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string()))
        .unwrap_or_else(|| "a panic".into())
}

/// Each string of a JSON list, lowercased: an absent list is empty.
fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .map(|a| a.iter().map(lower).collect())
        .unwrap_or_default()
}

fn lower(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_lowercase()
}

/// The tag the sender claims, as sdk `transferMeta.ts` reads it: entry type 3, at most 31 bytes of
/// `[a-z0-9_-]`.
fn sender_tag(meta: &[Fr]) -> Option<String> {
    entry(meta, 3).filter(|t| {
        t.len() <= 31
            && t.bytes()
                .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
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
    use ark_ff::Field;

    /// sdk `buildTransferMeta({ senderTag: "alice", memo: "hi" })`.
    #[test]
    fn reads_the_sender_tag() {
        let mut buf = vec![0u8; 7 * 31];
        buf[..12].copy_from_slice(&[1, 3, 5, b'a', b'l', b'i', b'c', b'e', 1, 2, b'h', b'i']);
        let meta: Vec<Fr> = buf.chunks(31).map(Fr::from_be_bytes_mod_order).collect();
        assert_eq!(sender_tag(&meta).as_deref(), Some("alice"));
        assert_eq!(entry(&meta, 1).as_deref(), Some("hi"));
        assert_eq!(sender_tag(&[Fr::from(0u64); 7]), None);
    }

    #[test]
    fn words_amounts_and_senders_as_the_bell() {
        assert_eq!(dollars(2 * 10u128.pow(18), 18), "$2");
        assert_eq!(dollars(1_505 * 10u128.pow(15), 18), "$1.51");
        assert_eq!(dollars(4_750_000, 6), "$4.75");
        assert_eq!(dollars(15, 1), "$1.50");
        assert_eq!(dollars(42, 0), "$42");
        assert_eq!(dollars(u128::MAX, 18), "$340282366920938463463.37");
        assert_eq!(truncate_middle("0x0123456789abcdef", 15), "0x0123...abcdef");
        assert_eq!(truncate_middle("0x0123", 15), "0x0123");
    }

    #[test]
    fn malformed_short_logs_return_none_without_panicking() {
        let selector = Fr::from(0x1234u64);
        let head = Fr::from(2u64) * Fr::from(2u64).pow([64]) + selector;
        assert!(event::decode(&[head], selector).is_none());
        let bad_head = Fr::from(1u64) * Fr::from(2u64).pow([128]) + head;
        assert!(event::decode(&[bad_head, Fr::from(1u64), Fr::from(2u64)], selector).is_none());
        assert!(decrypt::message(&[], scalar_hex("0x01"), Fr::from(1u64)).is_none());
        assert!(decrypt::message(&[Fr::from(3u64)], scalar_hex("0x01"), Fr::from(1u64)).is_none());
        assert_eq!(l1::hex_u128("0x00"), Some(0));
        assert_eq!(l1::hex_u128(""), None);
        assert_eq!(l1::hex_u128("0x"), None);
        assert_eq!(l1::hex_u128("0x0x1"), None);
        assert_eq!(l1::hex_u128("0xffffffffffffffffffffffffffffffff"), Some(u128::MAX));
        assert_eq!(l1::hex_u128("0x100000000000000000000000000000000"), None);
    }

    #[test]
    fn check_transfers_returns_check_error_and_computes_event_commitments() {
        let err = check_transfers("not json".to_string()).unwrap_err().to_string();
        assert!(err.contains("bundle json"), "unexpected error: {err}");

        let selector = Fr::from(0x9abcu64);
        let randomness = Fr::from(0x5678u64);
        let token = Fr::from(0x1234u64);
        let head = Fr::from(2u64) * Fr::from(2u64).pow([64]) + selector;
        let mut msg = vec![
            head,
            randomness,
            Fr::from(10u64), // from
            Fr::from(20u64), // to
            Fr::from(30u64), // amount
        ];
        msg.extend([Fr::from(0u64); 7]);
        let transfer = Transfer::decode(&msg, selector).expect("valid transfer");
        let c1 = transfer.commitment(token, selector);
        let c2 = event::siloed_commitment(token, randomness, selector, &msg[2..]);
        assert_eq!(c1, c2);
        // Changing any field changes the commitment.
        let mut forged = msg.clone();
        forged[4] = Fr::from(31u64);
        let forged_transfer = Transfer::decode(&forged, selector).unwrap();
        assert_ne!(forged_transfer.commitment(token, selector), c1);
        // Extra trailing fields are rejected.
        let mut extra = msg;
        extra.push(Fr::from(1u64));
        assert!(Transfer::decode(&extra, selector).is_none());
    }
}

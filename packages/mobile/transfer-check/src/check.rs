//! Background L2 + L1 transfer, deposit, and withdrawal check orchestration and cursor updates.

use std::any::Any;
use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::{Duration, Instant};

use ark_ff::PrimeField;
use serde_json::{json, Value};

use crate::bundle::DEFAULT_WINDOW;
use crate::decrypt;
use crate::digest::DAY_MS;
use crate::field::{fr_hex, fr_to_hex, scalar_hex, Fr};
use crate::format::{event, truncate_middle};
use crate::handshake;
use crate::l1::{L1Log, L1};
use crate::node::{make_agent, Log, Node};
use crate::sipa;
use crate::tags;
use crate::transfer::Transfer;
use crate::withdrawal;

/// The most L1 blocks one run reads, as sdk `L1_LOG_RANGE_BLOCKS`: about 33 hours.
const L1_LOG_RANGE: u64 = 10_000;
/// Overall wall-clock budget for one background check run, staying within iOS's ~30s window.
const TOTAL_BUDGET: Duration = Duration::from_secs(22);
/// Cap on newly announced handshake senders scanned per run.
const MAX_NEW_HANDSHAKES: usize = 20;
/// Cap on topic filter entries per `eth_getLogs` call.
const MAX_L1_TOPICS: usize = 200;

pub(crate) trait L2Source {
    fn block_number(&self) -> u64;
    fn logs_by_tags(&self, tags: &[String], from: u64, to: u64) -> Vec<Vec<Log>>;
    fn has_nullifier(&self, tx_hash: &str, nullifier: Fr) -> bool;
    fn message_ready(&self, key: &str) -> bool;
}

impl L2Source for Node<'_> {
    fn block_number(&self) -> u64 {
        Node::block_number(self)
    }

    fn logs_by_tags(&self, tags: &[String], from: u64, to: u64) -> Vec<Vec<Log>> {
        Node::logs_by_tags(self, tags, from, to)
    }

    fn has_nullifier(&self, tx_hash: &str, nullifier: Fr) -> bool {
        Node::has_nullifier(self, tx_hash, nullifier)
    }

    fn message_ready(&self, key: &str) -> bool {
        Node::message_ready(self, key)
    }
}

pub(crate) trait L1Source {
    fn block_number(&self) -> u64;
    fn deposits(
        &self,
        portals: &[String],
        commitments: &[String],
        from: u64,
        to: u64,
    ) -> Vec<Value>;
    fn releases(&self, portals: &[String], ids: &[String], from: u64, to: u64) -> Vec<L1Log>;
}

impl L1Source for L1<'_> {
    fn block_number(&self) -> u64 {
        L1::block_number(self)
    }

    fn deposits(
        &self,
        portals: &[String],
        commitments: &[String],
        from: u64,
        to: u64,
    ) -> Vec<Value> {
        sipa::deposits(self, portals, commitments, from, to)
    }

    fn releases(&self, portals: &[String], ids: &[String], from: u64, to: u64) -> Vec<L1Log> {
        withdrawal::releases(self, portals, ids, from, to)
    }
}

pub(crate) fn run(bundle_json: &str) -> String {
    let b: Value = serde_json::from_str(bundle_json).expect("bundle json");
    let node_url = b["nodeUrl"]
        .as_str()
        .unwrap_or_else(|| panic!("bundle.nodeUrl"))
        .to_string();
    let node_api_key = b["nodeApiKey"].as_str().map(str::to_string);
    let l1_url = b["l1Url"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let agent = make_agent();
    let deadline = Some(Instant::now() + TOTAL_BUDGET);
    let node = Node::with_agent(&node_url, node_api_key.as_deref(), agent.clone(), deadline);
    let l1_client = l1_url
        .as_deref()
        .map(|url| L1::with_agent(url, agent, deadline));
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    check_with(
        b,
        &node,
        l1_client.as_ref().map(|c| c as &dyn L1Source),
        now_ms,
    )
}

pub(crate) fn check_with(
    mut b: Value,
    node: &dyn L2Source,
    l1: Option<&dyn L1Source>,
    now_ms: u64,
) -> String {
    let str_of = |k: &str| b[k].as_str().unwrap_or_else(|| panic!("bundle.{k}"));
    let token = fr_hex(str_of("tokenAddress"));
    let selector = fr_hex(str_of("transferEventSelector"));
    let recipient = fr_hex(str_of("recipient"));
    let address_secret = scalar_hex(str_of("addressSecret"));
    let decimals = b["decimals"].as_u64().expect("bundle.decimals") as u32;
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
        for log in node
            .logs_by_tags(&[announcement], from, head)
            .into_iter()
            .next()
            .unwrap_or_default()
        {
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
                (next..next.saturating_add(DEFAULT_WINDOW))
                    .map(move |index| (i, index, fr_to_hex(&tags::message(token, secret, index))))
            })
            .collect();
        let tag_list: Vec<String> = tags.iter().map(|(_, _, t)| t.clone()).collect();
        for ((i, index, _), logs) in tags.iter().zip(node.logs_by_tags(&tag_list, from, head)) {
            if !logs.is_empty() {
                senders[*i].1 = senders[*i].1.max(index.saturating_add(1));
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
                // Use only verified contact names from the bundle (including the zero address for
                // the faucet); ignore sender-asserted Transfer.meta tags so strangers cannot spoof
                // a contact name on the lock screen.
                let from = fr_to_hex(&transfer.from);
                let name = b["names"][&from]
                    .as_str()
                    .map(str::to_string)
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
    if let Some(l1) = l1 {
        match catch_unwind(AssertUnwindSafe(|| l1_events(&b, node, l1, decimals))) {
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
    b["fromBlock"] = json!(from.max(head.saturating_add(1)));
    // The daily digest counts what this run found until the app's next export replaces the list
    // with its own activity, which by then holds the same payments. A payment a day old is past
    // every later digest's window. A withdrawal counted out when it was sent.
    if let Some(activity) = b["digest"]["activity"].as_array_mut() {
        activity.retain(|a| {
            a["ts"]
                .as_u64()
                .is_some_and(|ts| ts + DAY_MS > now_ms)
        });
        for e in &events {
            if matches!(e["kind"].as_str(), Some("transfer" | "deposit")) {
                activity.push(json!({ "ts": now_ms, "direction": "in" }));
            }
        }
    }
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
    node: &dyn L2Source,
    l1: &dyn L1Source,
    decimals: u32,
) -> (Vec<Value>, Vec<Value>, Vec<Value>, u64) {
    let head = l1.block_number();
    // A phone off for longer than L1_LOG_RANGE blocks misses what came before them, which the app
    // shows once open.
    let from = b["l1FromBlock"]
        .as_u64()
        .expect("bundle.l1FromBlock")
        .max(head.saturating_sub(L1_LOG_RANGE - 1));
    let pending = b["withdrawals"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let ids: Vec<String> = pending
        .iter()
        .map(|w| lower(&w["withdrawalId"]))
        .collect();
    let query_ids: Vec<String> = ids.iter().filter(|id| !id.is_empty()).cloned().collect();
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
                deposits.extend(l1.deposits(&portal, batch, from, head));
            }
        }
        let portals = strings(&b["portals"]);
        for batch in query_ids.chunks(MAX_L1_TOPICS) {
            releases.extend(l1.releases(&portals, batch, from, head));
        }
    }
    let mut events = Vec::new();
    let mut waiting = Vec::new();
    // Pre-seed with already-claimed/spent message keys exported by the page so an overlapped L1
    // block range never re-notifies a deposit the user already claimed in-app.
    let mut seen_keys: HashSet<String> = strings(&b["knownDepositKeys"]).into_iter().collect();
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
    (events, waiting, remaining_withdrawals, from.max(head.saturating_add(1)))
}

pub(crate) fn panic_text(e: Box<dyn Any + Send>) -> String {
    e.downcast_ref::<String>()
        .cloned()
        .or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string()))
        .unwrap_or_else(|| "a panic".into())
}

/// Each non-empty string of a JSON list, lowercased: an absent list is empty.
fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .map(|a| a.iter().map(lower).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default()
}

fn lower(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_lowercase()
}

#[cfg(test)]
#[path = "check_tests.rs"]
mod tests;

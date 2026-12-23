//! Background transfer, request, deposit, and withdrawal check orchestration and cursor updates.

use std::any::Any;
use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::{Duration, Instant};

use ark_ff::PrimeField;
use serde_json::{json, Value};

use crate::bundle::DEFAULT_WINDOW;
use crate::decrypt;
use crate::field::{fr_hex, fr_to_hex, scalar_hex, Fr, GScalar};
use crate::format::{dollars_up, event, note_text, truncate_middle};
use crate::handshake;
use crate::l1::{L1Log, L1};
use crate::node::{make_agent, Log, Node};
use crate::requests;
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
/// The most split shares that wait on their split's record, newest kept.
const MAX_WAITING_SHARES: usize = 50;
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
    check_with(b, &node, l1_client.as_ref().map(|c| c as &dyn L1Source))
}

pub(crate) fn check_with(mut b: Value, node: &dyn L2Source, l1: Option<&dyn L1Source>) -> String {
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
    // Last, so the requests' lookups take no time from payments and deposits.
    let mut requests_error = None;
    if from <= head && b["requests"].is_object() {
        match catch_unwind(AssertUnwindSafe(|| {
            request_events(&b, node, address_secret, recipient, token, head)
        })) {
            Ok((asked, requests)) => {
                events.extend(asked);
                b["requests"] = requests;
            }
            // The next run reads the same blocks again.
            Err(e) => requests_error = Some(panic_text(e)),
        }
        match catch_unwind(AssertUnwindSafe(|| share_events(&b, node, token, head))) {
            Ok((asked, known, waiting)) => {
                events.extend(asked);
                b["requests"]["known"] = json!(known);
                b["requests"]["shares"] = json!(waiting);
            }
            // The shares wait in the bundle, so the next run reads their splits again.
            Err(e) => {
                requests_error.get_or_insert(panic_text(e));
            }
        }
        match catch_unwind(AssertUnwindSafe(|| {
            claim_events(&b["requests"], node, head)
        })) {
            Ok((claimed, waiting)) => {
                events.extend(claimed);
                b["requests"]["claims"] = json!(waiting);
            }
            Err(e) => {
                requests_error.get_or_insert(panic_text(e));
            }
        }
    }
    b["fromBlock"] = json!(from.max(head.saturating_add(1)));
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
    if let Some(e) = requests_error {
        out["requestsError"] = json!(e);
    }
    out.to_string()
}

/// The requests that contacts posted in blocks `requests.fromBlock` to `head`, and the bundle's
/// `requests` for the next run: past these posts, with these ids in `known`. Anyone can post a
/// contact's first message again, so a known id never notifies. A request counts as the app's scan
/// counts it: it asks for the account's own token, under the name of the contact that sent it. Anyone
/// else's never notifies. A share of a split only names the split's record, so it goes to `shares`,
/// which `share_events` reads.
///
/// A decline of one of `declines` notifies when it comes from the account that holds its payer's tag,
/// and goes from the list, so a second one stays quiet. A payer who is not a contact is in `contacts`
/// with no tag, which no request can match.
///
/// ponytail: strangers can post under the account's address too, and the node returns one page of
/// logs a tag, so enough of them in one run hide a contact's first request.
fn request_events(
    b: &Value,
    node: &dyn L2Source,
    address_secret: GScalar,
    recipient: Fr,
    token: Fr,
    head: u64,
) -> (Vec<Value>, Value) {
    let bundle = &b["requests"];
    let mut contacts = bundle["contacts"]
        .as_array()
        .cloned()
        .expect("requests.contacts");
    let from = bundle["fromBlock"].as_u64().expect("requests.fromBlock");
    let boards: Vec<Fr> = strings(&bundle["boards"])
        .iter()
        .map(|a| fr_hex(a))
        .collect();
    let addresses: Vec<Fr> = contacts
        .iter()
        .map(|c| fr_hex(c["address"].as_str().expect("contact.address")))
        .collect();
    // The posts to look for: each contact's next ones, then the first messages, which name theirs.
    let mut slots: Vec<Option<(usize, u64, requests::Slot)>> = Vec::new();
    let mut lookups: Vec<String> = Vec::new();
    for (i, address) in addresses.iter().enumerate() {
        let next = contacts[i]["next"].as_u64().unwrap_or(0);
        let indexes = next..next.saturating_add(requests::WINDOW);
        let found = requests::pair_slots(address_secret, recipient, *address, indexes.clone());
        for (index, slot) in indexes.zip(found.unwrap_or_default()) {
            lookups.extend(
                boards
                    .iter()
                    .map(|b| fr_to_hex(&tags::siloed(*b, slot.tag))),
            );
            slots.push(Some((i, index, slot)));
        }
    }
    let first = requests::first_tag(recipient);
    lookups.extend(boards.iter().map(|b| fr_to_hex(&tags::siloed(*b, first))));
    slots.push(None);

    let mut known = strings(&bundle["known"]);
    let decimals = b["decimals"].as_u64().expect("bundle.decimals") as u32;
    let mut declines = bundle["declines"].as_array().cloned().unwrap_or_default();
    let mut shares = bundle["shares"].as_array().cloned().unwrap_or_default();
    let mut events = Vec::new();
    let logs = node.logs_by_tags(&lookups, from, head);
    for (slot, logs) in slots.iter().zip(logs.chunks(boards.len().max(1))) {
        for log in logs.iter().flatten() {
            let Some(payload) = log.fields.get(1..) else {
                continue;
            };
            let opened = match slot {
                Some((i, _, slot)) => requests::open_slot(slot, payload).map(|m| (*i, m)),
                None => requests::open_first(address_secret, payload)
                    .and_then(|(from, m)| Some((addresses.iter().position(|a| *a == from)?, m))),
            };
            let Some((i, message)) = opened else {
                continue;
            };
            if let Some((_, index, _)) = slot {
                let next = contacts[i]["next"].as_u64().unwrap_or(0);
                contacts[i]["next"] = json!(next.max(index + 1));
            }
            let contact = &contacts[i];
            if let Some(id) = requests::decode_decline(&message) {
                let row = declines.iter().position(|d| {
                    lower(&d["id"]) == id && d["payer"].as_str().map(fr_hex) == Some(addresses[i])
                });
                if let Some(row) = row {
                    let row = declines.remove(row);
                    events.push(json!({
                        "kind": "requestDeclined",
                        "id": format!("request-declined:{id}"),
                        "title": row["title"],
                        "description": row["description"],
                    }));
                }
                continue;
            }
            if let Some(share) = requests::decode_share(&message) {
                let id = requests::share_id(&share);
                if bundle["splits"].is_object()
                    && contact["tag"].is_string()
                    && !known.contains(&id)
                    && !shares
                        .iter()
                        .any(|s| s["id"] == json!(id) && s["from"] == contact["address"])
                {
                    shares.push(json!({
                        "id": id,
                        "seed": hex::encode(share.seed),
                        "index": share.index,
                        "from": contact["address"],
                    }));
                }
                continue;
            }
            let Some(request) = requests::decode(&message) else {
                continue; // a newer format
            };
            if request.token != token
                || contact["tag"] != json!(request.requester_tag)
                || !request
                    .network_id
                    .eq_ignore_ascii_case(&lower(&bundle["networkId"]))
                || known.contains(&request.id)
            {
                continue;
            }
            known.push(request.id.clone());
            events.push(asked(
                bundle,
                &request.id,
                contact,
                request.amount,
                decimals,
                request.note.as_deref().unwrap_or_default(),
            ));
        }
    }
    shares.drain(..shares.len().saturating_sub(MAX_WAITING_SHARES));
    let mut next = bundle.clone();
    next["contacts"] = json!(contacts);
    next["known"] = json!(known);
    next["declines"] = json!(declines);
    next["shares"] = json!(shares);
    next["fromBlock"] = json!(head + 1);
    (events, next)
}

/// The event for a request that `contact` sent, in the words of the page's `asked`.
fn asked(
    bundle: &Value,
    id: &str,
    contact: &Value,
    amount: u128,
    decimals: u32,
    note: &str,
) -> Value {
    let title = bundle["asked"]
        .as_str()
        .expect("bundle words for request")
        .replace("{amount}", &dollars_up(amount, decimals))
        .replace("{name}", contact["name"].as_str().unwrap_or_default());
    json!({ "kind": "request", "id": id, "title": title, "description": note_text(note) })
}

/// The split shares in `requests.shares` that the account still owes, with `known` past them, and the
/// shares whose split has no readable record yet, which wait for the next run. A share counts as the
/// app's scan counts it: the split names the account's tag, the contact that sent it as its
/// requester, and the account's own token. Any other is dropped. A split's record has one tag, so
/// every run reads it from the first block.
fn share_events(
    b: &Value,
    node: &dyn L2Source,
    token: Fr,
    head: u64,
) -> (Vec<Value>, Vec<String>, Vec<Value>) {
    let bundle = &b["requests"];
    let shares = bundle["shares"].as_array().cloned().unwrap_or_default();
    let locators: Vec<Fr> = strings(&bundle["splits"]["locators"])
        .iter()
        .map(|a| fr_hex(a))
        .collect();
    let slots: Vec<requests::Slot> = shares
        .iter()
        .map(|s| {
            let seed = hex::decode(s["seed"].as_str().expect("share.seed")).expect("share.seed");
            requests::split_slot(seed.try_into().expect("share.seed"))
        })
        .collect();
    let lookups: Vec<String> = slots
        .iter()
        .flat_map(|slot| {
            locators
                .iter()
                .map(|l| fr_to_hex(&tags::siloed(*l, slot.tag)))
        })
        .collect();
    let logs = node.logs_by_tags(&lookups, 1, head);
    // The share is for the account's own token, so what the split says of its decimals never counts.
    let decimals = b["decimals"].as_u64().expect("bundle.decimals") as u32;
    let mut known = strings(&bundle["known"]);
    let mut events = Vec::new();
    let mut waiting = Vec::new();
    for (i, (share, slot)) in shares.into_iter().zip(&slots).enumerate() {
        let parts: Vec<(u64, Vec<u8>)> = logs[i * locators.len()..(i + 1) * locators.len()]
            .iter()
            .flatten()
            .filter_map(|log| {
                let part = requests::open_slot(slot, log.fields.get(1..)?)?;
                Some((log.block.as_u64().unwrap_or(0), part))
            })
            .collect();
        let Some(record) = requests::latest_record(&parts) else {
            waiting.push(share);
            continue;
        };
        let id = lower(&share["id"]);
        let index = share["index"].as_u64().expect("share.index") as u8;
        let contacts = bundle["contacts"].as_array().expect("requests.contacts");
        let (Some(owed), Some(contact)) = (
            requests::decode_owed(&record, index),
            contacts.iter().find(|c| c["address"] == share["from"]),
        ) else {
            continue;
        };
        let from = fr_hex(share["from"].as_str().expect("share.from"));
        if owed.token != token
            || bundle["splits"]["tag"] != json!(owed.payer_tag)
            || contact["tag"] != json!(owed.requester_tag)
            || owed.requester.is_some_and(|pinned| pinned != from)
            || known.contains(&id)
        {
            continue;
        }
        events.push(asked(
            bundle,
            &id,
            contact,
            owed.amount,
            decimals,
            &owed.note,
        ));
        known.push(id);
    }
    (events, known, waiting)
}

/// The account's open requests, request links and split shares whose payer reports that they paid
/// another way, in the words the page wrote, and those still to report. Anyone with the link can
/// report, as often as they like, so a request notifies once. A request has one tag, so every run
/// reads it from the first block.
fn claim_events(bundle: &Value, node: &dyn L2Source, head: u64) -> (Vec<Value>, Vec<Value>) {
    let claims = bundle["claims"].as_array().cloned().unwrap_or_default();
    let boards: Vec<Fr> = strings(&bundle["boards"])
        .iter()
        .map(|a| fr_hex(a))
        .collect();
    let slots: Vec<requests::Slot> = claims
        .iter()
        .map(|c| requests::answer_slot(fr_hex(c["id"].as_str().expect("claim.id"))))
        .collect();
    let lookups: Vec<String> = slots
        .iter()
        .flat_map(|slot| {
            boards
                .iter()
                .map(|b| fr_to_hex(&tags::siloed(*b, slot.tag)))
        })
        .collect();
    let logs = node.logs_by_tags(&lookups, 1, head);
    let mut events = Vec::new();
    let mut waiting = Vec::new();
    for ((claim, slot), logs) in claims
        .into_iter()
        .zip(&slots)
        .zip(logs.chunks(boards.len().max(1)))
    {
        let method = logs.iter().flatten().find_map(|log| {
            requests::decode_report(&requests::open_slot(slot, log.fields.get(1..)?)?)
        });
        let Some(method) = method else {
            waiting.push(claim);
            continue;
        };
        let by_method = &claim["byMethod"][method.to_string()];
        events.push(json!({
            "kind": "claimedPaid",
            "id": format!("claimed-paid:{}", lower(&claim["id"])),
            "title": claim["title"],
            "description": if by_method.is_string() { by_method } else { &claim["description"] },
        }));
    }
    (events, waiting)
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

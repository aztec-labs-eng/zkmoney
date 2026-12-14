//! transfer-check: with no PXE, finds what changed for a recipient since the app last ran: incoming
//! oxide-token `Transfer` events, SIPA deposits swept into the portal, and the progress of pending
//! withdrawals. It reads a check bundle the recipient's PXE exported (see ../demo.sandbox.ts), finds
//! the senders who handshaked since, and reads only blocks after the bundle's start blocks.
//!
//! Derivations mirror aztec-nr v6 and stdlib `logs/`; README.md lists them.

use std::time::Instant;

use serde_json::json;

use transfer_check::bundle::Bundle;
use transfer_check::field::{self, fr_to_hex};
use transfer_check::l1::L1;
use transfer_check::node::Node;
use transfer_check::sipa::{self, Sipa};
use transfer_check::transfer::Transfer;
use transfer_check::{decrypt, handshake, tags, withdrawal};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let path = args
        .get(1)
        .expect("usage: transfer-check <bundle.json> [--from-block N] [--confirm]");
    let confirm = args.iter().any(|a| a == "--confirm");
    let started = Instant::now();

    let bundle = Bundle::read(path);
    let node = Node::new(&bundle.node_url, bundle.node_api_key.as_deref());
    let from = args
        .iter()
        .position(|a| a == "--from-block")
        .map(|i| {
            args.get(i + 1)
                .expect("--from-block value")
                .parse()
                .expect("--from-block")
        })
        .unwrap_or(bundle.from_block);
    // Both lookups read blocks [from, head]. The next run starts at head + 1.
    let head = node.block_number();

    // Tags of the senders the PXE knows, then of each sender who handshaked since.
    let mut tags: Vec<(String, serde_json::Value, &str)> = bundle
        .tags
        .iter()
        .map(|(t, i)| (t.clone(), i.clone(), "bundle"))
        .collect();
    let announcement = fr_to_hex(&tags::handshake_announcement(
        handshake::registry(),
        bundle.recipient,
    ));
    let announcements = if from <= head {
        node.logs_by_tags(&[announcement], from, head).remove(0)
    } else {
        vec![]
    };
    let mut handshakes = 0;
    for log in &announcements {
        let Some(fields) = log.fields.get(1..) else {
            continue;
        };
        let Some(secret) =
            handshake::tag_secret(fields, bundle.address_secret, bundle.recipient, bundle.token)
        else {
            eprintln!("announcement in {}: could not decrypt", log.tx_hash);
            continue;
        };
        handshakes += 1;
        for index in 0..bundle.window {
            let tag = fr_to_hex(&tags::message(bundle.token, secret, index));
            if !tags.iter().any(|(t, _, _)| *t == tag) {
                tags.push((tag, json!(index), "handshake"));
            }
        }
    }

    let tag_list: Vec<String> = tags.iter().map(|(t, _, _)| t.clone()).collect();
    let mut events = Vec::new();
    let mut sipas = Vec::new();
    let (mut logs_seen, mut others) = (0, 0);
    let tag_logs = node.logs_by_tags(&tag_list, from, head);
    for ((tag, index, source), logs) in tags.iter().zip(tag_logs) {
        for log in logs {
            logs_seen += 1;
            let Some((first, rest)) = log.fields.split_first() else {
                continue;
            };
            assert_eq!(fr_to_hex(first), *tag, "first log field is the siloed tag");
            let Some(msg) = decrypt::message(rest, bundle.address_secret, bundle.token) else {
                eprintln!("tag {tag}: could not decrypt");
                continue;
            };
            if let Some(sipa) = Sipa::decode(&msg, bundle.sipa_selector) {
                if !node.has_nullifier(
                    &log.tx_hash,
                    sipa.commitment_nullifier(bundle.token, bundle.sipa_selector),
                ) {
                    continue;
                }
                sipas.push(json!({
                    "salt": fr_to_hex(&sipa.salt),
                    "resweepable": sipa.resweepable,
                    "txHash": log.tx_hash,
                    "blockNumber": log.block,
                }));
                continue;
            }
            let Some(transfer) = Transfer::decode(&msg, bundle.transfer_selector) else {
                others += 1; // a note, or another event
                continue;
            };
            if !node.has_nullifier(
                &log.tx_hash,
                transfer.commitment(bundle.token, bundle.transfer_selector),
            ) {
                continue;
            }
            let mut out = transfer.to_json();
            out["txHash"] = json!(log.tx_hash);
            out["blockNumber"] = log.block.clone();
            out["tagIndex"] = index.clone();
            out["tagSource"] = json!(source);
            if confirm {
                out["confirmedBlock"] = node.tx_block(&log.tx_hash);
            }
            events.push(out);
        }
    }

    // L1: deposits swept for the SIPAs the app knows and the ones just announced, then pending
    // withdrawals. Both read L1 blocks [l1_from, l1_head].
    let l1 = L1::new(&bundle.l1_url);
    let l1_from = bundle.l1_from_block;
    let l1_head = l1.block_number();
    let mut commitments = bundle.sipa_commitments.clone();
    for s in &sipas {
        let salt = field::fr_hex(s["salt"].as_str().unwrap());
        commitments.push(fr_to_hex(&sipa::commitment(salt, bundle.recipient)));
    }
    let mut deposits = sipa::deposits(&l1, &bundle.portals, &commitments, l1_from, l1_head);
    for d in &mut deposits {
        d["ready"] = json!(node.message_ready(d["messageKey"].as_str().unwrap()));
    }
    let messages: Vec<_> = bundle
        .pending_messages
        .iter()
        .map(|key| json!({ "messageKey": key, "ready": node.message_ready(key) }))
        .collect();
    let proven = if bundle.withdrawals.is_empty() {
        0
    } else {
        node.proven_block()
    };
    let withdrawals = withdrawal::check(
        &l1,
        &bundle.portals,
        &bundle.withdrawals,
        proven,
        l1_from,
        l1_head,
    );

    let out = json!({
        "checkedUpTo": head,
        "l1CheckedUpTo": l1_head,
        "events": events,
        "sipas": sipas,
        "deposits": deposits,
        "pendingMessages": messages,
        "withdrawals": withdrawals,
    });
    println!("{}", serde_json::to_string_pretty(&out).unwrap());
    eprintln!(
        "transfer-check: blocks {from}..={head}, L1 blocks {l1_from}..={l1_head}, \
         {handshakes} new handshakes, {} tags, {logs_seen} logs, {others} other messages dropped, \
         {} Transfer events, {} SIPA events, {} deposits, {} withdrawals, {:?}",
        tags.len(),
        events.len(),
        sipas.len(),
        deposits.len(),
        withdrawals.len(),
        started.elapsed()
    );
}

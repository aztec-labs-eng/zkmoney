//! transfer-check: finds and decrypts a recipient's incoming oxide-token `Transfer` events with no
//! PXE. It reads a check bundle the recipient's PXE exported (see ../demo.sandbox.ts), finds the
//! senders who handshaked since, and reads only blocks from the bundle's `fromBlock`.
//!
//! Derivations mirror aztec-nr v6 and stdlib `logs/`; README.md lists them.

mod bundle;
mod decrypt;
mod field;
mod handshake;
mod node;
mod poseidon2;
mod tags;
mod transfer;

use std::time::Instant;

use serde_json::json;

use bundle::Bundle;
use field::fr_to_hex;
use node::Node;
use transfer::Transfer;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let path = args
        .get(1)
        .expect("usage: transfer-check <bundle.json> [--from-block N] [--confirm]");
    let confirm = args.iter().any(|a| a == "--confirm");
    let started = Instant::now();

    let bundle = Bundle::read(path);
    let node = Node {
        url: &bundle.node_url,
    };
    let from = args
        .iter()
        .position(|a| a == "--from-block")
        .map(|i| args[i + 1].parse().expect("--from-block"))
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
    let announcements = node.logs_by_tags(&[announcement], from, head).remove(0);
    let mut handshakes = 0;
    for log in &announcements {
        let Some(secret) = handshake::tag_secret(
            &log.fields[1..],
            bundle.address_secret,
            bundle.recipient,
            bundle.token,
        ) else {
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
    let (mut logs_seen, mut others) = (0, 0);
    for ((tag, index, source), logs) in tags.iter().zip(node.logs_by_tags(&tag_list, from, head)) {
        for log in logs {
            logs_seen += 1;
            assert_eq!(
                fr_to_hex(&log.fields[0]),
                *tag,
                "first log field is the siloed tag"
            );
            let Some(msg) = decrypt::message(&log.fields[1..], bundle.address_secret, bundle.token)
            else {
                eprintln!("tag {tag}: could not decrypt");
                continue;
            };
            let Some(transfer) = Transfer::decode(&msg, bundle.transfer_selector) else {
                others += 1; // a note, or another event
                continue;
            };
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

    println!(
        "{}",
        serde_json::to_string_pretty(&json!({ "checkedUpTo": head, "events": events })).unwrap()
    );
    eprintln!(
        "transfer-check: blocks {from}..={head}, {handshakes} new handshakes, {} tags, \
         {logs_seen} logs, {others} non-Transfer messages dropped, {} Transfer events, {:?}",
        tags.len(),
        events.len(),
        started.elapsed()
    );
}

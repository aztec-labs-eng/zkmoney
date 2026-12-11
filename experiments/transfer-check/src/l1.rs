//! The L1 JSON-RPC calls the check makes.

use serde_json::{json, Value};

use crate::node::rpc;

pub struct L1<'a> {
    pub url: &'a str,
}

/// An L1 event log.
pub struct L1Log {
    pub topics: Vec<String>,
    /// The non-indexed fields, one 32-byte word each, as hex.
    pub words: Vec<String>,
    pub tx_hash: String,
    pub block: u64,
}

impl L1<'_> {
    pub fn block_number(&self) -> u64 {
        hex_u64(&rpc(self.url, "eth_blockNumber", json!([])))
    }

    /// Logs of `addresses` in blocks `[from, to]`. Each entry of `topics` is one topic or a list of
    /// alternatives, as `eth_getLogs` takes them.
    pub fn logs(&self, addresses: &[String], topics: Value, from: u64, to: u64) -> Vec<L1Log> {
        let q = json!({
            "address": addresses,
            "topics": topics,
            "fromBlock": format!("0x{from:x}"),
            "toBlock": format!("0x{to:x}"),
        });
        rpc(self.url, "eth_getLogs", json!([q]))
            .as_array()
            .unwrap()
            .iter()
            .map(parse)
            .collect()
    }

    pub fn receipt_logs(&self, tx_hash: &str) -> Vec<L1Log> {
        rpc(self.url, "eth_getTransactionReceipt", json!([tx_hash]))["logs"]
            .as_array()
            .unwrap()
            .iter()
            .map(parse)
            .collect()
    }
}

/// A 20-byte address as a 32-byte topic.
pub fn address_topic(address: &str) -> String {
    format!("0x{:0>64}", address.trim_start_matches("0x").to_lowercase())
}

fn hex_u64(v: &Value) -> u64 {
    u64::from_str_radix(v.as_str().unwrap().trim_start_matches("0x"), 16).unwrap()
}

fn parse(log: &Value) -> L1Log {
    let data = log["data"].as_str().unwrap().trim_start_matches("0x");
    L1Log {
        topics: log["topics"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t.as_str().unwrap().to_lowercase())
            .collect(),
        words: (0..data.len() / 64)
            .map(|i| format!("0x{}", &data[64 * i..64 * (i + 1)]))
            .collect(),
        tx_hash: log["transactionHash"].as_str().unwrap().to_string(),
        block: hex_u64(&log["blockNumber"]),
    }
}

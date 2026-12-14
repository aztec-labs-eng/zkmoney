//! The L1 JSON-RPC calls the check makes.

use std::time::Instant;

use serde_json::{json, Value};

use crate::node::{make_agent, send_with};

pub struct L1<'a> {
    pub url: &'a str,
    agent: ureq::Agent,
    deadline: Option<Instant>,
}

/// An L1 event log.
pub struct L1Log {
    pub topics: Vec<String>,
    /// The non-indexed fields, one 32-byte word each, as hex.
    pub words: Vec<String>,
    pub tx_hash: String,
    pub block: u64,
}

impl<'a> L1<'a> {
    pub fn new(url: &'a str) -> Self {
        Self::with_agent(url, make_agent(), None)
    }

    pub fn with_agent(url: &'a str, agent: ureq::Agent, deadline: Option<Instant>) -> Self {
        Self {
            url,
            agent,
            deadline,
        }
    }

    pub fn block_number(&self) -> u64 {
        hex_u64(&self.rpc("eth_blockNumber", json!([])))
    }

    /// Logs of `addresses` in blocks `[from, to]`. Each entry of `topics` is one topic or a list of
    /// alternatives, as `eth_getLogs` takes them.
    pub fn logs(&self, addresses: &[String], topics: Value, from: u64, to: u64) -> Vec<L1Log> {
        if addresses.is_empty() || addresses.iter().any(|a| a.is_empty()) || from > to {
            return vec![];
        }
        let q = json!({
            "address": addresses,
            "topics": topics,
            "fromBlock": format!("0x{from:x}"),
            "toBlock": format!("0x{to:x}"),
        });
        self.rpc("eth_getLogs", json!([q]))
            .as_array()
            .unwrap()
            .iter()
            .map(parse)
            .collect()
    }

    pub fn receipt_logs(&self, tx_hash: &str) -> Vec<L1Log> {
        let receipt = self.rpc("eth_getTransactionReceipt", json!([tx_hash]));
        receipt["logs"]
            .as_array()
            .map(|logs| logs.iter().map(parse).collect())
            .unwrap_or_default()
    }

    fn rpc(&self, method: &str, params: Value) -> Value {
        send_with(&self.agent, self.deadline, self.url, None, method, params)
    }
}

/// A 20-byte address as a 32-byte topic.
pub fn address_topic(address: &str) -> String {
    format!("0x{:0>64}", address.trim_start_matches("0x").to_lowercase())
}

/// Parses a 0x-prefixed hex EVM `uint256` word into `u128`, returning `None` if it is malformed or
/// exceeds `u128::MAX` (without reducing modulo BN254 `Fr`).
pub fn hex_u128(s: &str) -> Option<u128> {
    let hex = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
    if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let trimmed = hex.trim_start_matches('0');
    if trimmed.is_empty() {
        return Some(0);
    }
    if trimmed.len() > 32 {
        return None;
    }
    u128::from_str_radix(trimmed, 16).ok()
}

fn hex_u64(v: &Value) -> u64 {
    u64::from_str_radix(v.as_str().unwrap().trim_start_matches("0x"), 16).unwrap()
}

fn parse(log: &Value) -> L1Log {
    let data = log["data"].as_str().unwrap_or("").trim_start_matches("0x");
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

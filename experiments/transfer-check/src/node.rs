//! The Aztec node's JSON-RPC calls the check makes.

use std::time::Duration;

use serde_json::{json, Value};

use crate::field::{fr_hex, Fr};

/// The node takes at most this many tags a call (`MAX_RPC_LEN`).
const MAX_TAGS_PER_CALL: usize = 100;

pub struct Node<'a> {
    pub url: &'a str,
    /// Sent as `x-api-key` (`AZTEC_API_KEY_HEADER`) when the node needs one.
    pub api_key: Option<&'a str>,
}

/// A private log: its tx, block and fields, the first of which is its siloed tag.
pub struct Log {
    pub tx_hash: String,
    pub block: Value,
    pub fields: Vec<Fr>,
}

impl Node<'_> {
    pub fn block_number(&self) -> u64 {
        self.rpc("node_getBlockNumber", json!([])).as_u64().unwrap()
    }

    /// The logs under each tag in blocks `[from, to]`, one list per tag, in order.
    pub fn logs_by_tags(&self, tags: &[String], from: u64, to: u64) -> Vec<Vec<Log>> {
        tags.chunks(MAX_TAGS_PER_CALL)
            .flat_map(|c| {
                let q = json!({ "tags": c, "fromBlock": from, "toBlock": to + 1 });
                let result = self.rpc("node_getPrivateLogsByTags", json!([q]));
                result
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(parse_logs)
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    /// The last proven L2 block.
    pub fn proven_block(&self) -> u64 {
        let tips = self.rpc("node_getChainTips", json!([]));
        as_u64(&tips["proven"]["block"]["number"])
    }

    /// Whether the L1→L2 message `key` is in the message tree of the latest block, so a claim
    /// can consume it. Mirrors aztec.js `isL1ToL2MessageReady`.
    pub fn message_ready(&self, key: &str) -> bool {
        let index = self.rpc("node_getL1ToL2MessageIndex", json!([key]));
        if index.is_null() {
            return false;
        }
        let block = self.rpc("node_getBlockData", json!(["latest"]));
        let tree = &block["header"]["state"]["l1ToL2MessageTree"];
        as_u64(&index) < as_u64(&tree["nextAvailableLeafIndex"])
    }

    /// The block that holds `tx_hash`.
    pub fn tx_block(&self, tx_hash: &str) -> Value {
        self.rpc("node_getTxEffect", json!([tx_hash]))["l2BlockNumber"].clone()
    }

    fn rpc(&self, method: &str, params: Value) -> Value {
        send(self.url, self.api_key, method, params)
    }
}

/// One JSON-RPC call. Panics on a transport error or an error reply: the check is all or nothing.
pub fn rpc(url: &str, method: &str, params: Value) -> Value {
    send(url, None, method, params)
}

fn send(url: &str, api_key: Option<&str>, method: &str, params: Value) -> Value {
    let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
    // A half-open socket, as after a switch from Wi-Fi to cellular, otherwise blocks the call for good.
    let mut req = ureq::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .post(url)
        .set("content-type", "application/json");
    if let Some(key) = api_key {
        req = req.set("x-api-key", key);
    }
    let resp = req.send_string(&body.to_string()).expect("rpc");
    let resp: Value = serde_json::from_str(&resp.into_string().unwrap()).expect("json");
    if let Some(e) = resp.get("error") {
        panic!("{method}: {e}");
    }
    resp["result"].clone()
}

/// A number the node sends as a JSON number or a decimal or hex string.
fn as_u64(v: &Value) -> u64 {
    match v {
        Value::Number(n) => n.as_u64().unwrap(),
        Value::String(s) if s.starts_with("0x") => u64::from_str_radix(&s[2..], 16).unwrap(),
        Value::String(s) => s.parse().unwrap(),
        _ => panic!("not a number: {v}"),
    }
}

fn parse_logs(logs: &Value) -> Vec<Log> {
    logs.as_array()
        .unwrap()
        .iter()
        .map(|log| Log {
            tx_hash: log["txHash"].as_str().unwrap().to_string(),
            block: log["blockNumber"].clone(),
            fields: log["logData"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| fr_hex(f.as_str().unwrap()))
                .collect(),
        })
        .collect()
}

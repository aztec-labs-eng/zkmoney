//! The Aztec node's JSON-RPC calls the check makes.

use std::cell::RefCell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::field::{fr_hex, Fr};

/// The node takes at most this many tags a call (`MAX_RPC_LEN`).
const MAX_TAGS_PER_CALL: usize = 100;
/// Cap on one HTTP RPC call so a half-open socket after a network switch never blocks for good.
const PER_CALL_TIMEOUT: Duration = Duration::from_secs(12);

pub fn make_agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(PER_CALL_TIMEOUT).build()
}

pub struct Node<'a> {
    pub url: &'a str,
    /// Sent as `x-api-key` (`AZTEC_API_KEY_HEADER`) when the node needs one.
    pub api_key: Option<&'a str>,
    agent: ureq::Agent,
    deadline: Option<Instant>,
    message_tree_next: RefCell<Option<u64>>,
    tx_nullifiers: RefCell<HashMap<String, Vec<Fr>>>,
}

/// A private log: its tx, block and fields, the first of which is its siloed tag.
pub struct Log {
    pub tx_hash: String,
    pub block: Value,
    pub fields: Vec<Fr>,
}

impl<'a> Node<'a> {
    pub fn new(url: &'a str, api_key: Option<&'a str>) -> Self {
        Self::with_agent(url, api_key, make_agent(), None)
    }

    pub fn with_agent(
        url: &'a str,
        api_key: Option<&'a str>,
        agent: ureq::Agent,
        deadline: Option<Instant>,
    ) -> Self {
        Self {
            url,
            api_key,
            agent,
            deadline,
            message_tree_next: RefCell::new(None),
            tx_nullifiers: RefCell::new(HashMap::new()),
        }
    }

    pub fn block_number(&self) -> u64 {
        self.rpc("node_getBlockNumber", json!([])).as_u64().unwrap()
    }

    /// The logs under each tag in blocks `[from, to]`, one list per tag, in order.
    pub fn logs_by_tags(&self, tags: &[String], from: u64, to: u64) -> Vec<Vec<Log>> {
        if tags.is_empty() || from > to {
            return (0..tags.len()).map(|_| Vec::new()).collect();
        }
        let to_exclusive = to.checked_add(1).expect("block overflow");
        tags.chunks(MAX_TAGS_PER_CALL)
            .flat_map(|c| {
                let q = json!({ "tags": c, "fromBlock": from, "toBlock": to_exclusive });
                let result = self.rpc("node_getPrivateLogsByTags", json!([q]));
                let arr = result
                    .as_array()
                    .expect("node_getPrivateLogsByTags: array");
                assert_eq!(
                    arr.len(),
                    c.len(),
                    "node_getPrivateLogsByTags: mismatched length"
                );
                arr.iter().map(parse_logs).collect::<Vec<_>>()
            })
            .collect()
    }

    /// Whether `tx_hash`'s on-chain tx effect contains the siloed nullifier `commitment`.
    /// Cached per tx so multiple events in one tx make one RPC call.
    pub fn has_nullifier(&self, tx_hash: &str, commitment: Fr) -> bool {
        if let Some(nullifiers) = self.tx_nullifiers.borrow().get(tx_hash) {
            return nullifiers.contains(&commitment);
        }
        let effect = self.rpc("node_getTxEffect", json!([tx_hash]));
        let nullifiers: Vec<Fr> = effect["data"]["nullifiers"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(fr_hex))
                    .collect()
            })
            .unwrap_or_default();
        let found = nullifiers.contains(&commitment);
        self.tx_nullifiers
            .borrow_mut()
            .insert(tx_hash.to_string(), nullifiers);
        found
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
        let next_leaf = self.latest_message_tree_next();
        as_u64(&index) < next_leaf
    }

    fn latest_message_tree_next(&self) -> u64 {
        if let Some(n) = *self.message_tree_next.borrow() {
            return n;
        }
        let block = self.rpc("node_getBlockData", json!(["latest"]));
        if block.is_null() {
            return 0;
        }
        let tree = &block["header"]["state"]["l1ToL2MessageTree"];
        let n = as_u64(&tree["nextAvailableLeafIndex"]);
        *self.message_tree_next.borrow_mut() = Some(n);
        n
    }

    /// The block that holds `tx_hash`.
    pub fn tx_block(&self, tx_hash: &str) -> Value {
        self.rpc("node_getTxEffect", json!([tx_hash]))["l2BlockNumber"].clone()
    }

    fn rpc(&self, method: &str, params: Value) -> Value {
        send_with(
            &self.agent,
            self.deadline,
            self.url,
            self.api_key,
            method,
            params,
        )
    }
}

/// One JSON-RPC call using a shared agent and optional deadline. Panics with sanitized messages
/// (never echoing the request URL or API keys) on transport or RPC errors.
pub fn send_with(
    agent: &ureq::Agent,
    deadline: Option<Instant>,
    url: &str,
    api_key: Option<&str>,
    method: &str,
    params: Value,
) -> Value {
    let timeout = match deadline {
        Some(limit) => {
            let remaining = limit.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                panic!("{method}: deadline exceeded");
            }
            remaining.min(PER_CALL_TIMEOUT)
        }
        None => PER_CALL_TIMEOUT,
    };
    let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
    let mut req = agent
        .post(url)
        .timeout(timeout)
        .set("content-type", "application/json");
    if let Some(key) = api_key {
        req = req.set("x-api-key", key);
    }
    let resp = match req.send_string(&body.to_string()) {
        Ok(resp) => resp,
        Err(ureq::Error::Status(code, _)) => panic!("{method}: http {code}"),
        Err(ureq::Error::Transport(t)) => panic!("{method}: transport {:?}", t.kind()),
    };
    let text = resp
        .into_string()
        .unwrap_or_else(|_| panic!("{method}: response read failed"));
    let resp: Value =
        serde_json::from_str(&text).unwrap_or_else(|_| panic!("{method}: invalid json"));
    if let Some(e) = resp.get("error").filter(|v| !v.is_null()) {
        let code = e.get("code").and_then(Value::as_i64).unwrap_or(0);
        let msg = e.get("message").and_then(Value::as_str).unwrap_or("error");
        panic!("{method}: rpc error {code} ({msg})");
    }
    resp["result"].clone()
}

/// A number the node sends as a JSON number or a decimal or hex string.
fn as_u64(v: &Value) -> u64 {
    match v {
        Value::Number(n) => n.as_u64().unwrap(),
        Value::String(s) if s.starts_with("0x") => u64::from_str_radix(&s[2..], 16).unwrap(),
        Value::String(s) => s.parse().unwrap(),
        _ => panic!("not a number"),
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

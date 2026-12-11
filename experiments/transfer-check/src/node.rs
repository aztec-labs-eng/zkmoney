//! The Aztec node's JSON-RPC calls the check makes.

use serde_json::{json, Value};

use crate::field::{fr_hex, Fr};

/// The node takes at most this many tags a call (`MAX_RPC_LEN`).
const MAX_TAGS_PER_CALL: usize = 100;

pub struct Node<'a> {
    pub url: &'a str,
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

    /// The block that holds `tx_hash`.
    pub fn tx_block(&self, tx_hash: &str) -> Value {
        self.rpc("node_getTxEffect", json!([tx_hash]))["l2BlockNumber"].clone()
    }

    fn rpc(&self, method: &str, params: Value) -> Value {
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
        let resp = ureq::post(self.url)
            .set("content-type", "application/json")
            .send_string(&body.to_string())
            .expect("rpc");
        let resp: Value = serde_json::from_str(&resp.into_string().unwrap()).expect("json");
        if let Some(e) = resp.get("error") {
            panic!("{method}: {e}");
        }
        resp["result"].clone()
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

//! The check bundle the recipient's PXE exports while the app is open.

use serde_json::Value;

use crate::field::{fr_hex, scalar_hex, Fr, GScalar};

/// Tags scanned per handshake found by its announcement, from index 0.
const DEFAULT_WINDOW: u64 = 20;

pub struct Bundle {
    pub node_url: String,
    pub token: Fr,
    pub transfer_selector: Fr,
    pub recipient: Fr,
    pub address_secret: GScalar,
    /// The first block the PXE has not seen.
    pub from_block: u64,
    pub window: u64,
    /// The next tags of each sender the PXE knows, with their indexes.
    pub tags: Vec<(String, Value)>,
}

impl Bundle {
    pub fn read(path: &str) -> Self {
        let b: Value = serde_json::from_slice(&std::fs::read(path).expect("bundle")).unwrap();
        let str_of = |k: &str| b[k].as_str().unwrap_or_else(|| panic!("bundle.{k}"));
        Self {
            node_url: str_of("nodeUrl").to_string(),
            token: fr_hex(str_of("tokenAddress")),
            transfer_selector: fr_hex(str_of("transferEventSelector")),
            recipient: fr_hex(str_of("recipient")),
            address_secret: scalar_hex(str_of("addressSecret")),
            from_block: b["fromBlock"].as_u64().unwrap_or(1),
            window: b["window"].as_u64().unwrap_or(DEFAULT_WINDOW),
            tags: b["tags"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| {
                    (
                        t["tag"].as_str().unwrap().to_lowercase(),
                        t["index"].clone(),
                    )
                })
                .collect(),
        }
    }
}

//! The check bundle the recipient's PXE exports while the app is open.

use serde_json::Value;

use crate::field::{fr_hex, scalar_hex, Fr, GScalar};
use crate::withdrawal::Pending;

/// Tags read per sender from its next index. A payment uses two, one for its note and one for
/// its `Transfer` event, so this covers 10 payments.
pub const DEFAULT_WINDOW: u64 = 20;

pub struct Bundle {
    pub node_url: String,
    pub node_api_key: Option<String>,
    pub token: Fr,
    pub transfer_selector: Fr,
    pub sipa_selector: Fr,
    pub recipient: Fr,
    pub address_secret: GScalar,
    /// The first block the PXE has not seen.
    pub from_block: u64,
    pub window: u64,
    /// The next tags of each sender the PXE knows, with their indexes.
    pub tags: Vec<(String, Value)>,
    pub l1_url: String,
    /// The first L1 block not yet checked.
    pub l1_from_block: u64,
    /// The portals whose deposits and releases to read.
    pub portals: Vec<String>,
    /// Recipient commitments of the SIPAs the app knows, as 32-byte hex.
    pub sipa_commitments: Vec<String>,
    /// L1→L2 message keys of swept deposits not yet claimable.
    pub pending_messages: Vec<String>,
    pub withdrawals: Vec<Pending>,
}

impl Bundle {
    pub fn read(path: &str) -> Self {
        let b: Value = serde_json::from_slice(&std::fs::read(path).expect("bundle")).unwrap();
        let str_of = |k: &str| b[k].as_str().unwrap_or_else(|| panic!("bundle.{k}"));
        let strings = |k: &str| -> Vec<String> {
            b[k].as_array()
                .map(|a| {
                    a.iter()
                        .map(|s| s.as_str().unwrap().to_lowercase())
                        .collect()
                })
                .unwrap_or_default()
        };
        Self {
            node_url: str_of("nodeUrl").to_string(),
            node_api_key: b["nodeApiKey"].as_str().map(str::to_string),
            token: fr_hex(str_of("tokenAddress")),
            transfer_selector: fr_hex(str_of("transferEventSelector")),
            sipa_selector: fr_hex(str_of("sipaEventSelector")),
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
            l1_url: str_of("l1Url").to_string(),
            l1_from_block: b["l1FromBlock"].as_u64().unwrap_or(0),
            portals: strings("portals"),
            sipa_commitments: strings("sipaCommitments"),
            pending_messages: strings("pendingMessageKeys"),
            withdrawals: b["withdrawals"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|w| Pending {
                            id: w["withdrawalId"].as_str().unwrap().to_lowercase(),
                            l2_block: w["l2Block"].as_u64().unwrap(),
                            recipient: w["recipient"].as_str().unwrap().to_lowercase(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
        }
    }
}

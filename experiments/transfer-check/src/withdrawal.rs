//! Pending withdrawals: proven on L2, then released on L1 to their recipient.
//!
//! Each needs one shared read per step, however many are pending: the node's proven block, then
//! the portal's releases of any of their ids.

use ark_ff::PrimeField;
use serde_json::{json, Value};

use crate::field::fr_hex;
use crate::l1::{address_topic, L1Log, L1};

/// `keccak256("WithdrawalOrRefund(uint8,bytes32,address,uint256)")`: `OxidePortal.WithdrawalOrRefund`.
const RELEASE_TOPIC: &str = "0x0ef2e2e9f18042ca214d1bee833209f28326ffa8f4a6b0dc92172caf71bc5433";
/// `IExecutor.Flow.Withdrawal`, as the release's first indexed topic.
const WITHDRAWAL_FLOW_TOPIC: &str =
    "0x0000000000000000000000000000000000000000000000000000000000000000";
/// `keccak256("Transfer(address,address,uint256)")`: ERC-20 `Transfer`.
const ERC20_TRANSFER_TOPIC: &str =
    "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/// A withdrawal the app saw mined.
pub struct Pending {
    pub id: String,
    pub l2_block: u64,
    pub recipient: String,
}

/// The portals' releases of any of `ids` in L1 blocks `[from, to]`.
pub fn releases(l1: &L1, portals: &[String], ids: &[String], from: u64, to: u64) -> Vec<L1Log> {
    if ids.is_empty() {
        return vec![];
    }
    l1.logs(
        portals,
        json!([RELEASE_TOPIC, WITHDRAWAL_FLOW_TOPIC, ids]),
        from,
        to,
    )
}

/// Each withdrawal's state: whether its burn is proven, and its release in L1 blocks `[from, to]`
/// with what the recipient received in that tx.
pub fn check(
    l1: &L1,
    portals: &[String],
    pending: &[Pending],
    proven: u64,
    from: u64,
    to: u64,
) -> Vec<Value> {
    let ids: Vec<String> = pending.iter().map(|w| w.id.clone()).collect();
    let releases = releases(l1, portals, &ids, from, to);
    pending
        .iter()
        .map(|w| {
            let mut out = json!({ "withdrawalId": w.id, "proven": w.l2_block <= proven });
            if let Some(release) = releases.iter().find(|r| r.topics[2] == w.id) {
                let to_recipient = address_topic(&w.recipient);
                let received = l1
                    .receipt_logs(&release.tx_hash)
                    .iter()
                    .filter(|l| {
                        l.topics.len() == 3
                            && l.topics[0] == ERC20_TRANSFER_TOPIC
                            && l.topics[2] == to_recipient
                    })
                    .map(|l| {
                        fr_hex(&l.words[0])
                            .into_bigint()
                            .to_string()
                            .parse::<u128>()
                            .unwrap()
                    })
                    .sum::<u128>();
                out["releaseTxHash"] = json!(release.tx_hash);
                out["releaseBlock"] = json!(release.block);
                out["received"] = json!(received.to_string());
            }
            out
        })
        .collect()
}

//! The daily digest: how many payments reached and left the account in the last day, and what
//! Savings earned in it, from the check bundle's `digest` part and the vaults' prices on L1.

use std::panic::{catch_unwind, AssertUnwindSafe};

use serde_json::{json, Value};

use crate::format::dollars;
use crate::l1::{hex_u128, L1};

/// A day in ms: the digest's window, and how long the bundle keeps a payment for it.
pub(crate) const DAY_MS: u64 = 86_400_000;
/// An L1 block's time, in ms.
const BLOCK_MS: u64 = 12_000;
/// About a day of L1 blocks.
const DAY_BLOCKS: u64 = DAY_MS / BLOCK_MS;
/// How far behind the head the later price is read, so a node a block or two behind answers.
const HEAD_LAG: u64 = 2;
/// The decimals Savings is summed in, as `DEFAULT_DECIMALS` in `@obsidion/core`.
const SUM_DECIMALS: u32 = 18;
/// Half a cent at `SUM_DECIMALS`: less rounds to $0.00, so the digest leaves Savings out.
const HALF_CENT: u128 = 5 * 10u128.pow(SUM_DECIMALS - 3);
/// The selector of ERC-4626 `convertToAssets(uint256)`.
const CONVERT_TO_ASSETS: &str = "07a2d13a";

pub(crate) trait SharePrices {
    fn head(&self) -> u64;
    /// What `unit` shares of `vault` redeem for at `block`, in the vault asset's base units.
    fn share_price(&self, vault: &str, unit: u128, block: u64) -> Option<u128>;
}

impl SharePrices for L1<'_> {
    fn head(&self) -> u64 {
        self.block_number()
    }

    fn share_price(&self, vault: &str, unit: u128, block: u64) -> Option<u128> {
        // Asks the price of one whole share, so the node never learns the amount held.
        hex_u128(&self.call(vault, &format!("0x{CONVERT_TO_ASSETS}{unit:064x}"), block))
    }
}

/// The digest's notification for the payments after `since_ms`, at most a day before `now_ms`,
/// and what Savings earned over the L1 blocks of that time: `{ title, description }`, or `{}`
/// when no payment moved and Savings earned less than a cent. A digest that ran late leaves the
/// next one only what came after it.
pub(crate) fn digest_with(
    b: &Value,
    since_ms: u64,
    now_ms: u64,
    prices: Option<&dyn SharePrices>,
) -> Value {
    let d = &b["digest"];
    let since = since_ms.max(now_ms.saturating_sub(DAY_MS));
    let (mut received, mut sent) = (0u64, 0u64);
    for a in d["activity"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        if !a["ts"]
            .as_u64()
            .is_some_and(|ts| ts > since && ts <= now_ms)
        {
            continue;
        }
        match a["direction"].as_str() {
            Some("in") => received += 1,
            Some("out") => sent += 1,
            _ => {}
        }
    }
    let span = (now_ms.saturating_sub(since) / BLOCK_MS).min(DAY_BLOCKS);
    let earned = prices.map_or(0, |p| earned(d, p, span));
    let words = &d["words"];
    let fill = |key: &str, from: &str, to: &str| {
        words[key]
            .as_str()
            .unwrap_or_else(|| panic!("bundle.digest.words.{key}"))
            .replace(from, to)
    };
    let mut parts = vec![];
    if received > 0 {
        parts.push(fill("received", "{count}", &received.to_string()));
    }
    if sent > 0 {
        parts.push(fill("sent", "{count}", &sent.to_string()));
    }
    if earned >= HALF_CENT {
        parts.push(fill("earned", "{amount}", &dollars(earned, SUM_DECIMALS)));
    }
    if parts.is_empty() {
        return json!({});
    }
    json!({ "title": words["title"], "description": parts.join(" · ") })
}

/// What the shares in `digest.savings` earned over the last `span` blocks, at `SUM_DECIMALS`. A
/// vault whose price can't be read adds nothing, and the payments still report when L1 fails.
fn earned(d: &Value, prices: &dyn SharePrices, span: u64) -> u128 {
    let lines = d["savings"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if lines.is_empty() {
        return 0;
    }
    let Ok(head) = catch_unwind(AssertUnwindSafe(|| prices.head())) else {
        return 0;
    };
    let head = head.saturating_sub(HEAD_LAG);
    let then = head.saturating_sub(span);
    let line_earned = |line: &Value| -> Option<u128> {
        let vault = line["vault"].as_str()?;
        let shares = line["shares"].as_str()?.parse::<u128>().ok()?;
        let unit = 10u128.checked_pow(line["shareDecimals"].as_u64()? as u32)?;
        let asset_decimals = line["assetDecimals"].as_u64()? as u32;
        let now = prices.share_price(vault, unit, head)?;
        let before = prices.share_price(vault, unit, then)?;
        let rise = now.saturating_sub(before);
        // shares × rise / unit, split so the product stays inside u128.
        let assets = (shares / unit)
            .checked_mul(rise)?
            .checked_add((shares % unit).checked_mul(rise)? / unit)?;
        rescale(assets, asset_decimals)
    };
    lines
        .iter()
        .filter_map(|line| {
            catch_unwind(AssertUnwindSafe(|| line_earned(line)))
                .ok()
                .flatten()
        })
        .fold(0u128, u128::saturating_add)
}

fn rescale(amount: u128, decimals: u32) -> Option<u128> {
    if decimals <= SUM_DECIMALS {
        amount.checked_mul(10u128.checked_pow(SUM_DECIMALS - decimals)?)
    } else {
        Some(amount / 10u128.checked_pow(decimals - SUM_DECIMALS)?)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    struct Prices(HashMap<(String, u64), u128>);

    impl SharePrices for Prices {
        fn head(&self) -> u64 {
            10_000 + HEAD_LAG
        }

        fn share_price(&self, vault: &str, _unit: u128, block: u64) -> Option<u128> {
            // As `L1::call` does when the node fails.
            assert!(vault != "0xdown", "eth_call: http 503");
            self.0.get(&(vault.to_string(), block)).copied()
        }
    }

    fn bundle(activity: Value, savings: Value) -> Value {
        json!({ "digest": {
            "activity": activity,
            "savings": savings,
            "words": { "title": "T", "received": "in {count}", "sent": "out {count}", "earned": "+{amount}" },
        }})
    }

    #[test]
    fn counts_the_last_day_and_sums_savings_across_decimals() {
        let now = 10 * DAY_MS;
        let activity = json!([
            { "ts": now - DAY_MS, "direction": "in" }, // a day old: out of the window
            { "ts": now - DAY_MS + 1, "direction": "in" },
            { "ts": now, "direction": "in" },
            { "ts": now + 1, "direction": "out" }, // a phone clock behind the export's
            { "ts": now - 5, "direction": "out" },
        ]);
        let savings = json!([
            // 1,000 shares at 18 decimals, each up 0.0001 of an 18-decimal asset: 0.1.
            { "vault": "0xa", "shares": "1000000000000000000000", "shareDecimals": 18, "assetDecimals": 18 },
            // 3,000,000 shares, up 0.00001 each of a 6-decimal asset: 30. Its product needs the split.
            { "vault": "0xb", "shares": "3000000000000000000000000", "shareDecimals": 18, "assetDecimals": 6 },
            // Its price failed to read: it adds nothing.
            { "vault": "0xc", "shares": "5", "shareDecimals": 0, "assetDecimals": 18 },
            // Its node failed: it adds nothing, and the rest still report.
            { "vault": "0xdown", "shares": "5", "shareDecimals": 0, "assetDecimals": 18 },
        ]);
        let prices = Prices(HashMap::from([
            (
                ("0xa".into(), 10_000 - DAY_BLOCKS),
                1_000_000_000_000_000_000,
            ),
            (("0xa".into(), 10_000), 1_000_100_000_000_000_000),
            (("0xb".into(), 10_000 - DAY_BLOCKS), 1_000_000),
            (("0xb".into(), 10_000 - DAY_BLOCKS / 2), 1_000_005),
            (("0xb".into(), 10_000), 1_000_010),
            (("0xc".into(), 10_000), 2),
        ]));
        let b = bundle(activity, savings);
        let out = digest_with(&b, 0, now, Some(&prices));
        assert_eq!(
            out,
            json!({ "title": "T", "description": "in 2 · out 1 · +$30.10" })
        );
        // The last digest ran 2 ms ago: it counted the rest.
        let late = digest_with(&b, now - 2, now, None);
        assert_eq!(late, json!({ "title": "T", "description": "in 1" }));
        // The last digest ran half a day ago: Savings earned over half a day's blocks.
        let half = digest_with(&b, now - DAY_MS / 2, now, Some(&prices));
        assert_eq!(
            half,
            json!({ "title": "T", "description": "in 1 · out 1 · +$15" })
        );
    }

    #[test]
    fn says_nothing_on_a_quiet_day() {
        let savings =
            json!([{ "vault": "0xa", "shares": "1", "shareDecimals": 18, "assetDecimals": 18 }]);
        let prices = Prices(HashMap::from([
            (("0xa".into(), 10_000 - DAY_BLOCKS), 1),
            (("0xa".into(), 10_000), 2),
        ]));
        assert_eq!(
            digest_with(&bundle(json!([]), savings), 0, DAY_MS, Some(&prices)),
            json!({})
        );
        assert_eq!(digest_with(&json!({}), 0, DAY_MS, None), json!({}));
    }
}

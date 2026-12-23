//! The check's modules as a library, and the UniFFI entry point (`check_transfers`) the Android
//! and iOS apps call. The CLI (main.rs) also reports the steps before each ends.

pub mod bundle;
mod check;
pub mod decrypt;
mod digest;
pub mod event;
pub mod field;
mod format;
pub mod handshake;
pub mod l1;
pub mod node;
pub mod poseidon2;
pub mod sipa;
pub mod tags;
pub mod transfer;
pub mod withdrawal;

use std::panic::{catch_unwind, AssertUnwindSafe};

uniffi::setup_scaffolding!();

#[derive(Debug, uniffi::Error)]
pub enum CheckError {
    Failed { reason: String },
}

impl std::fmt::Display for CheckError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let CheckError::Failed { reason } = self;
        f.write_str(reason)
    }
}

/// Finds what reached the account with the app's check bundle, and moves the bundle past it.
/// Returns `{ events, bundle, l1Error? }`:
/// - `events`, each with its `kind`, an `id` that names it across runs, and the `title` and
///   `description` the bell shows for it:
///   - `transfer`: each authenticated incoming `Transfer` to the bundle's `recipient` in blocks
///     `fromBlock` to the node's tip. Its id is `<txHash>:<tagIndex>`.
///   - `deposit`: each deposit in `pendingDeposits`, and each portal `Deposit` to one of the
///     account's deposit addresses in L1 blocks `l1FromBlock` to the L1 tip, once the L2 can claim
///     it. Its id is the L1→L2 message key.
///   - `withdrawal`: each pending withdrawal the portals released in those L1 blocks, with the
///     words the page wrote for it. Its id is the withdrawal id.
/// - `bundle`: the same bundle with `fromBlock` past the tip, each sender's `next` index past its
///   last log, and each newly handshaked sender that delivered an authenticated transfer added.
///   `l1FromBlock` moves past the L1 tip, `pendingDeposits` holds each deposit the L2 cannot claim
///   yet, and released withdrawals are pruned from `withdrawals`.
/// - `l1Error`: why the L1 checks failed. The transfers still report, and `l1FromBlock` stays.
///
/// The L1 checks run only when the bundle has `l1Url`. The check reads the next `DEFAULT_WINDOW`
/// tags of each sender. Errors return `Err(CheckError::Failed { reason })`.
#[uniffi::export]
pub fn check_transfers(bundle_json: String) -> Result<String, CheckError> {
    catch_unwind(AssertUnwindSafe(|| check::run(&bundle_json)))
        .map_err(|e| CheckError::Failed { reason: check::panic_text(e) })
}

/// The daily digest of the app's check bundle at `now_ms`, ms since 1970: `{ title, description }`
/// with how many payments in and out the bundle's `digest.activity` holds since `since_ms`, the
/// last digest, or at most a day back, and what the shares in `digest.savings` earned over the
/// last day's L1 blocks; or `{}` when there is nothing to tell. Without `l1Url` it counts payments
/// only. Errors return `Err(CheckError::Failed { reason })`.
#[uniffi::export]
pub fn daily_digest(bundle_json: String, since_ms: u64, now_ms: u64) -> Result<String, CheckError> {
    catch_unwind(AssertUnwindSafe(|| {
        let b: serde_json::Value = serde_json::from_str(&bundle_json).expect("bundle json");
        let url = b["l1Url"].as_str().filter(|s| !s.is_empty());
        // The check's budget, so a slow L1 can't hold the job past its window.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(22);
        let l1 = url.map(|u| l1::L1::with_agent(u, node::make_agent(), Some(deadline)));
        digest::digest_with(
            &b,
            since_ms,
            now_ms,
            l1.as_ref().map(|c| c as &dyn digest::SharePrices),
        )
        .to_string()
    }))
    .map_err(|e| CheckError::Failed { reason: check::panic_text(e) })
}

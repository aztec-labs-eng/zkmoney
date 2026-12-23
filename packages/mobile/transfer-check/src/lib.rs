//! The check's modules as a library, and the UniFFI entry point (`check_transfers`) the Android
//! and iOS apps call. The CLI (main.rs) also reports the steps before each ends.

pub mod bundle;
mod check;
pub mod decrypt;
pub mod event;
pub mod field;
mod format;
pub mod handshake;
pub mod l1;
pub mod node;
pub mod poseidon2;
mod requests;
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
/// Returns `{ events, bundle, l1Error?, requestsError? }`:
/// - `events`, each with its `kind`, an `id` that names it across runs, and the `title` and
///   `description` the bell shows for it:
///   - `transfer`: each authenticated incoming `Transfer` to the bundle's `recipient` in blocks
///     `fromBlock` to the node's tip. Its id is `<txHash>:<tagIndex>`.
///   - `request`: each payment request or split share for the account's token that one of
///     `requests.contacts` posted in those blocks. Its id is the request's.
///   - `requestDeclined`: each open request in `requests.declines` whose payer declined it. Its id is
///     `request-declined:<request id>`.
///   - `claimedPaid`: each open request, request link or split share in `requests.claims` whose payer
///     reports that they paid another way. Its id is `claimed-paid:<request id>`.
///   - `deposit`: each deposit in `pendingDeposits`, and each portal `Deposit` to one of the
///     account's deposit addresses in L1 blocks `l1FromBlock` to the L1 tip, once the L2 can claim
///     it. Its id is the L1→L2 message key.
///   - `withdrawal`: each pending withdrawal the portals released in those L1 blocks, with the
///     words the page wrote for it. Its id is the withdrawal id.
/// - `bundle`: the same bundle with `fromBlock` past the tip, each sender's `next` index past its
///   last log, each contact's `next` past its last post, and each newly handshaked sender that delivered an authenticated transfer added.
///   `l1FromBlock` moves past the L1 tip, `pendingDeposits` holds each deposit the L2 cannot claim
///   yet, and released withdrawals are pruned from `withdrawals`. Answered requests leave
///   `requests.declines` and `requests.claims`, and `requests.shares` holds each split share whose
///   split has no readable record yet.
/// - `l1Error`: why the L1 checks failed. The transfers still report, and `l1FromBlock` stays.
/// - `requestsError`: why the requests, the split shares or the reports failed. The rest still
///   reports, and what failed stays in `requests`.
///
/// The L1 checks run only when the bundle has `l1Url`. The check reads the next `DEFAULT_WINDOW`
/// tags of each sender. Errors return `Err(CheckError::Failed { reason })`.
#[uniffi::export]
pub fn check_transfers(bundle_json: String) -> Result<String, CheckError> {
    catch_unwind(AssertUnwindSafe(|| check::run(&bundle_json)))
        .map_err(|e| CheckError::Failed { reason: check::panic_text(e) })
}

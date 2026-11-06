//! The pot's pure rules: what a well-formed config and proposal are, how many approvals run one,
//! and what a member's shares refund. The contract applies them; `@obsidion/core` and the sdk
//! mirror the separators, hashes and refund, pinned by the vectors in the tests.

pub mod approvals;
pub mod config;
pub mod notes;
pub mod proposal;
pub mod shares;

/// The creator plus one member per invite. An event holds at most 10 fields, so one `Invites`
/// event carries every invite.
pub global MAX_MEMBERS: u32 = 11;
pub global MAX_INVITES: u32 = MAX_MEMBERS - 1;
pub global MAX_PAYMENTS: u32 = 2;

/// "POTI", "POTL", "POTP". `@obsidion/core/constants` pins the same values.
pub global DOM_SEP__POT_INVITES: u32 = 0x504f5449;
pub global DOM_SEP__POT_LINK: u32 = 0x504f544c;
pub global DOM_SEP__POT_PROPOSAL: u32 = 0x504f5450;

// TXE tests of what users do and see. `pnpm test:pot` in packages/contracts
// compiles this crate and TestToken, starts a TXE and runs them.
pub mod utils;
mod opening;
mod joining;
mod contributing;
mod approving;
mod before_quorum;
mod payments;
mod refunding;
mod closing_down;
mod sharing;
mod expiry;
mod capacity;
mod isolation;
mod delivery;

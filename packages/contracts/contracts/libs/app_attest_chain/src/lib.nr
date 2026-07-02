/// Vendored and adapted functions from zkpassport/circuits for Apple App Attest
/// certificate chain verification.
///
/// Source: https://github.com/zkpassport/circuits
/// Functions adapted for Aztec Noir v0.25.0+ compatibility.

pub mod constants;
pub mod utils;
pub mod sig_check;
pub mod tbs_pubkey;
pub mod ios;
pub mod android;
pub mod cert_chain;
pub mod public_values;

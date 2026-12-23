//! Private log tags, as stdlib `SiloedTag` and the handshake registry compute them.

use crate::field::Fr;
use crate::poseidon2::{hash, hash_with_sep};

const DOM_SEP_UNCONSTRAINED_MSG_LOG_TAG: u64 = 1485357192;
const DOM_SEP_NON_INTERACTIVE_HANDSHAKE_LOG_TAG: u64 = 4046403018;
const DOM_SEP_PRIVATE_LOG_FIRST_FIELD: u64 = 2769976252;

/// `h(PRIVATE_LOG_FIRST_FIELD, app, tag)`: the kernel silos the log tag to its contract.
pub fn siloed(app: Fr, tag: Fr) -> Fr {
    hash_with_sep(&[app, tag], DOM_SEP_PRIVATE_LOG_FIRST_FIELD)
}

/// The tag of message `index` under an unconstrained tagging secret.
pub fn message(app: Fr, secret: Fr, index: u64) -> Fr {
    siloed(
        app,
        hash_with_sep(
            &[hash(&[secret, Fr::from(index)])],
            DOM_SEP_UNCONSTRAINED_MSG_LOG_TAG,
        ),
    )
}

/// The one tag every handshake announcement to `recipient` carries.
pub fn handshake_announcement(registry: Fr, recipient: Fr) -> Fr {
    siloed(
        registry,
        hash_with_sep(&[recipient], DOM_SEP_NON_INTERACTIVE_HANDSHAKE_LOG_TAG),
    )
}

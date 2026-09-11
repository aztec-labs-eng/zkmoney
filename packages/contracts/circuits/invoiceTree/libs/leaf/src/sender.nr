//! The sender's domain, printed in the document.
//!
//! The escrow binds an invoice to the DKIM From domain, and a document forwarded or re-signed by
//! another domain would carry that domain's signature over a body naming someone else. So the whole
//! body must print the From domain after an '@', and the leaf that holds it proves it: the prover
//! points at the '@', the leaf reads the domain that follows off its own sealed window, and
//! publishes `invoice_dkim::payee_field` over it. An existence claim needs no sweep: a pointer into
//! bytes the proof already binds is enough, 3,513 gates a leaf rather than a pass over the chunk.

use invoice_claim::boundary::{HALO_BACK, HALO_FWD};
use invoice_dkim::{DOMAIN_MAX_LEN, is_domain_byte, payee_field, to_lower};

global AT: u8 = 0x40;

/// `payee_field` over the domain after the '@' at `window[at]`, lowercased, or zero when `len` is
/// zero. `owned` is one past the last owned byte. The '@' must be owned; the domain may run on into
/// the forward halo, which the neighbour's own claim binds.
pub fn sender_commit<let N: u32>(window: [u8; N], owned: u32, at: u32, len: u32) -> Field {
    std::static_assert(HALO_FWD > DOMAIN_MAX_LEN, "the forward halo holds a whole domain");
    let named = len != 0;
    assert(!named | (len <= DOMAIN_MAX_LEN), "sender domain is longer than DOMAIN_MAX_LEN");
    assert(!named | ((at >= HALO_BACK) & (at < owned)), "sender '@' is not an owned byte");
    // Every read below is at a valid index whether or not a sender is named.
    let base = if named { at } else { 0 };
    assert(!named | (window[base] == AT), "sender does not start at '@'");

    let mut bytes: [u8; DOMAIN_MAX_LEN] = [0; DOMAIN_MAX_LEN];
    for i in 0..DOMAIN_MAX_LEN {
        let byte = to_lower(window[base + 1 + i]);
        if i < len {
            assert(is_domain_byte(byte), "sender domain holds a byte no domain may hold");
            bytes[i] = byte;
        }
    }
    // The byte after the domain ends it, so a pointer cannot cut a longer name short.
    let after = to_lower(window[base + 1 + len]);
    assert(!named | !is_domain_byte(after), "sender domain does not end where the pointer says");

    if named {
        payee_field(BoundedVec::from_parts(bytes, len))
    } else {
        0
    }
}

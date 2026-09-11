//! The sender pointer: what it publishes, and every way a pointer could claim a domain the bytes
//! do not print.

use crate::sender::sender_commit;
use invoice_claim::boundary::{HALO_BACK, LEAF_WINDOW};
use invoice_dkim::payee_field;

global TEXT_LEN: u32 = 26;
/// The '@' of "billing@Nordwind.example", which starts at the chunk's first byte.
global AT: u32 = HALO_BACK + 7;
global OWNED: u32 = HALO_BACK + 100;

fn window() -> [u8; LEAF_WINDOW] {
    let mut w = [0x20; LEAF_WINDOW];
    let text: [u8; TEXT_LEN] = "billing@Nordwind.example\r\n".as_bytes();
    for i in 0..TEXT_LEN {
        w[HALO_BACK + i] = text[i];
    }
    w
}

fn nordwind() -> Field {
    payee_field(BoundedVec::from_array("nordwind.example".as_bytes()))
}

/// Lowercased, so a printed "Nordwind.example" is the From domain "nordwind.example".
#[test]
fn names_the_domain_after_the_at() {
    assert_eq(sender_commit(window(), OWNED, AT, 16), nordwind());
}

#[test]
fn a_zero_length_names_no_sender() {
    assert_eq(sender_commit(window(), OWNED, 0, 0), 0);
}

#[test(should_fail_with = "sender does not start at '@'")]
fn a_pointer_off_the_at_is_refused() {
    let _ = sender_commit(window(), OWNED, AT + 1, 15);
}

/// "nordwind" is followed by '.', so a shorter length would name a domain the bytes do not end.
#[test(should_fail_with = "sender domain does not end where the pointer says")]
fn a_domain_cut_short_is_refused() {
    let _ = sender_commit(window(), OWNED, AT, 8);
}

/// A capital after the domain is a domain byte once lowered, so it cannot end the name either.
#[test(should_fail_with = "sender domain does not end where the pointer says")]
fn a_domain_cut_before_a_capital_is_refused() {
    let mut w = window();
    w[AT + 17] = 0x58;
    let _ = sender_commit(w, OWNED, AT, 16);
}

#[test(should_fail_with = "sender domain holds a byte no domain may hold")]
fn a_domain_run_past_its_end_is_refused() {
    let _ = sender_commit(window(), OWNED, AT, 17);
}

#[test(should_fail_with = "sender '@' is not an owned byte")]
fn an_at_past_the_owned_bytes_is_refused() {
    let _ = sender_commit(window(), AT, AT, 16);
}

#[test(should_fail_with = "sender '@' is not an owned byte")]
fn an_at_in_the_back_halo_is_refused() {
    let mut w = window();
    w[HALO_BACK - 1] = 0x40;
    let _ = sender_commit(w, OWNED, HALO_BACK - 1, 1);
}

//! Witnesses the circuit has to refuse.
//!
//! Each is a real vector with one field moved, which is the shape of every attack: the compressed
//! bytes are signed, so a prover who wants a different plaintext has to lie about what they say.
//!
//! Most land on the same assertion, and that is the point. The token stream is checked field by
//! field against bits nobody can move, so almost any lie shows up as bits that are not there.

use crate::verify;
use super::vectors::{dynamic_invoice_text, flushed_pair, one_literal, stored_block};

#[test(should_fail_with = "plaintext byte is not what the token says")]
fn a_changed_plaintext_byte() {
    let mut w = dynamic_invoice_text();
    w.p[9] += 1;
    verify(w);
}

#[test(should_fail_with = "tokens do not cover the plaintext exactly")]
fn a_short_plaintext() {
    let mut w = dynamic_invoice_text();
    w.p_len -= 1;
    verify(w);
}

#[test(should_fail_with = "block token counts do not sum to the token count")]
fn a_block_that_undercounts_its_tokens() {
    let mut w = dynamic_invoice_text();
    w.blocks[0].token_count -= 1;
    verify(w);
}

#[test(should_fail_with = "the stream does not end in its last byte")]
fn a_stream_claimed_longer_than_it_is() {
    let mut w = dynamic_invoice_text();
    w.end_byte += 1;
    verify(w);
}

#[test(should_fail_with = "stored LEN and NLEN disagree")]
fn a_stored_block_whose_length_is_not_complemented() {
    let mut w = stored_block();
    w.c[3] += 1;
    verify(w);
}

#[test(should_fail_with = "BFINAL does not mark the last block")]
fn a_stream_that_stops_before_its_final_block() {
    let mut w = flushed_pair();
    w.n_blocks = 2;
    verify(w);
}

#[test(should_fail_with = "reserved block type")]
fn a_reserved_block_type() {
    let mut w = stored_block();
    w.c[0] = 7;
    verify(w);
}

#[test(should_fail_with = "pad bits after the last block are not zero")]
fn pad_bits_that_are_not_zero() {
    let mut w = one_literal();
    w.c[2] = 4;
    verify(w);
}

/// The token stream is not the prover's to choose: a prefix code leaves one reading of the bits.
#[test(should_fail_with = "field is not the stream's bits")]
fn a_swapped_token_symbol() {
    let mut w = dynamic_invoice_text();
    w.tok_sym[2] += 1;
    verify(w);
}

/// Nor is the header's own code-length stream, which is checked the same way one alphabet down.
#[test(should_fail_with = "field is not the stream's bits")]
fn a_tampered_code_length_symbol() {
    let mut w = dynamic_invoice_text();
    w.blocks[0].cl_sym[3] += 1;
    verify(w);
}

/// A token read with another block's tables reads the wrong code, whatever the tables hold.
#[test(should_fail_with = "field is not the stream's bits")]
fn a_token_attributed_to_the_wrong_block() {
    let mut w = flushed_pair();
    w.tok_block[0] = 2;
    verify(w);
}

/// Moving the end-of-block moves where its code has to be, and the code is checked to be there.
#[test(should_fail_with = "field is not the stream's bits")]
fn an_end_of_block_moved_off_its_code() {
    let mut w = dynamic_invoice_text();
    w.blocks[0].eob_bit += 1;
    verify(w);
}

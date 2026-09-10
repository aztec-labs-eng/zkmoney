//! The base64 leaf's alphabet, and the claim that skipping the sweep over it changes no verdict.
//!
//! `invoice_claim::boundary` argues that claim from the shapes the scanners match. These tests check
//! it against the scanners THEMSELVES: a window of admitted bytes, salted with every sequence that
//! gets a scanner interested, is handed to the real `sweep_chunk` and the real
//! `invoice_destination::scan`, and both must come back empty. If either ever finds something, the
//! argument is wrong and the leaf is unsound, and no amount of reading the regex would have said so.

use crate::base64::admitted;
use crate::sweep::sweep_chunk;
use invoice_claim::{boundary::{HALO_BACK, LEAF_WINDOW}, CHUNK_BYTES, MAX_CHUNK_LABELS};
use invoice_destination::{DEST_NONE, pack as pack_dest, scan::scan as scan_destination};

/// The sixty-six admitted values, spelled out rather than derived, so this is an independent
/// statement of the alphabet and not a restatement of `admitted`.
fn alphabet() -> [u8; 66] {
    let mut out: [u8; 66] = [0; 66];
    for i in 0..26 {
        out[i] = 65 + i as u8;
        out[26 + i] = 97 + i as u8;
    }
    for i in 0..10 {
        out[52 + i] = 48 + i as u8;
    }
    out[62] = 43; // +
    out[63] = 47; // /
    out[64] = 13; // CR
    out[65] = 10; // LF
    out
}

#[test]
fn the_alphabet_is_exactly_sixty_six_bytes() {
    let want = alphabet();
    for c in 0..256 {
        let mut listed = false;
        for k in 0..66 {
            listed = listed | (want[k] == c as u8);
        }
        assert_eq(admitted(c as u8), listed);
    }
}

/// The bytes the whole argument turns on. Each one, admitted, would let a figure or a payout account
/// hide in a range nothing swept.
#[test]
fn every_byte_the_argument_rests_on_is_refused() {
    // A figure's decimal separator, under either grouping convention.
    assert(!admitted(46)); // .
    assert(!admitted(44)); // ,
    // `value_start`'s gap class, which introduces a payout label's value.
    assert(!admitted(32)); // space
    assert(!admitted(9)); // tab
    assert(!admitted(58)); // :
    assert(!admitted(61)); // = , and the one base64 character refused
    // The currency symbols `scan_at`'s leading form needs.
    assert(!admitted(0xa3)); // £
    assert(!admitted(0x24)); // $
    assert(!admitted(0x80)); // €
    // What a read off the end of the body returns, which is why a base64 chunk is never the last.
    assert(!admitted(0));
}

/// A window of admitted bytes carrying every sequence that makes a scanner look twice.
///
/// `1234USD` passes `sweep::could_start` — the trailing-code form needs a digit and an ISO code in
/// the window, and `USD`, `GBP` and `EUR` are all alphabet letters — so the parse really does open
/// here. `iban`, `account` and `a/c` pass `could_label` for the same reason, `a/c` because `/` is an
/// alphabet character. Both scanners are therefore doing work, and must still find nothing.
fn baited_window() -> [u8; LEAF_WINDOW] {
    let mut w: [u8; LEAF_WINDOW] = [65; LEAF_WINDOW];
    let bait =
        "x1234USDy99GBPz5EURqibanGB29NWBK60161331926819waccount12345678va/c87654321".as_bytes();
    // Spread across the owned range: at its first offset, in the middle, and hard against its last
    // byte so the reads that run into the forward halo are exercised.
    let at = [HALO_BACK, HALO_BACK + CHUNK_BYTES / 2, HALO_BACK + CHUNK_BYTES - 8];
    for s in 0..3 {
        for i in 0..bait.len() {
            let j = at[s] + i;
            if j < LEAF_WINDOW {
                w[j] = bait[i];
            }
        }
    }
    // Line breaks, the way MIME wraps an encoded payload at 76 characters.
    for k in 0..((LEAF_WINDOW - HALO_BACK) / 78) {
        w[HALO_BACK + 76 + k * 78] = 13;
        w[HALO_BACK + 77 + k * 78] = 10;
    }
    w
}

#[test]
fn the_bait_is_all_admitted() {
    let w = baited_window();
    for i in HALO_BACK..LEAF_WINDOW {
        assert(admitted(w[i]), "the fixture is not a base64 window");
    }
}

/// The load-bearing one for figures: the real sweep, over admitted bytes, finds none.
#[test]
fn a_base64_window_yields_no_candidate() {
    let (_, count) = sweep_chunk(baited_window(), 0, CHUNK_BYTES);
    assert_eq(count, 0);
}

/// The load-bearing one for the payout account. Labels DO open here; no value is ever introduced.
#[test]
fn a_base64_window_names_no_destination() {
    let dest = scan_destination::<LEAF_WINDOW, HALO_BACK, HALO_BACK + CHUNK_BYTES, MAX_CHUNK_LABELS>(
        baited_window(),
    );
    assert_eq(pack_dest(dest), pack_dest(DEST_NONE));
}

/// The two above are worthless if the fixture is simply unreadable, so this puts a separator and a
/// gap byte back and watches both scanners wake up.
#[test]
fn one_separator_and_one_colon_are_all_it_takes() {
    let mut w = baited_window();
    let figure = "1234.56".as_bytes();
    for i in 0..7 {
        w[HALO_BACK + 1000 + i] = figure[i];
    }
    w[HALO_BACK + 1007] = 32; // space
    let code = "USD".as_bytes();
    for i in 0..3 {
        w[HALO_BACK + 1008 + i] = code[i];
    }
    // `code_at` wants the code on a word boundary, and every alphabet byte is a word character.
    w[HALO_BACK + 1011] = 13;
    let (records, count) = sweep_chunk(w, 0, CHUNK_BYTES);
    assert_eq(count, 1);
    assert_eq(records[0].offset, 1000);
    assert_eq(records[0].minor, 123456);

    // `could_label` wants a non-alphabetic byte in front, and the value's run has to end somewhere.
    w[HALO_BACK + 1999] = 13;
    let label = "iban:GB29NWBK60161331926819".as_bytes();
    for i in 0..label.len() {
        w[HALO_BACK + 2000 + i] = label[i];
    }
    w[HALO_BACK + 2000 + label.len()] = 13;
    let dest =
        scan_destination::<LEAF_WINDOW, HALO_BACK, HALO_BACK + CHUNK_BYTES, MAX_CHUNK_LABELS>(w);
    assert(dest.iban != 0);
}

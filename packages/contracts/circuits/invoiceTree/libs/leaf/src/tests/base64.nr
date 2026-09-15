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
    let (_, count, _) = sweep_chunk(baited_window(), 0, CHUNK_BYTES);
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
    let (records, count, _) = sweep_chunk(w, 0, CHUNK_BYTES);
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

// ---------------------------------------------------------------------------------------------
// the decoder
// ---------------------------------------------------------------------------------------------

use crate::absorb::roll_of;
use crate::base64::{decode, HEAD_SKIP_MAX, stream_window, window_from_roll};
use invoice_commit::{decoded_commit, decoded_commit_fields, STREAM_WINDOW};

global ALPHABET: str<64> = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// A chunk holding `s`, then line feeds: admitted, and skipped rather than decoded.
fn chunk<let N: u32, let S: u32>(s: str<S>) -> [u8; N] {
    let mut out: [u8; N] = [10; N];
    let bytes = s.as_bytes();
    for i in 0..S {
        out[i] = bytes[i];
    }
    out
}

/// MIME base64 of `bytes`: wrapped at 76 with CRLF, line feeds to `N`. `B` is a multiple of three.
unconstrained fn mime<let B: u32, let N: u32>(bytes: [u8; B]) -> [u8; N] {
    let alphabet = ALPHABET.as_bytes();
    let mut out: [u8; N] = [10; N];
    let mut at = 0;
    let mut col = 0;
    for q in 0..B / 3 {
        let n =
            bytes[3 * q] as u32 * 65536 + bytes[3 * q + 1] as u32 * 256 + bytes[3 * q + 2] as u32;
        let sextets = [n / 262144, (n / 4096) % 64, (n / 64) % 64, n % 64];
        for k in 0..4 {
            out[at] = alphabet[sextets[k]];
            at += 1;
            col += 1;
            if col == 76 {
                out[at] = 13;
                out[at + 1] = 10;
                at += 2;
                col = 0;
            }
        }
    }
    out
}

/// `count` bytes of "Man", repeated.
fn man<let N: u32>(d: crate::base64::Decoded<N>, count: u32) {
    let word = "Man".as_bytes();
    assert_eq(d.count, count);
    for i in 0..count {
        assert_eq(d.bytes[i], word[i % 3] as Field);
    }
}

/// The table is RFC 4648's alphabet in its order, and its two splits are what the candidates take.
#[test]
fn the_table_is_the_alphabet_in_rfc_order() {
    let alphabet = ALPHABET.as_bytes();
    for i in 0..64 {
        // 'A' is sextet zero, so the quartet `A c A A` decodes to the two halves of c's sextet.
        let mut probe: [u8; 64] = chunk::<64, 4>("AAAA");
        probe[1] = alphabet[i];
        let out = decode(probe, 64, 0);
        assert_eq(out.bytes[0], (i / 16) as Field);
        assert_eq(out.bytes[1], ((i % 16) * 16) as Field);
        assert_eq(out.bytes[2], 0);
    }
}

#[test]
fn four_characters_are_three_bytes() {
    let d = decode(chunk::<64, 4>("TWFu"), 64, 0);
    man(d, 3);
    assert_eq(d.bytes[3], 0);
}

#[test]
fn line_breaks_are_skipped_wherever_they_fall() {
    man(decode(chunk::<64, 12>("TW\r\nFuTWFu\r\n"), 64, 0), 6);
    man(decode(chunk::<64, 10>("\r\nTWFuTWFu"), 64, 0), 6);
}

/// The byte a cut quartet's characters determine is emitted, and not claimed.
#[test]
fn a_partial_quartet_at_the_tail_is_not_claimed() {
    let d = decode(chunk::<64, 6>("TWFuTW"), 64, 0);
    man(d, 3);
    assert_eq(d.bytes[3], 77); // 'M', the byte "TW" completes
    let d = decode(chunk::<64, 7>("TWFuTWF"), 64, 0);
    assert_eq(d.count, 3);
    assert_eq(d.bytes[4], 97); // 'a'
}

#[test]
fn the_head_skip_starts_the_decode_on_a_quartet() {
    man(decode(chunk::<64, 6>("FuTWFu"), 64, 2), 3);
    man(decode(chunk::<64, 8>("Fu\r\nTWFu"), 64, 4), 3);
    man(decode(chunk::<64, 7>("u\r\nTWFu"), 64, 3), 3);
}

/// The two halves of a body cut mid-quartet: each decodes its own complete quartets, and the
/// quartet the cut split is in neither.
#[test]
fn a_split_quartet_belongs_to_neither_chunk() {
    let left = decode(chunk::<64, 6>("TWFuTW"), 64, 0);
    let right = decode(chunk::<64, 6>("FuTWFu"), 64, 2);
    man(left, 3);
    man(right, 3);
}

#[test]
fn a_dead_block_is_not_decoded() {
    let mut c: [u8; 128] = chunk::<128, 4>("TWFu");
    let more = "TWFu".as_bytes();
    for i in 0..4 {
        c[64 + i] = more[i];
    }
    man(decode(c, 64, 0), 3);
    man(decode(c, 128, 0), 6);
}

#[test(should_fail_with = "a base64 chunk holds a byte outside the alphabet")]
fn padding_is_refused() {
    let _ = decode(chunk::<64, 4>("TWE="), 64, 0);
}

#[test(should_fail_with = "head skip is longer than a partial quartet")]
fn a_head_skip_past_a_quartet_has_no_witness() {
    let _ = decode(chunk::<64, 8>("TWFuTWFu"), 64, HEAD_SKIP_MAX + 1);
}

/// The commit equality the escrow makes: the leaf's window over its decode, against the same
/// construction over the raw bytes read straight off the file.
#[test]
fn the_window_commit_is_the_raw_bytes_commit() {
    let mut raw: [u8; 150] = [0; 150];
    for i in 0..150 {
        raw[i] = (i * 13 + 7) as u8;
    }
    // Safety: a fixture. The decode below is what is under test.
    let chars: [u8; 320] = unsafe { mime(raw) };
    let d = decode(chars, 320, 0);
    assert_eq(d.count, 150);
    for i in 0..150 {
        assert_eq(d.bytes[i], raw[i] as Field);
    }

    let mut window: [u8; STREAM_WINDOW] = [0; STREAM_WINDOW];
    for j in 0..60 {
        window[j] = raw[40 + j];
    }
    assert_eq(decoded_commit_fields(stream_window(d, 40, 60), 60), decoded_commit(window, 60));
    assert(decoded_commit_fields(stream_window(d, 41, 60), 60) != decoded_commit(window, 60));
}

#[test(should_fail_with = "decoded window runs past the chunk's decoded bytes")]
fn a_window_past_the_decode_has_no_witness() {
    let d = decode(chunk::<64, 8>("TWFuTWFu"), 64, 0);
    let _ = stream_window(d, 4, 3);
}

/// The bound leaf commits to its window out of the absorb's roll and the plain leaf by extracting
/// it. The escrow holds the inflate proof to whichever made it, so the two are one statement.
#[test]
fn the_rolled_window_commit_is_the_extracted_one() {
    let mut raw: [u8; 150] = [0; 150];
    for i in 0..150 {
        raw[i] = (i * 13 + 7) as u8;
    }
    // Safety: a fixture. The commitments below are what is under test.
    let chars: [u8; 320] = unsafe { mime(raw) };
    let d = decode(chars, 320, 0);
    let roll = roll_of(d.bytes);
    // Across a pack boundary from two offsets: an empty window, part of a pack, and whole ones.
    for offset in 0..2 {
        for len in 0..35 {
            assert_eq(
                window_from_roll(d, roll, offset, len),
                decoded_commit_fields(stream_window(d, offset, len), len),
            );
        }
    }
    // An offset that is not a pack boundary, and the whole decode.
    assert_eq(
        window_from_roll(d, roll, 7, 93),
        decoded_commit_fields(stream_window(d, 7, 93), 93),
    );
    assert_eq(
        window_from_roll(d, roll, 0, 150),
        decoded_commit_fields(stream_window(d, 0, 150), 150),
    );
}

#[test(should_fail_with = "decoded window runs past the chunk's decoded bytes")]
fn a_rolled_window_past_the_decode_has_no_witness() {
    let d = decode(chunk::<64, 8>("TWFuTWFu"), 64, 0);
    let _ = window_from_roll(d, roll_of(d.bytes), 4, 3);
}

/// The width the escrow actually joins at. `STREAM_WINDOW` is not a multiple of `PACK_BYTES`, so the
/// window's last pack holds four live bytes rather than thirty-one and can never be read whole out
/// of the roll. This is that pack, at a full window and at one three bytes short of it.
#[test]
fn the_rolled_window_commit_holds_at_the_streams_full_width() {
    let mut raw: [u8; 4200] = [0; 4200];
    for i in 0..4200 {
        raw[i] = (i * 31 + 11) as u8;
    }
    // Safety: a fixture. The commitments below are what is under test.
    let chars: [u8; 5824] = unsafe { mime(raw) };
    let d = decode(chars, 5824, 0);
    assert_eq(d.count, 4200);
    let roll = roll_of(d.bytes);

    assert_eq(
        window_from_roll(d, roll, 0, STREAM_WINDOW),
        decoded_commit_fields(stream_window(d, 0, STREAM_WINDOW), STREAM_WINDOW),
    );
    assert_eq(
        window_from_roll(d, roll, 3, STREAM_WINDOW - 3),
        decoded_commit_fields(stream_window(d, 3, STREAM_WINDOW - 3), STREAM_WINDOW - 3),
    );
}

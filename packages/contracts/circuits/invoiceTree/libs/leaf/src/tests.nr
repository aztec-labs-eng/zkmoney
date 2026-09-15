//! The leaf's verdict against the monolithic circuit's, on the monolithic circuit's own vectors.
//!
//! `zkEmail/src/classify.nr` publishes the nine-figure invoice, the offsets it finds in it, the
//! minor amounts, and the score of each — from which the reference's `label` and `emph` for every
//! figure follow, since the other four features are pinned by the same test. Those are the numbers
//! asserted here. A leaf that disagrees with them has broken the completeness argument, whatever
//! its gate count says.
//!
//! The boundary tests are the ones the argument in `invoice_claim::boundary` exists for: a figure
//! that straddles a chunk edge, the smaller figure a truncated tail would manufacture, and the
//! label that sits in the previous chunk.

mod base64;
mod sender;

use super::sweep::{MAX_CHUNK_PROBES, sweep_chunk};
use invoice_claim::{
    boundary::{HALO_BACK, LEAF_WINDOW},
    candidate::LABEL_BIAS,
    currency::{MASK_EUR, MASK_GBP, MASK_USD},
    MAX_CHUNK_CANDIDATES,
};

global CAP: u32 = 12288;
global POUND: u8 = 0xa3;
global EURO: u8 = 0x80;
global GBP: Field = 0x474250;
global USD: Field = 0x555344;
global EUR: Field = 0x455552;

struct Text {
    b: [u8; CAP],
    n: u32,
}

fn empty() -> Text {
    Text { b: [0; CAP], n: 0 }
}

fn byte(t: Text, c: u8) -> Text {
    let mut t = t;
    t.b[t.n] = c;
    t.n += 1;
    t
}

fn add<let N: u32>(t: Text, s: str<N>) -> Text {
    let mut t = t;
    let bs = s.as_bytes();
    for i in 0..N {
        t.b[t.n + i] = bs[i];
    }
    t.n += N;
    t
}

fn fill(t: Text, c: u8, count: u32) -> Text {
    let mut t = t;
    for _ in 0..count {
        t = byte(t, c);
    }
    t
}

/// The window a leaf covering `[start, start + byte_len)` holds: the chunk with its two halos, and
/// zero wherever that runs off either end of the body.
fn window_of(t: Text, start: u32, byte_len: u32) -> [u8; LEAF_WINDOW] {
    let mut w: [u8; LEAF_WINDOW] = [0; LEAF_WINDOW];
    for j in 0..LEAF_WINDOW {
        if j + start >= HALO_BACK {
            let bi = start + j - HALO_BACK;
            if (bi < t.n) & (j < HALO_BACK + byte_len + 64) {
                w[j] = t.b[bi];
            }
        }
    }
    w
}

/// The `invoice-nine-figures` vector's canonicalised body, byte for byte, as `classify.nr` builds
/// it. The pound sign is 0xa3, the single byte the reference reads it as.
fn invoice() -> Text {
    let mut t = empty();
    t = add(
        t,
        "<html><body style=\"font-family:Arial,sans-serif\">\r\n<h1>Harbour Freight Ltd</h1>\r\n<p>Invoice #TC-2026-04417</p>\r\n<p>Billing period 1 to 31 March 2026</p>\r\n<table cellpadding=\"6\">\r\n<tr><td>Business broadband, 12 month term</td><td>",
    );
    t = byte(t, POUND);
    t = add(t, "429.00</td></tr>\r\n<tr><td>Managed router rental</td><td>");
    t = byte(t, POUND);
    t = add(t, "165.00</td></tr>\r\n<tr><td>Static IP block</td><td>");
    t = byte(t, POUND);
    t = add(t, "16.00</td></tr>\r\n<tr><td>Out of hours support</td><td>");
    t = byte(t, POUND);
    t = add(t, "24.00</td></tr>\r\n<tr><td>Subtotal</td><td>");
    t = byte(t, POUND);
    t = add(t, "620.00</td></tr>\r\n<tr><td>VAT at 20%</td><td>");
    t = byte(t, POUND);
    t = add(t, "124.00</td></tr>\r\n<tr><td><strong>Total due</strong></td><td><strong>");
    t = byte(t, POUND);
    t = add(
        t,
        "744.00</strong></td></tr>\r\n</table>\r\n<div style=\"margin-top:18px;padding:12px;border:1px solid #cccccc;background:#f6f6f6\">\r\nAmount due by 14 April 2026: ",
    );
    t = byte(t, POUND);
    t = add(
        t,
        "744.00\r\n</div>\r\n<p>Pay by bank transfer quoting the invoice number. Late payment carries interest at the\r\nstatutory rate. Our registered office is 4 Wharf Road, Bristol. Company number 09912847.</p>\r\n<p>Balance due ",
    );
    t = byte(t, POUND);
    t = add(t, "744.00. Thank you for your business.</p>\r\n</body></html>\r\n");
    t
}

#[test]
unconstrained fn the_invoice_body_is_the_reference_vector() {
    let t = invoice();
    assert_eq(t.n, 981);
    assert_eq(t.b[229], POUND);
    assert_eq(t.b[922], POUND);
}

/// Every figure the monolithic scan finds, with the amount, currency, label weight and emphasis it
/// finds them with. `label` and `emph` are read off `invoice_features_match_the_reference`'s
/// scores: the other four features are pinned there, so the residue is these two.
#[test]
unconstrained fn one_chunk_finds_every_figure_the_reference_finds() {
    let t = invoice();
    let (list, count, _) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);

    assert_eq(count, 9);
    let offsets: [u32; 9] = [229, 286, 337, 392, 435, 481, 551, 706, 922];
    let minors: [Field; 9] = [42900, 16500, 1600, 2400, 62000, 12400, 74400, 74400, 74400];
    let labels: [i32; 9] = [0, 0, 0, 0, -2, -2, 3, 3, 3];
    let emph: [bool; 9] = [false, false, false, false, false, false, true, false, false];
    for j in 0..9 {
        assert_eq(list[j].offset, offsets[j]);
        assert_eq(list[j].minor, minors[j]);
        assert_eq(list[j].currency, GBP);
        assert_eq(list[j].label_biased as i32, LABEL_BIAS as i32 + labels[j]);
        assert_eq(list[j].emph, emph[j]);
    }
}

/// The same body split in two: every figure is still found, exactly once, and by the chunk holding
/// its FIRST byte. Splitting is free for the prover, so it has to change nothing.
#[test]
unconstrained fn splitting_the_body_moves_no_figure_and_loses_none() {
    let t = invoice();
    let cut = 500; // between the VAT figure at 481 and the total at 551

    let (left, left_count, _) = sweep_chunk(window_of(t, 0, cut), 0, cut);
    let (right, right_count, _) = sweep_chunk(window_of(t, cut, t.n - cut), cut, t.n - cut);

    assert_eq(left_count, 6);
    assert_eq(right_count, 3);

    let offsets: [u32; 9] = [229, 286, 337, 392, 435, 481, 551, 706, 922];
    let minors: [Field; 9] = [42900, 16500, 1600, 2400, 62000, 12400, 74400, 74400, 74400];
    let labels: [i32; 9] = [0, 0, 0, 0, -2, -2, 3, 3, 3];
    let emph: [bool; 9] = [false, false, false, false, false, false, true, false, false];
    for j in 0..6 {
        assert_eq(left[j].offset, offsets[j]);
        assert_eq(left[j].minor, minors[j]);
        assert_eq(left[j].label_biased as i32, LABEL_BIAS as i32 + labels[j]);
        assert_eq(left[j].emph, emph[j]);
    }
    for j in 0..3 {
        assert_eq(right[j].offset, offsets[j + 6]);
        assert_eq(right[j].minor, minors[j + 6]);
        // The emphasised total's <strong> sits 20 bytes behind it, in the LEFT chunk. Reading it
        // is what the back halo is for.
        assert_eq(right[j].label_biased as i32, LABEL_BIAS as i32 + labels[j + 6]);
        assert_eq(right[j].emph, emph[j + 6]);
    }
}

/// A figure whose first byte is the chunk's last byte belongs to that chunk, whole.
///
/// The forward halo is what makes it whole. Without it the leaf would read "£1,234,567" and zeros,
/// which `amount_in` refuses, so the body's largest figure would be dropped; and a grammar that
/// read a prefix of it would manufacture a smaller figure that is not in the body at all.
#[test]
unconstrained fn a_straddling_figure_is_whole_and_belongs_to_the_chunk_that_starts_it() {
    let mut t = add(empty(), "Total due ");
    t = fill(t, 32, 245); // pad so the symbol lands on the last owned byte of a 256-byte chunk
    t = byte(t, POUND);
    t = add(t, "1,234,567.89 and more text after the edge");

    let cut = 256;
    assert_eq(t.b[cut - 1], POUND);

    let (left, left_count, _) = sweep_chunk(window_of(t, 0, cut), 0, cut);
    assert_eq(left_count, 1);
    assert_eq(left[0].offset, cut - 1);
    assert_eq(left[0].minor, 123456789);
    assert(left[0].minor != 123456, "a truncated tail manufactured a smaller figure");
    assert_eq(left[0].currency, GBP);

    let (_, right_count, _) = sweep_chunk(window_of(t, cut, t.n - cut), cut, t.n - cut);
    assert_eq(right_count, 0);
}

/// A label in the previous chunk still labels a figure at the front of this one: the back halo
/// reaches 192 bytes, past the 140 the feature window needs.
#[test]
unconstrained fn a_label_in_the_previous_chunk_still_applies() {
    let mut t = fill(empty(), 32, 240);
    t = add(t, "Total due ");
    t = fill(t, 32, 6);
    t = byte(t, POUND);
    t = add(t, "500.00 rest of the body");

    let cut = 256;
    let (right, right_count, _) = sweep_chunk(window_of(t, cut, t.n - cut), cut, t.n - cut);
    assert_eq(right_count, 1);
    assert_eq(right[0].minor, 50000);
    assert_eq(right[0].label_biased as i32, LABEL_BIAS as i32 + 3);
}

/// A trailing currency code, and the digits inside a figure not starting figures of their own.
#[test]
unconstrained fn a_trailing_code_is_one_figure_and_not_seven() {
    let t = add(empty(), "Total due 1,234.56 USD today");
    let (list, count, _) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 1);
    assert_eq(list[0].offset, 10);
    assert_eq(list[0].minor, 123456);
    assert_eq(list[0].currency, USD);
}

/// A digit run with no decimal tail, and a date, are no figure under the reference's shapes.
#[test]
unconstrained fn a_bare_integer_or_date_is_not_a_figure() {
    let t = add(empty(), "Invoice no. 12345 dated 12.04.2026 ref 2.10.3");
    let (_, count, mask) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 0);
    assert_eq(mask, 0);
}

/// More figures in one chunk than `MAX_CHUNK_CANDIDATES` is unprovable, not scored over a
/// truncated set, and it says which bound it hit. The answer is a shorter chunk.
#[test(should_fail_with = "chunk carries more currency figures than MAX_CHUNK_CANDIDATES")]
unconstrained fn too_many_figures_in_one_chunk_has_no_witness() {
    let mut t = empty();
    for _ in 0..(MAX_CHUNK_CANDIDATES + 1) {
        t = add(t, "$1.00 ");
    }
    let _ = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
}

/// A full set of trailing-code figures still has a witness: the code form probes about twice per
/// figure, so `MAX_CHUNK_PROBES` has to clear twice `MAX_CHUNK_CANDIDATES` for the figure count to
/// be the bound that binds.
#[test]
unconstrained fn a_full_set_of_code_form_figures_is_provable() {
    let mut t = empty();
    for _ in 0..MAX_CHUNK_CANDIDATES {
        t = add(t, "12.34 GBP, ");
    }
    let (_, count, _) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, MAX_CHUNK_CANDIDATES);
}

/// More possible starts than `MAX_CHUNK_PROBES` is unprovable the same way. `$0 ` is a start the
/// parse then refuses, so this chunk carries one figure and `MAX_CHUNK_PROBES + 1` starts.
#[test(should_fail_with = "chunk has more currency-figure starts than the scan admits")]
unconstrained fn too_many_starts_in_one_chunk_has_no_witness() {
    let mut t = empty();
    for _ in 0..(MAX_CHUNK_PROBES + 1) {
        t = add(t, "$0 ");
    }
    t = add(t, "$5.00");
    let _ = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
}

/// Nothing past the body's last byte is a figure, whatever the window holds after it. A final
/// chunk's window is sealed, so this is the sealing's test as much as the sweep's.
#[test]
unconstrained fn a_figure_past_the_body_end_is_not_a_candidate() {
    let t = add(empty(), "Total due $12.00 and then $99.00 more");
    // Claim only the first 20 bytes; the second figure is off the end of the body.
    let (list, count, _) = sweep_chunk(window_of(t, 0, 20), 0, 20);
    assert_eq(count, 1);
    assert_eq(list[0].minor, 1200);
}

/// The emphasis test is a size threshold, not the presence of a font-size, and it is the
/// reference's threshold.
#[test]
unconstrained fn emphasis_matches_the_reference() {
    let small = add(
        empty(),
        "<div style=\"font-size:28px\">Total due $100.00</div> subtotal $40.00 tax $60.00",
    );
    let (s, sn, _) = sweep_chunk(window_of(small, 0, small.n), 0, small.n);
    assert_eq(sn, 3);
    assert_eq(s[0].emph, false);

    let large = add(
        empty(),
        "<div style=\"font-size: 38px\">Total due $100.00</div> subtotal $40.00 tax $60.00",
    );
    let (l, ln, _) = sweep_chunk(window_of(large, 0, large.n), 0, large.n);
    assert_eq(ln, 3);
    assert_eq(l[0].emph, true);

    let mixed = add(empty(), "<b>Total due</b> $12.00 and font-size:1.5em $9.00");
    let (m, mn, _) = sweep_chunk(window_of(mixed, 0, mixed.n), 0, mixed.n);
    assert_eq(mn, 2);
    assert_eq(m[0].emph, true);
    assert_eq(m[1].emph, true);
}

/// Thousands grouping, a comma decimal behind a trailing code, and a spaced symbol — the shapes the
/// invoice vector does not carry, each against the reference's own output.
#[test]
unconstrained fn awkward_numbers_match_the_reference() {
    let mut grouped = add(empty(), "Grand Total: ");
    grouped = byte(grouped, POUND);
    grouped = add(grouped, "1,234.56 due");
    let (g, gn, _) = sweep_chunk(window_of(grouped, 0, grouped.n), 0, grouped.n);
    assert_eq(gn, 1);
    assert_eq(g[0].minor, 123456);
    assert_eq(g[0].currency, GBP);
    assert_eq(g[0].label_biased as i32, LABEL_BIAS as i32 + 3);

    // Dot-grouped with a comma decimal, and the digits after the dot start no figure of their own.
    let comma = add(empty(), "Amount due 1.234,56 USD now");
    let (c, cn, _) = sweep_chunk(window_of(comma, 0, comma.n), 0, comma.n);
    assert_eq(cn, 1);
    assert_eq(c[0].offset, 11);
    assert_eq(c[0].minor, 123456);
    assert_eq(c[0].currency, USD);

    let mut spaced = add(empty(), "Balance due ");
    spaced = byte(spaced, POUND);
    spaced = add(spaced, " 89.50 today");
    let (s, sn, _) = sweep_chunk(window_of(spaced, 0, spaced.n), 0, spaced.n);
    assert_eq(sn, 1);
    assert_eq(s[0].minor, 8950);
}

/// A figure with no mark of its own is a candidate carrying no currency, as `classify.nr` reads
/// it under a document that names one; which currency is the escrow's to read off the mask.
#[test]
unconstrained fn a_bare_figure_is_a_candidate_with_no_currency() {
    let t = add(empty(), "Total 2231.46 due on receipt");
    let (list, count, mask) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 1);
    assert_eq(list[0].offset, 6);
    assert_eq(list[0].minor, 223146);
    assert_eq(list[0].currency, 0);
    assert_eq(list[0].label_biased as i32, LABEL_BIAS as i32 + 2);
    assert_eq(mask, 0);
}

/// A heading names the currency once and every figure under it is bare. The leaf publishes the
/// figures with no currency and the heading's mark in the mask, whether the pen draws the rows as
/// lines or as one; a mark beside a figure stays that figure's own.
#[test]
unconstrained fn a_mark_in_a_heading_is_the_document_currency_for_the_bare_figures_under_it() {
    let seps: [u8; 2] = [10, 32];
    for sep in seps {
        let mut t = add(empty(), "Item Qty Price ");
        t = byte(t, EURO);
        t = add(t, " Amount ");
        t = byte(t, EURO);
        t = byte(t, sep);
        t = add(t, "1 Widget 1.234,56 1.234,56");
        t = byte(t, sep);
        t = add(t, "Total: 1.234,56");
        let (list, count, mask) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
        assert_eq(count, 3);
        assert_eq(mask, MASK_EUR);
        let offsets: [u32; 3] = [35, 44, 60];
        for j in 0..3 {
            assert_eq(list[j].offset, offsets[j]);
            assert_eq(list[j].minor, 123456);
            assert_eq(list[j].currency, 0);
        }

        t = add(t, " EUR");
        let (marked, bound, still) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
        assert_eq(bound, 3);
        assert_eq(still, MASK_EUR);
        assert_eq(marked[1].currency, 0);
        assert_eq(marked[2].offset, 60);
        assert_eq(marked[2].currency, EUR);
    }
}

/// The mask reads a code on a word boundary and a symbol anywhere, beside a figure or not.
#[test]
unconstrained fn the_mask_counts_marks_on_word_boundaries_wherever_they_stand() {
    let mut t = add(empty(), "Prices in EUR. Paid in USDT, EURO, xGBP and GBPx; ");
    t = byte(t, POUND);
    t = add(t, " alone");
    let (_, count, mask) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 0);
    assert_eq(mask, MASK_EUR | MASK_GBP);
}

/// A figure marked in one currency under a document that names another keeps its own mark, and
/// both marks reach the mask.
#[test]
unconstrained fn a_marked_figure_keeps_its_mark_under_another_document_currency() {
    let t = add(empty(), "Prices in EUR. Total $5.00 today");
    let (list, count, mask) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 1);
    assert_eq(list[0].currency, USD);
    assert_eq(mask, MASK_EUR | MASK_USD);
}

/// A mark belongs to the chunk holding its first byte; one in the forward halo is the next chunk's.
#[test]
unconstrained fn a_mark_belongs_to_the_chunk_that_starts_it() {
    let mut t = fill(empty(), 32, 253);
    t = add(t, "EUR USD end");
    let cut = 256;
    let (_, _, left) = sweep_chunk(window_of(t, 0, cut), 0, cut);
    let (_, _, right) = sweep_chunk(window_of(t, cut, t.n - cut), cut, t.n - cut);
    assert_eq(left, MASK_EUR);
    assert_eq(right, MASK_USD);
}

/// The three number shapes, each read as `@obsidion/mail-core`'s `FIGURE` reads it: the grouped
/// shapes outrank the plain one, and the last separator is the decimal point.
#[test]
unconstrained fn continental_grouping_reads_whole() {
    let mut t = add(empty(), "Gesamtbetrag ");
    t = byte(t, POUND);
    t = add(t, "2.500,00 und 18.310,63 EUR und 1.234,56 EUR und 12,34 EUR und 1,234.56 EUR");
    let (list, count, _) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 5);
    let minors: [Field; 5] = [250000, 1831063, 123456, 1234, 123456];
    let offsets: [u32; 5] = [13, 27, 45, 62, 76];
    for j in 0..5 {
        assert_eq(list[j].minor, minors[j]);
        assert_eq(list[j].offset, offsets[j]);
    }
    assert_eq(list[0].currency, GBP);
    assert_eq(list[1].currency, EUR);
}

/// A code leads a figure with `\s?` between, on a word boundary, and the figure starts at the code.
#[test]
unconstrained fn a_code_leads_a_figure() {
    let t = add(empty(), "TOTAL USD 9,999.99 due, EUR 101.95 net, GBP1,234.56 gross");
    let (list, count, _) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 3);
    assert_eq(list[0].offset, 6);
    assert_eq(list[0].minor, 999999);
    assert_eq(list[0].currency, USD);
    assert_eq(list[1].offset, 24);
    assert_eq(list[1].minor, 10195);
    assert_eq(list[1].currency, EUR);
    assert_eq(list[2].offset, 40);
    assert_eq(list[2].minor, 123456);
    assert_eq(list[2].currency, GBP);
}

/// A number a code touches from behind is neither led nor bare; the other two are bare figures.
#[test]
unconstrained fn a_code_leads_only_on_a_word_boundary_with_one_space_at_most() {
    let t = add(empty(), "XUSD 9,999.99 and USD  8.88 and usd 7.77");
    let (list, count, mask) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 2);
    assert_eq(list[0].offset, 23);
    assert_eq(list[0].minor, 888);
    assert_eq(list[0].currency, 0);
    assert_eq(list[1].offset, 36);
    assert_eq(list[1].minor, 777);
    assert_eq(list[1].currency, 0);
    assert_eq(mask, MASK_USD);
}

/// A symbol trails a figure with `\s?` between, and the figure starts at the number.
#[test]
unconstrained fn a_symbol_trails_a_figure() {
    let mut t = add(empty(), "Summe 1.234,56 ");
    t = byte(t, EURO);
    t = add(t, " Total 1,234.56 ");
    t = byte(t, POUND);
    t = add(t, " due 744.00");
    t = byte(t, POUND);
    let (list, count, _) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 3);
    assert_eq(list[0].offset, 6);
    assert_eq(list[0].minor, 123456);
    assert_eq(list[0].currency, EUR);
    assert_eq(list[1].offset, 23);
    assert_eq(list[1].minor, 123456);
    assert_eq(list[1].currency, GBP);
    assert_eq(list[2].offset, 38);
    assert_eq(list[2].minor, 74400);
    assert_eq(list[2].currency, GBP);
}

/// A number between two marks is one figure, reported at the mark that leads it.
#[test]
unconstrained fn a_figure_between_two_marks_is_reported_once() {
    let mut t = add(empty(), "EUR 1.234,56 EUR and $5.00 USD and ");
    t = byte(t, POUND);
    t = add(t, " 9.99 ");
    t = byte(t, POUND);
    let (list, count, _) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 3);
    assert_eq(list[0].offset, 0);
    assert_eq(list[0].minor, 123456);
    assert_eq(list[1].offset, 21);
    assert_eq(list[1].minor, 500);
    assert_eq(list[2].offset, 35);
    assert_eq(list[2].minor, 999);
}

/// Nothing numeric may touch either end of a figure: a longer number, a date and a group with no
/// decimals are no figure under any mark.
#[test]
unconstrained fn a_number_touching_a_digit_at_either_end_is_no_figure() {
    let mut t = add(empty(), "Rechnung vom 02.08.2026 EUR ");
    t = byte(t, POUND);
    t = add(t, "1,234.567 and ");
    t = byte(t, POUND);
    t = add(t, "1,234 and 12.345 EUR and USD 1,234,567,890.12");
    let (_, count, _) = sweep_chunk(window_of(t, 0, t.n), 0, t.n);
    assert_eq(count, 0);
}

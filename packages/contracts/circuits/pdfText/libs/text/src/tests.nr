//! The reference's own cases, replayed.
//!
//! `packages/mail-extension/src/invoice/pdfText.ts` is the arbiter. Every content stream here is
//! one it is tested against or one the corpus PDFs actually contain, and the expected text is what
//! it produces. Text is bytes rather than a string literal because the circuit draws '£' as 0xa3
//! and a Noir literal would carry the two UTF-8 bytes instead, which is a different page.

use crate::{CONTENT_MAX_LEN, MAX_CODES, MAX_RUNS, TEXT_MAX_LEN};
use crate::font::{FontDef, FontTable, GlyphRow, KEY_END, MAX_FONTS, MAX_GLYPH_ROWS, SLOT_NONE};
use crate::scan::{H_NONE, H_QUOTE, H_TJ, PageWitness, show_text};

pub fn no_fonts() -> FontTable {
    let blank =
        GlyphRow { key: 0, span: 0, out: [0; 3], out_len: 0, adv: 0, has_out: false, next_key: 0 };
    FontTable {
        fonts: [FontDef { name: 0, width: 1 }; MAX_FONTS],
        font_count: 0,
        rows: [blank; MAX_GLYPH_ROWS],
        row_count: 0,
    }
}

/// A resource name packed the way `scan::name_of` packs it.
pub fn name<let N: u32>(s: str<N>) -> Field {
    let b = s.as_bytes();
    let mut acc: Field = 0;
    for i in 0..N {
        acc = acc * 256 + b[i] as Field;
    }
    acc
}

/// One font with the rows given, each a single code drawing one byte.
pub fn named_font<let R: u32>(font: Field, width: u32, rows: [(u32, u8, u32); R]) -> FontTable {
    let mut t = no_fonts();
    t.fonts[0] = FontDef { name: font, width };
    t.font_count = 1;
    for i in 0..R {
        let (code, out, adv) = rows[i];
        let next = if i + 1 < R {
            rows[i + 1].0 as u64
        } else {
            KEY_END
        };
        t.rows[i] = GlyphRow {
            key: code as u64,
            span: 0,
            out: [out, 0, 0],
            out_len: 1,
            adv,
            has_out: true,
            next_key: next,
        };
    }
    t.row_count = R;
    t
}

/// One simple font named `/F1`, with the rows given.
pub fn one_font<let R: u32>(width: u32, rows: [(u32, u8, u32); R]) -> FontTable {
    named_font(name("F1"), width, rows)
}

/// `/F1` with no rows, so every code reads through WinAnsi.
pub fn plain() -> FontTable {
    one_font(1, [])
}

fn content<let N: u32>(source: str<N>) -> BoundedVec<u8, CONTENT_MAX_LEN> {
    content_bytes(source.as_bytes())
}

fn content_bytes<let N: u32>(b: [u8; N]) -> BoundedVec<u8, CONTENT_MAX_LEN> {
    let mut all: [u8; CONTENT_MAX_LEN] = [0; CONTENT_MAX_LEN];
    for i in 0..N {
        all[i] = b[i];
    }
    BoundedVec::from_parts(all, N)
}

fn witness<let T: u32, let H: u32, let G: u32>(
    text: [u8; T],
    hints: [u8; H],
    glyphs: [u32; G],
) -> PageWitness {
    witness_fonts(text, hints, glyphs, [(0, 0)])
}

/// The same with `(run, slot)` for each `Tf`: the run the operator closes, and the font it selects.
fn witness_fonts<let T: u32, let H: u32, let G: u32, let F: u32>(
    text: [u8; T],
    hints: [u8; H],
    glyphs: [u32; G],
    fonts: [(u32, u32); F],
) -> PageWitness {
    let mut store: [u8; TEXT_MAX_LEN] = [0; TEXT_MAX_LEN];
    for i in 0..T {
        store[i] = text[i];
    }
    let mut run_hints: [u8; MAX_RUNS] = [H_NONE; MAX_RUNS];
    for i in 0..H {
        run_hints[i] = hints[i];
    }
    let mut glyph_hints: [u32; MAX_CODES] = [0; MAX_CODES];
    for i in 0..G {
        glyph_hints[i] = glyphs[i];
    }
    let mut font_hints: [u32; MAX_RUNS] = [0; MAX_RUNS];
    for i in 0..F {
        let (run, slot) = fonts[i];
        font_hints[run] = slot;
    }
    PageWitness { text: BoundedVec::from_parts(store, T), run_hints, font_hints, glyph_hints }
}

/// `(Total due) Tj` is the shape every producer writes at least once.
#[test]
fn a_literal_string_is_drawn() {
    let drawn = show_text(
        content("BT /F1 12 Tf (Total due) Tj ET"),
        plain(),
        witness(
            "Total due".as_bytes(),
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
        ),
    );
    assert_eq(drawn.unmapped, 0);
}

/// The pound sign is 0xa3 in WinAnsi, which most producers write as an octal escape.
#[test]
fn an_octal_escape_is_the_byte_the_classifier_matches() {
    let _ = show_text(
        content("BT /F1 12 Tf (\\243744.00) Tj ET"),
        plain(),
        witness(
            [0xa3, 55, 52, 52, 46, 48, 48],
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
        ),
    );
}

/// A hex string draws the same bytes a literal would.
#[test]
fn a_hex_string_is_drawn() {
    let _ = show_text(
        content("BT /F1 12 Tf <546F74616C> Tj ET"),
        plain(),
        witness("Total".as_bytes(), [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
    );
}

/// A kern is a word gap only against the font size. At 12pt a -400 kern moves the pen 4.8 units
/// past a threshold of 2.4, so the three runs land as three words.
#[test]
fn a_large_kern_reads_as_a_word_gap() {
    let _ = show_text(
        content("BT /F1 12 Tf [(Total)-400(due)-400(\\243744.00)] TJ ET"),
        plain(),
        witness(
            [84, 111, 116, 97, 108, 32, 100, 117, 101, 32, 0xa3, 55, 52, 52, 46, 48, 48],
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
        ),
    );
}

/// A trailing kern ends a number and its enclosing array on the one `]` byte. That is the densest
/// byte the grammar allows, and the operand stack still moves once.
#[test]
fn an_array_ending_in_a_kern_closes_both_on_one_byte() {
    let _ = show_text(
        content("BT /F1 12 Tf [(Total)-400(due)-400] TJ ET"),
        plain(),
        witness(
            [84, 111, 116, 97, 108, 32, 100, 117, 101],
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
        ),
    );
}

/// A `Td` step is in text-space units and the threshold it is tested against is in ems, so the
/// same 14-unit step is the next letter of a word at 12pt and a word gap at 3pt. That is the whole
/// reason the `Tf` operand has to be tracked: a threshold that does not follow it gets one of these
/// two wrong, and the Xero invoice in the corpus is written entirely in this shape.
#[test]
fn the_gap_threshold_follows_the_font_size() {
    let _ = show_text(
        content(
            "BT /F1 12 Tf 1 0 0 1 0 0 Tm (To) Tj 14 0 Td (tal) Tj ET\nBT /F1 3 Tf 1 0 0 1 0 100 Tm (To) Tj 14 0 Td (tal) Tj ET",
        ),
        plain(),
        witness(
            [84, 111, 116, 97, 108, 10, 84, 111, 32, 116, 97, 108],
            [
                H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_NONE, H_NONE, H_NONE, H_TJ,
                H_NONE, H_TJ, H_NONE,
            ],
            [0],
        ),
    );
}

/// A `Td` step is written in text space, so the text matrix scales it. A producer drawing at a
/// fiftieth scale steps the pen in hundreds of units, which is six page units against an em of ten
/// - half a word gap. Reading the step as page units puts a space behind every glyph on the page.
#[test]
fn a_positioning_step_goes_through_the_text_matrix() {
    let table = one_font(1, [(1, 84, 500), (2, 97, 500), (3, 120, 500)]);
    let _ = show_text(
        content(
            "BT /F1 200 Tf 0.05 0 0 0.05 40 700 Tm <01> Tj 120 0 Td <02> Tj 120 0 Td <03> Tj ET",
        ),
        table,
        witness(
            [84, 97, 120],
            [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
            [0, 1, 2],
        ),
    );
}

/// A Type 3 subset font names its glyphs `/g0`, `/g100`, so `/ToUnicode` is the only thing that
/// says what a code means. Reading these four codes as WinAnsi yields four control characters.
#[test]
fn a_subset_font_decodes_through_its_table() {
    let table = one_font(
        1,
        [(1, 0xa3, 500), (2, 55, 500), (3, 56, 500), (4, 57, 500)],
    );
    let _ = show_text(
        content("BT /F1 12 Tf <01020304> Tj ET"),
        table,
        witness(
            [0xa3, 55, 56, 57],
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0, 1, 2, 3],
        ),
    );
}

/// A composite font addresses a two-byte CID. Walking the string one byte at a time looks up a
/// code the table has never heard of for every glyph, so the page reads as blank rather than wrong.
#[test]
fn a_composite_font_reads_two_byte_codes() {
    let table = one_font(2, [(0x0003, 55, 500), (0x0004, 56, 500)]);
    let _ = show_text(
        content("BT /F1 12 Tf <00030004> Tj ET"),
        table,
        witness([55, 56], [H_NONE, H_NONE, H_TJ, H_NONE], [0, 1]),
    );
}

/// A tagged PDF emits `<</MCID 0>>BDC` per paragraph. Reading it as a hex string pushes junk that
/// the next show operator draws.
#[test]
fn a_marked_content_dictionary_draws_nothing() {
    let _ = show_text(
        content("/NonStruct <</MCID 0 >>BDC BT /F1 12 Tf (Total) Tj ET"),
        plain(),
        witness(
            "Total".as_bytes(),
            [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
        ),
    );
}

/// The bytes between `ID` and `EI` are image samples. Tokenising them derails the scan for the
/// rest of the page: one unbalanced `(` swallows every figure after it.
#[test]
fn an_inline_image_is_skipped_whole() {
    let _ = show_text(
        content("BI /W 2 ID (((\\ EI BT /F1 12 Tf (Total) Tj ET"),
        plain(),
        witness(
            "Total".as_bytes(),
            [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
        ),
    );
}

/// The Xero shape: one glyph per `Tj`, each preceded by the `Td` that places it. The gap between
/// the pen and the next line start is what says whether the producer left a space there.
#[test]
fn one_glyph_per_show_operator_is_still_one_word() {
    let table = one_font(1, [(0x5d, 84, 583), (0x82, 111, 500)]);
    let _ = show_text(
        content("BT /F1 24 Tf 1 0 0 -1 40 60 Tm <5D> Tj 14 0 Td <82> Tj ET"),
        table,
        witness(
            [84, 111],
            [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
            [0, 1],
        ),
    );
}

/// `'` moves to the next line before it draws, so its text opens a line of its own.
#[test]
fn a_quote_operator_opens_a_line() {
    let _ = show_text(
        content("BT /F1 12 Tf 14 TL (one) Tj (two) ' ET"),
        plain(),
        witness(
            [111, 110, 101, 10, 116, 119, 111],
            [H_NONE, H_NONE, H_NONE, H_TJ, H_QUOTE, H_NONE],
            [0],
        ),
    );
}

/// A prover who could decline to draw a run would decline to draw the total and offer a smaller
/// figure the invoice also prints. The operator recomputes what the run draws from the bytes, so
/// the hint is forced rather than chosen.
#[test(should_fail_with = "run hint is not the show operator that closes it")]
fn a_run_the_witness_declines_to_draw_has_no_proof() {
    let _ = show_text(
        content("BT /F1 12 Tf (Total due) Tj ET"),
        plain(),
        witness([0; 0], [H_NONE, H_NONE, H_NONE, H_NONE], [0]),
    );
}

/// The same for the table: answering a lookup with the wrong row would let a subset font's digits
/// be read as whatever the prover found convenient.
#[test(should_fail_with = "glyph row does not witness the code it was asked for")]
fn a_glyph_cannot_be_decoded_through_another_code_s_row() {
    let table = one_font(1, [(1, 0xa3, 500), (2, 55, 500)]);
    let _ = show_text(
        content("BT /F1 12 Tf <01> Tj ET"),
        table,
        witness([55], [H_NONE, H_NONE, H_TJ, H_NONE], [1]),
    );
}

/// A code below every row the table carries still has to decode, through WinAnsi, and the slot
/// that says so is the one no row can witness from the left.
#[test]
fn a_code_under_the_first_row_falls_through_to_winansi() {
    let table = one_font(1, [(0x50, 0xa3, 500), (0x51, 55, 500)]);
    let _ = show_text(
        content("BT /F1 12 Tf <41> Tj ET"),
        table,
        witness([65], [H_NONE, H_NONE, H_TJ, H_NONE], [SLOT_NONE]),
    );
}

/// The same pages read by `figures::show_figures`, which has no pen.
///
/// The drawn text may differ from `show_text`'s in whitespace and nothing else: every figure and
/// every account the cases above draw is drawn here in one piece, under the same label.
mod figures {
    use super::{content, content_bytes, name, named_font, one_font, plain, witness, witness_fonts};
    use crate::figures::show_figures;
    use crate::font::{FontDef, GlyphRow, KEY_END, SLOT_NONE};
    use crate::scan::{H_NONE, H_QUOTE, H_TJ};

    #[test]
    fn a_literal_string_is_drawn() {
        let drawn = show_figures(
            content("BT /F1 12 Tf (Total due) Tj ET"),
            plain(),
            witness("Total due".as_bytes(), [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
        assert_eq(drawn.unmapped, 0);
    }

    #[test]
    fn an_octal_escape_is_the_byte_the_classifier_matches() {
        let _ = show_figures(
            content("BT /F1 12 Tf (\\243744.00) Tj ET"),
            plain(),
            witness([0xa3, 55, 52, 52, 46, 48, 48], [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    #[test]
    fn a_hex_string_is_drawn() {
        let _ = show_figures(
            content("BT /F1 12 Tf <546F74616C> Tj ET"),
            plain(),
            witness("Total".as_bytes(), [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// A -400 kern is wider than `SPACE_GAP`, so the three strings land as three words.
    #[test]
    fn a_large_kern_reads_as_a_word_gap() {
        let _ = show_figures(
            content("BT /F1 12 Tf [(Total)-400(due)-400(\\243744.00)] TJ ET"),
            plain(),
            witness(
                [84, 111, 116, 97, 108, 32, 100, 117, 101, 32, 0xa3, 55, 52, 52, 46, 48, 48],
                [H_NONE, H_NONE, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// A trailing kern owes a gap that no glyph collects, so the text ends without one.
    #[test]
    fn an_array_ending_in_a_kern_closes_both_on_one_byte() {
        let _ = show_figures(
            content("BT /F1 12 Tf [(Total)-400(due)-400] TJ ET"),
            plain(),
            witness(
                [84, 111, 116, 97, 108, 32, 100, 117, 101],
                [H_NONE, H_NONE, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// A `Td` of fourteen units after a two-glyph run is within the gap of the run's own width at
    /// size 12 and a word away at size 3.
    #[test]
    fn the_gap_threshold_follows_the_font_size() {
        let _ = show_figures(
            content(
                "BT /F1 12 Tf 1 0 0 1 0 0 Tm (To) Tj 14 0 Td (tal) Tj ET\nBT /F1 3 Tf 1 0 0 1 0 100 Tm (To) Tj 14 0 Td (tal) Tj ET",
            ),
            plain(),
            witness(
                [84, 111, 116, 97, 108, 32, 84, 111, 32, 116, 97, 108],
                [
                    H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_NONE, H_NONE, H_NONE,
                    H_TJ, H_NONE, H_TJ, H_NONE,
                ],
                [0],
            ),
        );
    }

    /// Under a matrix scale of 0.05 a `Td` of 120 is six units, one glyph of a 200-point font, so
    /// the three runs are one word.
    #[test]
    fn a_positioning_step_goes_through_the_text_matrix() {
        let table = one_font(1, [(1, 84, 500), (2, 97, 500), (3, 120, 500)]);
        let _ = show_figures(
            content(
                "BT /F1 200 Tf 0.05 0 0 0.05 40 700 Tm <01> Tj 120 0 Td <02> Tj 120 0 Td <03> Tj ET",
            ),
            table,
            witness(
                [84, 97, 120],
                [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
                [0, 1, 2],
            ),
        );
    }

    #[test]
    fn a_subset_font_decodes_through_its_table() {
        let table = one_font(1, [(1, 0xa3, 500), (2, 55, 500), (3, 56, 500), (4, 57, 500)]);
        let _ = show_figures(
            content("BT /F1 12 Tf <01020304> Tj ET"),
            table,
            witness([0xa3, 55, 56, 57], [H_NONE, H_NONE, H_TJ, H_NONE], [0, 1, 2, 3]),
        );
    }

    #[test]
    fn a_composite_font_reads_two_byte_codes() {
        let table = one_font(2, [(0x0003, 55, 500), (0x0004, 56, 500)]);
        let _ = show_figures(
            content("BT /F1 12 Tf <00030004> Tj ET"),
            table,
            witness([55, 56], [H_NONE, H_NONE, H_TJ, H_NONE], [0, 1]),
        );
    }

    #[test]
    fn a_marked_content_dictionary_draws_nothing() {
        let _ = show_figures(
            content("/NonStruct <</MCID 0 >>BDC BT /F1 12 Tf (Total) Tj ET"),
            plain(),
            witness("Total".as_bytes(), [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    #[test]
    fn an_inline_image_is_skipped_whole() {
        let _ = show_figures(
            content("BI /W 2 ID (((\\ EI BT /F1 12 Tf (Total) Tj ET"),
            plain(),
            witness("Total".as_bytes(), [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// The Xero shape: a `Td` of the glyph's own advance continues the word.
    #[test]
    fn one_glyph_per_show_operator_is_still_one_word() {
        let table = one_font(1, [(0x5d, 84, 583), (0x82, 111, 500)]);
        let _ = show_figures(
            content("BT /F1 24 Tf 1 0 0 -1 40 60 Tm <5D> Tj 14 0 Td <82> Tj ET"),
            table,
            witness(
                [84, 111],
                [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
                [0, 1],
            ),
        );
    }

    /// `'` is a show operator like any other here: a gap, not a line.
    #[test]
    fn a_quote_operator_is_a_word_gap() {
        let _ = show_figures(
            content("BT /F1 12 Tf 14 TL (one) Tj (two) ' ET"),
            plain(),
            witness(
                [111, 110, 101, 32, 116, 119, 111],
                [H_NONE, H_NONE, H_NONE, H_TJ, H_QUOTE, H_NONE],
                [0],
            ),
        );
    }

    #[test(should_fail_with = "run hint is not the show operator that closes it")]
    fn a_run_the_witness_declines_to_draw_has_no_proof() {
        let _ = show_figures(
            content("BT /F1 12 Tf (Total due) Tj ET"),
            plain(),
            witness([0; 0], [H_NONE, H_NONE, H_NONE, H_NONE], [0]),
        );
    }

    #[test(should_fail_with = "glyph row does not witness the code it was asked for")]
    fn a_glyph_cannot_be_decoded_through_another_code_s_row() {
        let table = one_font(1, [(1, 0xa3, 500), (2, 55, 500)]);
        let _ = show_figures(
            content("BT /F1 12 Tf <01> Tj ET"),
            table,
            witness([55], [H_NONE, H_NONE, H_TJ, H_NONE], [1]),
        );
    }

    #[test]
    fn a_code_under_the_first_row_falls_through_to_winansi() {
        let table = one_font(1, [(0x50, 0xa3, 500), (0x51, 55, 500)]);
        let _ = show_figures(
            content("BT /F1 12 Tf <41> Tj ET"),
            table,
            witness([65], [H_NONE, H_NONE, H_TJ, H_NONE], [SLOT_NONE]),
        );
    }

    /// A label and its value in one array, parted by the kern a producer writes for a space. The
    /// gap is what keeps "Total due" beside the figure it names.
    #[test]
    fn a_large_kern_parts_a_label_from_its_value() {
        let _ = show_figures(
            content("BT /F1 12 Tf [(Total due)-500(\\243744.00)] TJ ET"),
            plain(),
            witness(
                [84, 111, 116, 97, 108, 32, 100, 117, 101, 32, 0xa3, 55, 52, 52, 46, 48, 48],
                [H_NONE, H_NONE, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// Letter spacing is narrower than `SPACE_GAP` and draws nothing; the threshold is strict.
    #[test]
    fn a_small_kern_is_letter_spacing() {
        let _ = show_figures(
            content("BT /F1 12 Tf [(W)-80(e)-20(l)-200(l)] TJ ET"),
            plain(),
            witness([87, 101, 108, 108], [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// A kern of -201 is the first that reads as a gap, and only its integer part is read.
    #[test]
    fn the_kern_threshold_reads_the_integer_part() {
        let _ = show_figures(
            content("BT /F1 12 Tf [(a)-200.9(b)-201(c)] TJ ET"),
            plain(),
            witness([97, 98, 32, 99], [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// A witness that puts a space where no gap is owed has no proof, so the separators are the
    /// bytes' and not the prover's.
    #[test(should_fail_with = "text is not what the show operators draw")]
    fn a_gap_the_bytes_do_not_owe_has_no_proof() {
        let _ = show_figures(
            content("BT /F1 12 Tf [(To)-50(tal)] TJ ET"),
            plain(),
            witness([84, 111, 32, 116, 97, 108], [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// Three cells of a table row, each its own operator, do not merge into one figure.
    #[test]
    fn three_cells_in_three_operators_are_three_words() {
        let _ = show_figures(
            content("BT /F1 9 Tf 40 700 Td (150.00) Tj 60 0 Td (20%) Tj 60 0 Td (150.00) Tj ET"),
            plain(),
            witness(
                "150.00 20% 150.00".as_bytes(),
                [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// A figure a producer split across two strings, with no kern between them, stays whole.
    #[test]
    fn a_figure_split_across_two_strings_stays_whole() {
        let _ = show_figures(
            content("BT /F1 12 Tf [(1,350)(.65)] TJ ET"),
            plain(),
            witness("1,350.65".as_bytes(), [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// The same split across two operators: the gap is owed but would land inside the figure, so
    /// `splits_a_figure` withholds it.
    #[test]
    fn a_figure_split_across_two_operators_stays_whole() {
        let _ = show_figures(
            content("BT /F1 12 Tf (1,350) Tj 30 0 Td (.65) Tj ET"),
            plain(),
            witness(
                "1,350.65".as_bytes(),
                [H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// Two shows with no move between them continue one word; a move between them, however
    /// small, parts two.
    #[test]
    fn a_show_after_a_show_continues_the_word_and_a_move_parts_it() {
        let _ = show_figures(
            content("BT /F1 12 Tf (To) Tj (tal) Tj 0 0 Td (due) Tj ET"),
            plain(),
            witness(
                "Total due".as_bytes(),
                [H_NONE, H_NONE, H_TJ, H_TJ, H_NONE, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// A string that ends in its own space collects no second one, and nothing goes before the
    /// first glyph on the page however many operators precede it.
    #[test]
    fn a_gap_is_never_doubled_and_never_first() {
        let _ = show_figures(
            content("BT /F1 12 Tf 0 0 Td (Total due: ) Tj (\\243100.00) Tj ET"),
            plain(),
            witness(
                [84, 111, 116, 97, 108, 32, 100, 117, 101, 58, 32, 0xa3, 49, 48, 48, 46, 48, 48],
                [H_NONE, H_NONE, H_NONE, H_TJ, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// A composite font's two-byte codes written into a literal string carry NULs, and a NUL is a
    /// byte like any other: the sealed end of the stream is a position, not a value.
    #[test]
    fn a_nul_inside_a_literal_is_a_byte_of_a_two_byte_code() {
        let table = one_font(2, [(0x0041, 65, 500), (0x0072, 114, 500)]);
        let _ = show_figures(
            content_bytes([
                66, 84, 32, 47, 70, 49, 32, 49, 50, 32, 84, 102, 32, 40, 0, 0x41, 0, 0x72, 0, 0x41,
                41, 32, 84, 106, 32, 69, 84,
            ]),
            table,
            witness([65, 114, 65], [H_NONE, H_NONE, H_TJ, H_NONE], [0, 1, 0]),
        );
    }

    /// An odd final nibble is padded and drawn, as the reader pads it.
    #[test]
    fn an_odd_trailing_nibble_is_padded_and_drawn() {
        let _ = show_figures(
            content("BT /F1 12 Tf <414> Tj ET"),
            plain(),
            witness([65, 64], [H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// The run after the stream's last operator has nothing to close it, so a witness that says it
    /// draws has no proof.
    #[test(should_fail_with = "a run after the stream's last operator draws nothing")]
    fn a_run_after_the_last_operator_cannot_claim_to_draw() {
        let _ = show_figures(
            content("BT /F1 12 Tf (a) Tj (b"),
            plain(),
            witness([97, 98], [H_NONE, H_NONE, H_TJ, H_TJ], [0]),
        );
    }

    /// A range row draws consecutive codes as consecutive bytes; a three-byte row draws a ligature.
    #[test]
    fn a_range_row_and_a_ligature_row_decode() {
        let mut table = one_font(2, [(0x0003, 32, 500)]);
        table.rows[0].span = 0x23;
        table.rows[0].next_key = 0x0030;
        table.rows[1] = GlyphRow {
            key: 0x0030,
            span: 0,
            out: [102, 102, 105],
            out_len: 3,
            adv: 700,
            has_out: true,
            next_key: KEY_END,
        };
        table.row_count = 2;
        let _ = show_figures(
            content("BT /F1 12 Tf <0003000400250026003000BB> Tj ET"),
            table,
            witness(
                [32, 33, 66, 67, 102, 102, 105, 0xbb],
                [H_NONE, H_NONE, H_TJ, H_NONE],
                [0, 0, 0, 0, 1, 1],
            ),
        );
    }

    /// A font is found by its whole name, up to thirty-one bytes, so two long names are two fonts.
    #[test]
    fn a_long_resource_name_selects_its_font() {
        let mut table = named_font(name("TimesNewRoman,Bold"), 1, [(1, 0xa3, 500)]);
        table.fonts[1] = FontDef { name: name("TimesNewRoman,Italic"), width: 1 };
        table.font_count = 2;
        let _ = show_figures(
            content("BT /TimesNewRoman,Bold 12 Tf <01> Tj /TimesNewRoman,Italic 12 Tf <41> Tj ET"),
            table,
            witness_fonts(
                [0xa3, 65],
                [H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
                [0, 0],
                [(1, 0), (3, 1)],
            ),
        );
    }

    /// A figure positioned one glyph at a time, each `Td` the glyph's own advance, with the
    /// separators stepped short of it: every move is within the gap, so the figure is whole.
    #[test]
    fn a_figure_drawn_one_glyph_at_a_time_is_read_whole() {
        let _ = show_figures(
            content(
                "BT /F1 10 Tf 40 700 Td (\\243) Tj 5.5 0 Td (1) Tj 5.5 0 Td (,) Tj 2.8 0 Td (3) Tj 5.5 0 Td (5) Tj 5.5 0 Td (0) Tj 5.5 0 Td (.) Tj 2.8 0 Td (6) Tj 5.5 0 Td (5) Tj ET",
            ),
            plain(),
            witness(
                [0xa3, 49, 44, 51, 53, 48, 46, 54, 53],
                [
                    H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE,
                    H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE,
                ],
                [0],
            ),
        );
    }

    /// Between single glyphs a move wider than the glyph by more than the gap is a word gap.
    #[test]
    fn a_word_gap_between_single_glyphs_still_parts_them() {
        let _ = show_figures(
            content("BT /F1 10 Tf 40 700 Td (a) Tj 8.3 0 Td (b) Tj 5.5 0 Td (c) Tj ET"),
            plain(),
            witness(
                [97, 32, 98, 99],
                [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// A glyph placed by its own `Tm` continues the word where the matrix lands on the pen.
    #[test]
    fn a_glyph_placed_by_its_own_matrix_continues_the_word() {
        let _ = show_figures(
            content(
                "BT /F1 10 Tf 1 0 0 1 40 700 Tm (1) Tj 1 0 0 1 45.5 700 Tm (2) Tj 1 0 0 1 54 700 Tm (3) Tj ET",
            ),
            plain(),
            witness(
                [49, 50, 32, 51],
                [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE],
                [0],
            ),
        );
    }

    /// Another baseline is a word gap however small the move along the line.
    #[test]
    fn a_run_on_another_baseline_is_a_word() {
        let _ = show_figures(
            content("BT /F1 10 Tf (a) Tj 0 -12 Td (b) Tj ET"),
            plain(),
            witness([97, 32, 98], [H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// A run placed behind the pen was positioned, not continued.
    #[test]
    fn a_run_placed_behind_the_pen_is_a_word() {
        let _ = show_figures(
            content("BT /F1 10 Tf 100 700 Td (a) Tj -50 0 Td (b) Tj ET"),
            plain(),
            witness([97, 32, 98], [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// A font size and a matrix scale whose product puts the gap threshold past a `u64` have no
    /// witness rather than a wrapped one.
    #[test(should_fail_with = "gap threshold is outside the pen's range")]
    fn a_gap_threshold_past_the_pen_s_range_has_no_proof() {
        let _ = show_figures(
            content("BT /F1 1000000 Tf 1000000 0 0 1 0 0 Tm (a) Tj ET"),
            plain(),
            witness([97], [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE], [0]),
        );
    }

    /// A UK account under its label, each cell its own operator, as Harbour Freight's invoice draws
    /// it.
    #[test]
    fn an_account_label_stays_beside_its_value() {
        let _ = show_figures(
            content(
                "BT 68 625 Td /F1 10 Tf [(Account number)] TJ ET BT 177 625 Td /F1 10 Tf [(12345678)] TJ ET BT 68 601 Td /F1 10 Tf [(Sort code)] TJ ET BT 177 601 Td /F1 10 Tf [(20-00-00)] TJ ET",
            ),
            plain(),
            witness(
                "Account number 12345678 Sort code 20-00-00".as_bytes(),
                [
                    H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_NONE, H_NONE, H_NONE, H_TJ, H_NONE,
                    H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_NONE, H_NONE, H_NONE, H_TJ, H_NONE,
                ],
                [0],
            ),
        );
    }
}

/// A stream cut into leaves. What crosses the cut is `ScanState`, and these cut inside a string,
/// an operator, a kern and an inline image to show the carried state is enough.
mod leaves {
    use super::{one_font, plain};
    use crate::figures::{
        LEAF_BACK, LEAF_FWD, LeafHints, LeafText, SCAN_START, ScanState, show_figures_leaf,
    };
    use crate::font::MAX_FONTS;
    use crate::scan::{H_NONE, H_TJ, M_IMG_EI, M_LIT, M_NUM, M_OP, M_OUT};

    global W: u32 = 16;
    global T: u32 = 32;

    /// One leaf of sixteen bytes. `prev` is the byte before the window, `ahead` the two after,
    /// `before` the last drawn byte of the leaf before it.
    fn leaf<let N: u32, let X: u32, let H: u32>(
        prev: u8,
        own: str<N>,
        ahead: [u8; 2],
        last: bool,
        state_in: ScanState,
        font_in: u32,
        table: crate::font::FontTable,
        before: u8,
        text: [u8; X],
        hints: [u8; H],
        glyph0: u32,
    ) -> LeafText {
        let mut window: [u8; W + LEAF_BACK + LEAF_FWD] = [0; W + LEAF_BACK + LEAF_FWD];
        window[0] = prev;
        let b = own.as_bytes();
        for i in 0..N {
            window[LEAF_BACK + i] = b[i];
        }
        window[LEAF_BACK + W] = ahead[0];
        window[LEAF_BACK + W + 1] = ahead[1];
        let mut ts: [u8; T] = [0; T];
        ts[0] = before;
        for i in 0..X {
            ts[1 + i] = text[i];
        }
        let mut h: LeafHints<W> =
            LeafHints { run_hints: [H_NONE; W / 2 + 1], font_hints: [0; W / 2 + 1], glyph_hints: [0; W] };
        for i in 0..H {
            h.run_hints[i] = hints[i];
        }
        h.glyph_hints[0] = glyph0;
        show_figures_leaf::<W, T>(window, N, last, state_in, font_in, table, ts, 1, X, h)
    }

    /// `(Total due) Tj` cut inside the string. The first leaf draws "To" and leaves the string
    /// open; the second draws the rest under the hint the first carried.
    #[test]
    fn a_string_cut_in_two_is_drawn_by_both_leaves() {
        let first = leaf(
            0,
            "BT /F1 12 Tf (To",
            "ta".as_bytes(),
            false,
            SCAN_START,
            MAX_FONTS,
            plain(),
            0,
            "To".as_bytes(),
            [H_NONE, H_NONE, H_TJ],
            0,
        );
        assert_eq(first.state_out.mode, M_LIT);
        assert(first.state_out.drawing);
        assert_eq(first.state_out.hint, H_TJ);
        let second = leaf(
            111,
            "tal due) Tj ET",
            [0, 0],
            true,
            first.state_out,
            first.font_out,
            plain(),
            111,
            "tal due".as_bytes(),
            [H_TJ, H_NONE, H_NONE],
            0,
        );
        assert_eq(second.state_out.mode, M_OUT);
        assert_eq(second.unmapped, 0);
    }

    /// The cut falls between `T` and `j`. The operator closes in the second leaf against the hint
    /// the first leaf drew under, so a first leaf that drew a run the operator does not show has
    /// no proof.
    #[test]
    fn an_operator_cut_in_two_closes_against_the_carried_hint() {
        let first = leaf(
            0,
            "/F1 12 Tf (a)  T",
            "j ".as_bytes(),
            false,
            SCAN_START,
            MAX_FONTS,
            plain(),
            0,
            "a".as_bytes(),
            [H_NONE, H_TJ],
            0,
        );
        assert_eq(first.state_out.mode, M_OP);
        assert_eq(first.state_out.acc_len, 1);
        let second = leaf(
            84,
            "j ET",
            [0, 0],
            true,
            first.state_out,
            first.font_out,
            plain(),
            97,
            [0; 0],
            [H_TJ, H_NONE, H_NONE],
            0,
        );
        assert_eq(second.text_len, 0);
    }

    #[test(should_fail_with = "run hint is not the show operator that closes it")]
    fn a_carried_hint_the_operator_does_not_meet_has_no_proof() {
        let first = leaf(
            0,
            "/F1 12 Tf (a)  T",
            "d ".as_bytes(),
            false,
            SCAN_START,
            MAX_FONTS,
            plain(),
            0,
            "a".as_bytes(),
            [H_NONE, H_TJ],
            0,
        );
        let _ = leaf(
            84,
            "d ET",
            [0, 0],
            true,
            first.state_out,
            first.font_out,
            plain(),
            97,
            [0; 0],
            [H_TJ, H_NONE, H_NONE],
            0,
        );
    }

    /// The cut falls inside a kern. Its integer part is carried, and the gap it owes is put before
    /// the next glyph by the second leaf, which reads the last drawn byte out of its text halo.
    #[test]
    fn a_kern_cut_in_two_still_owes_its_gap() {
        let first = leaf(
            0,
            "/F1 9 Tf [(a)-40",
            "0(".as_bytes(),
            false,
            SCAN_START,
            MAX_FONTS,
            plain(),
            0,
            "a".as_bytes(),
            [H_NONE, H_TJ],
            0,
        );
        assert_eq(first.state_out.mode, M_NUM);
        assert(first.state_out.num_neg);
        assert_eq(first.state_out.num_int, 40);
        let second = leaf(
            48,
            "0(b)] TJ ET",
            [0, 0],
            true,
            first.state_out,
            first.font_out,
            plain(),
            97,
            " b".as_bytes(),
            [H_TJ, H_NONE, H_NONE],
            0,
        );
        assert_eq(second.text_len, 2);
    }

    /// `EI` opens the second leaf, and the space that makes it stand alone is the first leaf's
    /// last byte, read through the one-byte halo.
    #[test]
    fn an_inline_image_cut_before_its_end_still_ends() {
        let first = leaf(
            0,
            "BI /W 2 ID (((\\ ",
            "EI".as_bytes(),
            false,
            SCAN_START,
            MAX_FONTS,
            plain(),
            0,
            [0; 0],
            [H_NONE, H_NONE],
            0,
        );
        assert_eq(first.state_out.mode, M_IMG_EI);
        let second = leaf(
            32,
            "EI BT /F1 12 Tf ",
            "(T".as_bytes(),
            false,
            first.state_out,
            first.font_out,
            plain(),
            0,
            [0; 0],
            [H_NONE, H_NONE, H_TJ],
            0,
        );
        assert_eq(second.state_out.mode, M_OUT);
        let third = leaf(
            32,
            "(Total) Tj ET",
            [0, 0],
            true,
            second.state_out,
            second.font_out,
            plain(),
            0,
            "Total".as_bytes(),
            [H_TJ, H_NONE, H_NONE],
            0,
        );
        assert_eq(third.text_len, 5);
    }

    /// A composite font's two-byte code cut between its bytes, with the font selected in an
    /// earlier leaf and carried as a slot.
    #[test]
    fn a_two_byte_code_cut_in_two_is_one_glyph() {
        let table = one_font(2, [(0x0003, 55, 500), (0x0004, 56, 500)]);
        let first = leaf(
            0,
            "/F1 12 Tf <00030",
            "00".as_bytes(),
            false,
            SCAN_START,
            MAX_FONTS,
            table,
            0,
            "7".as_bytes(),
            [H_NONE, H_TJ],
            0,
        );
        assert_eq(first.font_out, 0);
        // The odd nibble is held; the code before it was whole.
        assert(first.state_out.hex_have);
        assert(!first.state_out.code_have);
        let second = leaf(
            48,
            "004> Tj ET",
            [0, 0],
            true,
            first.state_out,
            first.font_out,
            table,
            55,
            "8".as_bytes(),
            [H_TJ, H_NONE, H_NONE],
            1,
        );
        assert_eq(second.text_len, 1);
        assert_eq(second.unmapped, 0);
    }

    /// A `Tm` cut between its operands, then a glyph-by-glyph line cut inside its runs: the
    /// operand stack and the pen cross the cuts, and the join between the two glyphs is decided in
    /// the last leaf.
    #[test]
    fn a_matrix_cut_between_its_operands_still_places_the_pen() {
        let first = leaf(
            0,
            "BT /F1 10 Tf 1 0",
            " 0".as_bytes(),
            false,
            SCAN_START,
            MAX_FONTS,
            plain(),
            0,
            [0; 0],
            [H_NONE, H_NONE],
            0,
        );
        assert_eq(first.state_out.mode, M_NUM);
        let second = leaf(
            48,
            " 0 1 40 700 Tm (",
            "a)".as_bytes(),
            false,
            first.state_out,
            first.font_out,
            plain(),
            0,
            [0; 0],
            [H_NONE, H_TJ],
            0,
        );
        assert_eq(second.state_out.mode, M_LIT);
        assert_eq(second.state_out.scale_fx, 1000);
        assert_eq(second.state_out.line_x, 40_000_000_000);
        let third = leaf(
            40,
            "a) Tj 5.5 0 Td (",
            "b)".as_bytes(),
            false,
            second.state_out,
            second.font_out,
            plain(),
            0,
            "a".as_bytes(),
            [H_TJ, H_NONE, H_TJ],
            0,
        );
        assert_eq(third.state_out.drawn_to, 45_000_000_000);
        assert_eq(third.state_out.pen_x, 45_500_000_000);
        let fourth = leaf(
            40,
            "b) Tj ET",
            [0, 0],
            true,
            third.state_out,
            third.font_out,
            plain(),
            97,
            "b".as_bytes(),
            [H_TJ, H_NONE, H_NONE],
            0,
        );
        assert_eq(fourth.text_len, 1);
    }

    /// A leaf that is not the last must own its whole window: a short interior leaf would close
    /// every open token on bytes the stream does not have.
    #[test(should_fail_with = "a leaf that is not the last owns less than its window")]
    fn a_short_leaf_must_be_the_last() {
        let _ = leaf(
            0,
            "BT /F1 12 Tf (a",
            [0, 0],
            false,
            SCAN_START,
            MAX_FONTS,
            plain(),
            0,
            "a".as_bytes(),
            [H_NONE, H_NONE, H_TJ],
            0,
        );
    }
}

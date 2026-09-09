//! The reference's own cases, replayed.
//!
//! `packages/mail-extension/src/invoice/pdfText.ts` is the arbiter. Every content stream here is
//! one it is tested against or one the corpus PDFs actually contain, and the expected text is what
//! it produces. Text is bytes rather than a string literal because the circuit draws '£' as 0xa3
//! and a Noir literal would carry the two UTF-8 bytes instead, which is a different page.

use crate::{CONTENT_MAX_LEN, MAX_CODES, MAX_RUNS, TEXT_MAX_LEN};
use crate::font::{
    FontDef, FontTable, GlyphRow, KEY_END, MAX_FONTS, MAX_GLYPH_ROWS, NAME_OVERLONG, SLOT_NONE,
};
use crate::scan::{H_NONE, H_QUOTE, H_TJ, PageWitness, show_text};

pub fn no_fonts() -> FontTable {
    FontTable {
        fonts: [FontDef { name: 0, width: 1, next_name: 0 }; MAX_FONTS],
        font_count: 0,
        rows: [
            GlyphRow {
                font: 0,
                code: 0,
                out: [0; 2],
                out_len: 0,
                adv: 0,
                has_out: false,
                next_key: 0,
            }; MAX_GLYPH_ROWS
        ],
        row_count: 0,
    }
}

/// One simple font named `/F1`, with the rows given.
pub fn one_font<let R: u32>(width: u32, rows: [(u32, u8, u32); R]) -> FontTable {
    let mut t = no_fonts();
    t.fonts[0] = FontDef { name: 0x4631, width, next_name: NAME_OVERLONG * 2 };
    t.font_count = 1;
    for i in 0..R {
        let (code, out, adv) = rows[i];
        let next = if i + 1 < R {
            rows[i + 1].0 as u64
        } else {
            KEY_END
        };
        t.rows[i] = GlyphRow {
            font: 0,
            code,
            out: [out, 0],
            out_len: 1,
            adv,
            has_out: true,
            next_key: next,
        };
    }
    t.row_count = R;
    t
}

fn content<let N: u32>(source: str<N>) -> BoundedVec<u8, CONTENT_MAX_LEN> {
    let b = source.as_bytes();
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
    font_slot: u32,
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
    PageWitness {
        text: BoundedVec::from_parts(store, T),
        run_hints,
        font_hints: [font_slot; MAX_RUNS],
        glyph_hints,
    }
}

/// `(Total due) Tj` is the shape every producer writes at least once.
#[test]
fn a_literal_string_is_drawn() {
    let drawn = show_text(
        content("BT /F1 12 Tf (Total due) Tj ET"),
        no_fonts(),
        witness(
            "Total due".as_bytes(),
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
            0,
        ),
    );
    assert_eq(drawn.unmapped, 0);
}

/// The pound sign is 0xa3 in WinAnsi, which most producers write as an octal escape.
#[test]
fn an_octal_escape_is_the_byte_the_classifier_matches() {
    let _ = show_text(
        content("BT /F1 12 Tf (\\243760.80) Tj ET"),
        no_fonts(),
        witness(
            [0xa3, 55, 54, 48, 46, 56, 48],
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
            0,
        ),
    );
}

/// A hex string draws the same bytes a literal would.
#[test]
fn a_hex_string_is_drawn() {
    let _ = show_text(
        content("BT /F1 12 Tf <546F74616C> Tj ET"),
        no_fonts(),
        witness("Total".as_bytes(), [H_NONE, H_NONE, H_TJ, H_NONE], [0], 0),
    );
}

/// A kern is a word gap only against the font size. At 12pt a -400 kern moves the pen 4.8 units
/// past a threshold of 2.4, so the three runs land as three words.
#[test]
fn a_large_kern_reads_as_a_word_gap() {
    let _ = show_text(
        content("BT /F1 12 Tf [(Total)-400(due)-400(\\243760.80)] TJ ET"),
        no_fonts(),
        witness(
            [84, 111, 116, 97, 108, 32, 100, 117, 101, 32, 0xa3, 55, 54, 48, 46, 56, 48],
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
            0,
        ),
    );
}

/// A trailing kern ends a number and its enclosing array on the one `]` byte. That is the densest
/// byte the grammar allows, and the operand stack still moves once.
#[test]
fn an_array_ending_in_a_kern_closes_both_on_one_byte() {
    let _ = show_text(
        content("BT /F1 12 Tf [(Total)-400(due)-400] TJ ET"),
        no_fonts(),
        witness(
            [84, 111, 116, 97, 108, 32, 100, 117, 101],
            [H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
            0,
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
        no_fonts(),
        witness(
            [84, 111, 116, 97, 108, 10, 84, 111, 32, 116, 97, 108],
            [
                H_NONE, H_NONE, H_NONE, H_TJ, H_NONE, H_TJ, H_NONE, H_NONE, H_NONE, H_NONE, H_TJ,
                H_NONE, H_TJ, H_NONE,
            ],
            [0],
            0,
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
            0,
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
            0,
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
        witness([55, 56], [H_NONE, H_NONE, H_TJ, H_NONE], [0, 1], 0),
    );
}

/// A tagged PDF emits `<</MCID 0>>BDC` per paragraph. Reading it as a hex string pushes junk that
/// the next show operator draws.
#[test]
fn a_marked_content_dictionary_draws_nothing() {
    let _ = show_text(
        content("/NonStruct <</MCID 0 >>BDC BT /F1 12 Tf (Total) Tj ET"),
        no_fonts(),
        witness(
            "Total".as_bytes(),
            [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
            0,
        ),
    );
}

/// The bytes between `ID` and `EI` are image samples. Tokenising them derails the scan for the
/// rest of the page: one unbalanced `(` swallows every figure after it.
#[test]
fn an_inline_image_is_skipped_whole() {
    let _ = show_text(
        content("BI /W 2 ID (((\\ EI BT /F1 12 Tf (Total) Tj ET"),
        no_fonts(),
        witness(
            "Total".as_bytes(),
            [H_NONE, H_NONE, H_NONE, H_TJ, H_NONE],
            [0],
            0,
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
            0,
        ),
    );
}

/// `'` moves to the next line before it draws, so its text opens a line of its own.
#[test]
fn a_quote_operator_opens_a_line() {
    let _ = show_text(
        content("BT /F1 12 Tf 14 TL (one) Tj (two) ' ET"),
        no_fonts(),
        witness(
            [111, 110, 101, 10, 116, 119, 111],
            [H_NONE, H_NONE, H_NONE, H_TJ, H_QUOTE, H_NONE],
            [0],
            0,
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
        no_fonts(),
        witness([0; 0], [H_NONE, H_NONE, H_NONE, H_NONE], [0], 0),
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
        witness([55], [H_NONE, H_NONE, H_TJ, H_NONE], [1], 0),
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
        witness([65], [H_NONE, H_NONE, H_TJ, H_NONE], [SLOT_NONE], 0),
    );
}

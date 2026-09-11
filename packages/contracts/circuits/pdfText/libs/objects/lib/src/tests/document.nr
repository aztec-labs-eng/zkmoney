//! Whole documents, built from parts: the shapes the corpus has, and the moves a prover would make.

use crate::document::{CMAP_B, CMAP_C, CMAP_P, CMAP_T, prove};
use crate::tests::fixture::{builder, Builder, stored, witness};
use inflate::InflateWitness;
use pdf_text::font::{DEFAULT_ADV, row_key, table_commit};
use poseidon::poseidon2::Poseidon2;

global CONTENT: [u8; 24] = [
    66, 84, 32, 47, 70, 49, 32, 49, 50, 32, 84, 102, 32, 40, 84, 111, 116, 97, 108, 41, 32, 84, 106, 0,
];

/// The Harbour Freight shape: two pages under one node whose inline `/Resources` both inherit, two
/// Type1 fonts with `/WinAnsiEncoding` and no `/ToUnicode`, a classic cross-reference table.
fn harbour_freight_shape() -> Builder {
    let mut b = builder();
    b.text("%PDF-1.7\n");
    b.obj(1);
    b.text("<< /Type /Catalog\n/Pages 3 0 R >>");
    b.endobj();
    b.obj(3);
    b.text("<< /Type /Pages\n/Kids [6 0 R\n19 0 R\n]\n/Count 2\n/Resources <<\n/ProcSet 4 0 R\n/Font << \n/F1 8 0 R\n/F2 9 0 R\n>>\n>>\n/MediaBox [0.000 0.000 595.280 841.890]\n >>");
    b.endobj();
    b.obj(6);
    b.text("<< /Type /Page\n/MediaBox [0.000 0.000 595.280 841.890]\n/Parent 3 0 R\n/Annots [ 10 0 R 12 0 R ]\n/Contents 7 0 R\n>>");
    b.endobj();
    b.stream(7, CONTENT, 23);
    b.obj(8);
    b.text("<< /Type /Font\n/Subtype /Type1\n/Name /F1\n/BaseFont /Helvetica\n/Encoding /WinAnsiEncoding\n>>");
    b.endobj();
    b.obj(9);
    b.text("<< /Type /Font\n/Subtype /Type1\n/Name /F2\n/BaseFont /Helvetica-Bold\n/Encoding /WinAnsiEncoding\n>>");
    b.endobj();
    b.obj(19);
    b.text("<< /Type /Page\n/MediaBox [0.000 0.000 595.280 841.890]\n/Parent 3 0 R\n/Contents 20 0 R\n>>");
    b.endobj();
    b.stream(20, CONTENT, 23);
    b.finish(20, 1);
    b
}

#[test]
fn two_pages_inherit_one_font_map_and_fold_in_order() {
    let mut w = witness(harbour_freight_shape());
    w.content_commit = [11, 22];
    let claim = prove(w);
    assert_eq(claim.page_count, 2);
    // The fold: "pages", then each page's content and the one table.
    let mut acc: Field = 0x7061676573;
    acc = Poseidon2::hash([acc, 11, claim.fonts_commit], 3);
    acc = Poseidon2::hash([acc, 22, claim.fonts_commit], 3);
    assert_eq(claim.pages_commit, acc);
    assert_eq(claim.content_len[0], 23);
    assert_eq(claim.content_len[1], 23);
}

/// A composite font with a `bfrange` CMap and a Type 3 font with `/Differences`.
fn fonts_shape() -> (Builder, InflateWitness<CMAP_C, CMAP_P, CMAP_T, CMAP_B>) {
    let cmap = "1 beginbfrange\n<0010> <0012> <0031>\nendbfrange\n";
    let cb = cmap.as_bytes();
    let mut padded: [u8; 64] = [0; 64];
    for i in 0..cb.len() {
        padded[i] = cb[i];
    }
    let (cw, cbytes, clen) = stored::<CMAP_C, CMAP_P, CMAP_T, CMAP_B, 64>(padded, cb.len());
    let mut b = builder();
    b.text("%PDF-1.6\n");
    b.obj(10);
    b.text("<<\n/Type /Catalog\n/Pages 9 0 R\n/Version /1.7\n>>");
    b.endobj();
    b.obj(9);
    b.text("<</Type /Pages /Count 1 /Kids [2 0 R ] /Marked true >>");
    b.endobj();
    b.obj(2);
    b.text("<</Type /Page /Resources <</ProcSet [/PDF /Text ] /ExtGState <</G3 3 0 R >> /Font <</F6 6 0 R /F7 7 0 R >> >> /MediaBox [0 0 595.91998 841.91998 ] /Contents 8 0 R /Tabs /S /Parent 9 0 R >>");
    b.endobj();
    b.obj(6);
    b.text("<</Type /Font /Subtype /Type0 /BaseFont /AAAAAA+ArialMT /Encoding /Identity-H /DescendantFonts [13 0 R ] /ToUnicode 14 0 R >>");
    b.endobj();
    b.obj(7);
    b.text("<</Type/Font/Subtype/Type3/Encoding<</Differences[0/g0/g100 32 /space/sterling 55 /seven /uni0038]>>>>");
    b.endobj();
    b.stream(8, CONTENT, 23);
    b.stream(14, cbytes, clen);
    b.finish(14, 10);
    (b, cw)
}

/// The table's rows are what the file says, code by code: the CMap's destination first, then
/// the glyph name's code point, a subset name drawing nothing. The claim's commit is over them.
#[test]
fn the_table_is_the_cmap_then_the_differences() {
    let (b, cw) = fonts_shape();
    let mut w = witness(b);
    w.cmaps[0] = cw;
    let claim = prove(w);
    assert_eq(claim.page_count, 1);
    // Safety: a test reading the planner's own table back.
    let plan = unsafe { crate::plan::plan_document(w) };
    let t = plan.table;
    assert_eq(t.font_count, 2);
    assert_eq((t.fonts[0].name, t.fonts[0].width), (0x4636, 2));
    assert_eq((t.fonts[1].name, t.fonts[1].width), (0x4637, 1));
    // F6: codes 0x10..0x12 draw '1'..'3', which WinAnsi would not, so they are one range row.
    let r6 = t.rows[0];
    assert_eq((r6.key, r6.span, r6.out[0], r6.out_len, r6.adv), (row_key(0, 0x10), 2, 0x31, 1, DEFAULT_ADV));
    // F7: g0 and g100 draw nothing, as WinAnsi does for codes 0 and 1; space, seven and uni0038
    // draw what WinAnsi draws; only sterling at code 33 is a row.
    let r7 = t.rows[1];
    assert_eq((r7.key, r7.span, r7.out[0], r7.out_len), (row_key(1, 33), 0, 0xa3, 1));
    assert(r7.has_out);
    assert_eq(t.row_count, 2);
    assert_eq(claim.fonts_commit, table_commit(t));
}

/// Find `needle` in the built file. A hint for the tests below; what they assert is the refusal.
unconstrained fn find<let N: u32>(b: Builder, needle: str<N>) -> u32 {
    let n = needle.as_bytes();
    let mut at = 0;
    for i in 0..b.len {
        let mut same = true;
        for j in 0..N {
            same = same & (b.bytes[i + j] == n[j]);
        }
        if same {
            at = i;
        }
    }
    at
}

/// A `/Kids` entry naming an object the file does not define is a walk that stops at its header.
#[test(should_fail_with = "object header names another object")]
fn a_kid_the_file_does_not_define_has_no_proof() {
    let b = harbour_freight_shape();
    let mut w = witness(b);
    // Safety: a test locating the bytes it corrupts.
    let at = unsafe { find(b, "19 0 R") };
    w.file[at] = 50;
    let _ = prove(w);
}

/// A font the page names that is not in the file is refused at its header, not read as WinAnsi.
#[test(should_fail_with = "object header names another object")]
fn a_font_the_file_does_not_define_has_no_proof() {
    let b = harbour_freight_shape();
    let mut w = witness(b);
    // Safety: a test locating the bytes it corrupts.
    let at = unsafe { find(b, "/F2 9 0 R") };
    w.file[at + 4] = 52;
    let _ = prove(w);
}

/// A CMap witness whose plaintext is not what the stream holds is refused by the inflate walk.
#[test(should_fail_with = "plaintext byte is not what the token says")]
fn a_cmap_cannot_be_restated() {
    let (b, mut cw) = fonts_shape();
    cw.p[20] = cw.p[20] + 1;
    let mut w = witness(b);
    w.cmaps[0] = cw;
    let _ = prove(w);
}

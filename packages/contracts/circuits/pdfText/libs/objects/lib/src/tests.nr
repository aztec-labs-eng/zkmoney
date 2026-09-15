mod document;
mod draws;
mod fixture;
mod fold;
mod xref;

#[test(should_fail_with = "tokens do not tile the bytes")]
fn escaped_security_relevant_dictionary_names_are_refused() {
    let w: [u8; 64] = window("<</Encr#79pt 2 0 R/Root 1 0 R>>");
    let _ = scan::<64, 16>(w, F_TOP, K_OTHER, true);
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn nonzero_reference_generations_are_refused() {
    let w: [u8; 64] = window("<</Contents 2 1 R>>");
    let _ = scan::<64, 16>(w, F_TOP, K_OTHER, true);
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn reference_arrays_cannot_drop_an_unfinished_reference() {
    let w: [u8; 64] = window("<</Kids [2 0 R 3 0]>>");
    let _ = scan::<64, 16>(w, F_TOP, K_KIDS, true);
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn references_cannot_reinterpret_three_numbers() {
    let w: [u8; 64] = window("<</Contents 9 2 0 R>>");
    let _ = scan::<64, 16>(w, F_TOP, K_OTHER, true);
}

use crate::dict::{
    Dict, F_ANNOTS, F_FONTMAP, F_TOP, K_ANNOTS, K_COLUMNS, K_CONTENTS, K_DECODE_PARMS, K_DESCENDANT_FONTS,
    K_DIFFERENCES, K_ENCODING, K_FILTER, K_FONT, K_INDEX, K_KIDS, K_LENGTH, K_OTHER, K_PATTERN,
    K_PREDICTOR, K_RESOURCES, K_SUBTYPE, K_TO_UNICODE, K_TYPE, K_W, K_XOBJECT, scan, V_ARR, V_DICT,
    V_NAME, V_NONE, V_NUM, V_REF,
};
use crate::bytes::pack;

fn window<let W: u32, let N: u32>(source: str<N>) -> [u8; W] {
    let b = source.as_bytes();
    let mut all: [u8; W] = [0; W];
    for i in 0..N {
        all[i] = b[i];
    }
    all
}

fn key(d: Dict, k: u32) -> (u8, u32, Field) {
    (d.kind[k], d.num[k], d.name[k])
}

/// What `steps::visit` refuses a page for: text drawn through streams no lane reads.
#[test]
fn a_page_states_what_it_draws_through() {
    let w: [u8; 192] = window("<< /Type /Page\n/Annots [11 0 R]\n/Resources << /Font << /F1 8 0 R >> /XObject << /X0 12 0 R >> /Pattern << /P0 13 0 R >> >>\n/Contents 7 0 R\n>>");
    let (d, _) = scan::<192, 64>(w, F_TOP, K_CONTENTS, true);
    assert_eq(d.kind[K_ANNOTS], V_ARR);
    assert_eq(d.kind[K_XOBJECT], V_DICT);
    assert_eq(d.kind[K_PATTERN], V_DICT);
    assert_eq(d.font_count, 1);
}

#[test]
fn a_page_dictionary_states_its_keys() {
    let w: [u8; 192] = window("<< /Type /Page\n/MediaBox [0.000 0.000 595.280 841.890]\n/Parent 3 0 R\n/Resources << /Font << /F1 8 0 R /F2 9 0 R >> >>\n/Contents 7 0 R\n>>\nstream");
    let (d, end) = scan::<192, 64>(w, F_TOP, K_CONTENTS, true);
    assert_eq(key(d, K_TYPE), (V_NAME, 0, comptime { pack("Page") }));
    assert_eq(key(d, K_CONTENTS), (V_REF, 7, 0));
    assert_eq(key(d, K_RESOURCES), (V_DICT, 0, 0));
    assert_eq(key(d, K_FONT), (V_DICT, 0, 0));
    assert_eq(d.font_count, 2);
    assert_eq((d.font_name[0], d.font_obj[0]), (0x4631, 8));
    assert_eq((d.font_name[1], d.font_obj[1]), (0x4632, 9));
    assert_eq(d.arr_len, 0);
    assert_eq(d.kind[K_KIDS], V_NONE);
    assert_eq(w[end - 1], 62);
    assert_eq(w[end - 2], 62);
    assert_eq(w[end + 1], 115);
}

/// `/Kids` is the one array a page-tree node's scan captures, element by element.
#[test]
fn a_pages_node_lists_its_kids_in_order() {
    let w: [u8; 128] = window("<< /Type /Pages\n/Kids [6 0 R\n19 0 R\n]\n/Count 2\n/Resources <<\n/ProcSet 4 0 R\n/Font << \n/F1 8 0 R\n>>\n>>\n >>\n");
    let (d, _) = scan::<128, 48>(w, F_TOP, K_KIDS, true);
    assert_eq(key(d, K_TYPE), (V_NAME, 0, comptime { pack("Pages") }));
    assert_eq(key(d, K_KIDS), (V_ARR, 0, 0));
    assert_eq(d.arr_len, 2);
    assert_eq((d.arr_kind[0], d.arr_val[0]), (V_REF, 6));
    assert_eq((d.arr_kind[1], d.arr_val[1]), (V_REF, 19));
    assert_eq(d.font_count, 1);
    assert_eq((d.font_name[0], d.font_obj[0]), (0x4631, 8));
}

/// The Lexware shape: no space after `<<`, `/Font` two dictionaries down, and keys this reader
/// does not know in between.
#[test]
fn an_inline_resources_dictionary_yields_its_font_map() {
    let w: [u8; 256] = window("<</Type /Page /Resources <</ProcSet [/PDF /Text /ImageB /ImageC /ImageI ] /ExtGState <</G3 3 0 R >> /XObject <</X4 4 0 R >> /Font <</F6 6 0 R /F7 7 0 R >> >> /MediaBox [0 0 595.91998 841.91998 ] /Contents 8 0 R /Tabs /S /Parent 9 0 R >> <</ca 1");
    let (d, _) = scan::<256, 96>(w, F_TOP, K_CONTENTS, true);
    assert_eq(key(d, K_CONTENTS), (V_REF, 8, 0));
    assert_eq(d.font_count, 2);
    assert_eq((d.font_name[0], d.font_obj[0]), (0x4636, 6));
    assert_eq((d.font_name[1], d.font_obj[1]), (0x4637, 7));
    assert_eq(d.arr_len, 0);
}

/// A composite font: its encoding is a name and its descendants are an array of one reference.
#[test]
fn a_type0_font_dictionary() {
    let w: [u8; 160] = window("<</Name/F-0/Type/Font/Subtype/Type0/BaseFont/SUBSET+ArialUnicodeMS/Encoding/Identity-H/ToUnicode 18 0 R/DescendantFonts[15 0 R]>>\nendobj");
    let (d, _) = scan::<160, 48>(w, F_TOP, K_DESCENDANT_FONTS, true);
    assert_eq(key(d, K_SUBTYPE), (V_NAME, 0, comptime { pack("Type0") }));
    assert_eq(key(d, K_ENCODING), (V_NAME, 0, comptime { pack("Identity-H") }));
    assert_eq(key(d, K_TO_UNICODE), (V_REF, 18, 0));
    assert_eq(key(d, K_DESCENDANT_FONTS), (V_ARR, 0, 0));
    assert_eq(d.arr_len, 1);
    assert_eq((d.arr_kind[0], d.arr_val[0]), (V_REF, 15));
}

/// An inline `/Encoding` dictionary: its `/Type` is not the font's, and each `/Differences` name
/// lands on the code the last number set.
#[test]
fn an_inline_encoding_yields_its_differences() {
    let w: [u8; 160] = window("<</Type/Font/Subtype/Type3/Encoding<</Type/Encoding/Differences[0/g0/g100 32 /space/sterling]>>/FontMatrix[0.001 0 0 0.001 0 0]>>");
    let (d, _) = scan::<160, 64>(w, F_TOP, K_OTHER, true);
    assert_eq(key(d, K_TYPE), (V_NAME, 0, comptime { pack("Font") }));
    assert_eq(key(d, K_ENCODING), (V_DICT, 0, 0));
    assert_eq(key(d, K_DIFFERENCES), (V_ARR, 0, 0));
    assert_eq(d.diff_count, 4);
    assert_eq((d.diff_code[0], d.diff_name[0], d.diff_len[0]), (0, comptime { pack("g0") }, 2));
    assert_eq((d.diff_code[1], d.diff_name[1], d.diff_len[1]), (1, comptime { pack("g100") }, 4));
    assert_eq((d.diff_code[2], d.diff_name[2], d.diff_len[2]), (32, comptime { pack("space") }, 5));
    assert_eq((d.diff_code[3], d.diff_name[3], d.diff_len[3]), (33, comptime { pack("sterling") }, 8));
}

/// An XRef stream's dictionary: its widths, its index pairs and its predictor, which is read only
/// inside `/DecodeParms`.
#[test]
fn an_xref_stream_dictionary_states_its_rows() {
    let w: [u8; 192] = window("<</Type/XRef/Size 37/W[1 2 1]/Index[0 5 30 7]/Root 1 0 R/Predictor 9/DecodeParms<</Columns 4/Predictor 12>>/Filter/FlateDecode/Length 87>>\nstream");
    let (d, _) = scan::<192, 64>(w, F_TOP, K_OTHER, true);
    assert_eq(key(d, K_W), (V_ARR, 0, 0));
    assert_eq((d.xw_len, d.xw[0], d.xw[1], d.xw[2]), (3, 1, 2, 1));
    assert_eq(key(d, K_INDEX), (V_ARR, 0, 0));
    assert_eq((d.xindex_len, d.xindex[0], d.xindex[1], d.xindex[2], d.xindex[3]), (4, 0, 5, 30, 7));
    assert_eq(key(d, K_DECODE_PARMS), (V_DICT, 0, 0));
    assert_eq(key(d, K_PREDICTOR), (V_NUM, 12, 0));
    assert_eq(key(d, K_COLUMNS), (V_NUM, 4, 0));
    assert_eq(key(d, K_LENGTH), (V_NUM, 87, 0));
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn an_xref_stream_width_that_is_not_a_number_is_refused() {
    let w: [u8; 64] = window("<</W[1 /Two 1]/Size 3>>");
    let _ = scan::<64, 16>(w, F_TOP, K_OTHER, true);
}

/// A stream's dictionary, in the two spacings producers write, with a comment and a string
/// holding the bytes that would close it.
#[test]
fn a_stream_dictionary_with_noise() {
    let w: [u8; 128] = window("<< /Filter /FlateDecode % a comment >> here\n/Length 1380 /Note (not >> the end\\) still) >>\nstream\n");
    let (d, end) = scan::<128, 32>(w, F_TOP, K_OTHER, true);
    assert_eq(key(d, K_LENGTH), (V_NUM, 1380, 0));
    assert_eq(key(d, K_FILTER), (V_NAME, 0, comptime { pack("FlateDecode") }));
    assert_eq(w[end + 1], 115);
}

/// A font map read through a reference is a dictionary whose every key is a resource name.
#[test]
fn a_font_map_object() {
    let w: [u8; 64] = window("<< /TT2 12 0 R /G3 14 0 R >>");
    let (d, _) = scan::<64, 16>(w, F_FONTMAP, K_OTHER, true);
    assert_eq(d.font_count, 2);
    assert_eq((d.font_name[0], d.font_obj[0]), (0x545432, 12));
    assert_eq((d.font_name[1], d.font_obj[1]), (0x4733, 14));
}

/// Sixteen fonts in one map, and a seventeenth has no proof.
#[test]
fn a_font_map_holds_sixteen_fonts() {
    let w: [u8; 192] = window("<</F1 1 0 R/F2 2 0 R/F3 3 0 R/F4 4 0 R/F5 5 0 R/F6 6 0 R/F7 7 0 R/F8 8 0 R/F9 9 0 R/F10 10 0 R/F11 11 0 R/F12 12 0 R/F13 13 0 R/F14 14 0 R/F15 15 0 R/F16 16 0 R>>");
    let (d, _) = scan::<192, 80>(w, F_FONTMAP, K_OTHER, true);
    assert_eq(d.font_count, 16);
    assert_eq((d.font_name[0], d.font_obj[0]), (0x4631, 1));
    assert_eq((d.font_name[15], d.font_obj[15]), (0x463136, 16));
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn a_seventeenth_font_has_no_proof() {
    let w: [u8; 192] = window("<</F1 1 0 R/F2 2 0 R/F3 3 0 R/F4 4 0 R/F5 5 0 R/F6 6 0 R/F7 7 0 R/F8 8 0 R/F9 9 0 R/F10 10 0 R/F11 11 0 R/F12 12 0 R/F13 13 0 R/F14 14 0 R/F15 15 0 R/F16 16 0 R/F17 17 0 R>>");
    let _ = scan::<192, 80>(w, F_FONTMAP, K_OTHER, true);
}

/// An `/Annots` array read through a reference is the array object itself.
#[test]
fn an_annots_array_object_lists_its_annotations() {
    let w: [u8; 64] = window("[11 0 R\n12 0 R]\nendobj");
    let (d, _) = scan::<64, 16>(w, F_ANNOTS, K_OTHER, true);
    assert_eq(d.annot_count, 2);
    assert_eq((d.annot_obj[0], d.annot_obj[1]), (11, 12));
    assert_eq(d.kind[K_ANNOTS], V_NONE);
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn a_dictionary_is_not_an_annots_array() {
    let w: [u8; 64] = window("<</Annots [11 0 R]>>");
    let _ = scan::<64, 16>(w, F_ANNOTS, K_OTHER, true);
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn an_array_is_not_a_dictionary() {
    let w: [u8; 64] = window("[11 0 R]");
    let _ = scan::<64, 16>(w, F_TOP, K_OTHER, true);
}

/// The facts are derived, so a lie has to be a lie about the bytes: the tokens the hint derives
/// are checked against them.
#[test(should_fail_with = "dictionary is not what was stated")]
fn a_key_written_twice_is_refused() {
    let w: [u8; 64] = window("<</Type/Font/Type/Font>>");
    let _ = scan::<64, 16>(w, F_TOP, K_OTHER, true);
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn a_dictionary_that_does_not_close_is_refused() {
    let w: [u8; 64] = window("<</Type/Font/ToUnicode 18 0 R");
    let _ = scan::<64, 16>(w, F_TOP, K_OTHER, true);
}

#[test(should_fail_with = "dictionary is not what was stated")]
fn a_key_without_a_value_is_refused() {
    let w: [u8; 64] = window("<</Type/Font/ToUnicode>>");
    let _ = scan::<64, 16>(w, F_TOP, K_OTHER, true);
}

// ------------------------------------------------------------------------ tokens

use crate::tokens::{T_ACLOSE, T_AOPEN, T_DCLOSE, T_DOPEN, T_NAME, T_NUM, T_WORD, Tokens, verify};

/// A token list the bytes do not support has no proof, however it is stated.
#[test(should_fail_with = "tokens do not tile the bytes")]
fn a_name_cannot_be_split_in_two() {
    let w: [u8; 32] = window("<</Type/Font>>");
    let mut t = Tokens { kind: [0; 8], at: [0; 8], len: [0; 8], val: [0; 8], count: 5 };
    t.kind[0] = T_DOPEN;
    t.at[0] = 0;
    t.len[0] = 2;
    t.kind[1] = T_NAME;
    t.at[1] = 2;
    t.len[1] = 3;
    t.val[1] = comptime { pack("Ty") };
    t.kind[2] = T_WORD;
    t.at[2] = 5;
    t.len[2] = 2;
    t.val[2] = comptime { pack("pe") };
    t.kind[3] = T_NAME;
    t.at[3] = 7;
    t.len[3] = 5;
    t.val[3] = comptime { pack("Font") };
    t.kind[4] = T_DCLOSE;
    t.at[4] = 12;
    t.len[4] = 2;
    let _ = verify::<32, 8>(w, t, true);
}

#[test(should_fail_with = "tokens do not tile the bytes")]
fn a_token_cannot_be_hidden_between_tokens() {
    let w: [u8; 32] = window("<</A 1 2>>");
    let mut t = Tokens { kind: [0; 8], at: [0; 8], len: [0; 8], val: [0; 8], count: 4 };
    t.kind[0] = T_DOPEN;
    t.at[0] = 0;
    t.len[0] = 2;
    t.kind[1] = T_NAME;
    t.at[1] = 2;
    t.len[1] = 2;
    t.val[1] = 65;
    t.kind[2] = T_NUM;
    t.at[2] = 5;
    t.len[2] = 1;
    t.val[2] = 1;
    t.kind[3] = T_DCLOSE;
    t.at[3] = 8;
    t.len[3] = 2;
    let _ = verify::<32, 8>(w, t, true);
}

#[test(should_fail_with = "tokens do not tile the bytes")]
fn a_string_cannot_be_ended_early() {
    let w: [u8; 32] = window("[(a)b)]");
    let mut t = Tokens { kind: [0; 8], at: [0; 8], len: [0; 8], val: [0; 8], count: 4 };
    t.kind[0] = T_AOPEN;
    t.at[0] = 0;
    t.len[0] = 1;
    t.kind[1] = T_LIT_K;
    t.at[1] = 1;
    t.len[1] = 5;
    t.kind[2] = T_ACLOSE;
    t.at[2] = 6;
    t.len[2] = 1;
    t.count = 3;
    // A literal string of five bytes `(a)b)` closes at its third byte, not its fifth.
    let _ = verify::<32, 8>(w, t, true);
}

global T_LIT_K: u8 = 4;

// ------------------------------------------------------------------------ names

use crate::names::{glyph_name, NAME_BYTES, project, project_units};
use crate::glyphlist::{GLYPH_COUNT, GLYPHS};

fn name_bytes<let N: u32>(s: str<N>) -> [u8; NAME_BYTES] {
    let b = s.as_bytes();
    let mut out: [u8; NAME_BYTES] = [0; NAME_BYTES];
    for i in 0..N {
        out[i] = b[i];
    }
    out
}

/// The slot a name sits at, or the slot it would sit after. Unconstrained: a hint.
unconstrained fn glyph_slot(hi: u64, lo: u64) -> u32 {
    let mut slot: u32 = 0xffffffff;
    for i in 0..GLYPH_COUNT {
        let (g_hi, g_lo, _) = GLYPHS[i];
        if (g_hi < hi) | ((g_hi == hi) & (g_lo <= lo)) {
            slot = i;
        }
    }
    slot
}

fn halves<let N: u32>(s: str<N>) -> (u64, u64) {
    let b = name_bytes(s);
    let mut hi: u64 = 0;
    for i in 0..8 {
        hi = hi * 256 + b[i] as u64;
    }
    let mut lo: u64 = 0;
    for i in 8..15 {
        lo = lo * 256 + b[i] as u64;
    }
    (hi, lo)
}

fn pack_rt<let N: u32>(s: str<N>) -> Field {
    let b = s.as_bytes();
    let mut acc: Field = 0;
    for i in 0..N {
        acc = acc * 256 + b[i] as Field;
    }
    acc
}

fn resolve<let N: u32>(s: str<N>) -> (u32, bool) {
    let (hi, lo) = halves(s);
    // Safety: the slot is a hint `glyph_name` checks against the sorted list.
    let slot = unsafe { glyph_slot(hi, lo) };
    glyph_name(pack_rt(s), N, name_bytes(s), slot, true)
}

#[test]
fn glyph_names_that_carry_money_resolve() {
    assert_eq(resolve("sterling"), (0xa3, true));
    assert_eq(resolve("Euro"), (0x20ac, true));
    assert_eq(resolve("seven"), (0x37, true));
    assert_eq(resolve("period"), (0x2e, true));
    assert_eq(resolve("comma"), (0x2c, true));
    assert_eq(resolve("A"), (0x41, true));
    assert_eq(resolve("zero"), (0x30, true));
    assert_eq(resolve("germandbls"), (0xdf, true));
    assert_eq(resolve("quotedblright"), (0x201d, true));
}

/// A subset font's `/g100` is in no list, and the neighbourhood says so.
#[test]
fn a_subset_glyph_name_is_provably_unmapped() {
    assert_eq(resolve("g100"), (0, false));
    assert_eq(resolve("g0"), (0, false));
    assert_eq(resolve("zzz"), (0, false));
    assert_eq(resolve("0"), (0, false));
}

#[test]
fn a_uni_name_is_read_from_its_digits() {
    assert_eq(resolve("uni00A3"), (0xa3, true));
    assert_eq(resolve("uni20ac"), (0x20ac, true));
    assert_eq(resolve("uniquex"), (0, false));
}

#[test(should_fail_with = "glyph slot does not witness the name")]
fn a_glyph_name_cannot_be_declared_absent() {
    let _ = glyph_name(comptime { pack("seven") }, 5, name_bytes("seven"), 0, true);
}

#[test]
fn the_projection_agrees_with_winansi() {
    assert_eq(project(0x41), 0x41);
    assert_eq(project(0xa3), 0xa3);
    assert_eq(project(0x20ac), 0x80);
    assert_eq(project(0x2019), 0x92);
    assert_eq(project(0x2013), 0x2d);
    assert_eq(project(0x2022), 0);
    assert_eq(project(0x7f), 0);
    assert_eq(project(0x80), 0);
    assert_eq(project(0), 0);
    assert_eq(project_units(0x0041, 1), ([0x41, 0, 0], 1));
    assert_eq(project_units(0x00660069, 2), ([0x66, 0x69, 0], 2));
    assert_eq(project_units(0x006600660069, 3), ([0x66, 0x66, 0x69], 3));
    assert_eq(project_units(0xd83dde00, 2), ([0, 0, 0], 0));
    assert_eq(project_units(0x2022, 1), ([0, 0, 0], 0));
}

// ------------------------------------------------------------------------ cmap

use crate::cmap::scan as scan_cmap;

/// The Xero shape: a preamble with a dictionary and strings, a codespace, `bfchar` and `bfrange`.
#[test]
fn a_cmap_declares_its_ranges_in_order() {
    let src = "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo\n<<  /Registry (Adobe)\n/Ordering (UCS)\n/Supplement 0\n>> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n4 beginbfchar\n<01> <00A3>\n<09> <0036>\n<6B> <002C>\n<6C> <002E>\nendbfchar\n1 beginbfrange\n<04> <07> <0031>\nendbfrange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend";
    let w: [u8; 448] = window(src);
    let m = scan_cmap::<448, 96>(w, src.as_bytes().len(), true);
    assert_eq(m.count, 5);
    assert_eq((m.lo[0], m.hi[0], m.dst[0], m.units[0]), (0x01, 0x01, 0x00a3, 1));
    assert_eq((m.lo[1], m.hi[1], m.dst[1], m.units[1]), (0x09, 0x09, 0x0036, 1));
    assert_eq((m.lo[3], m.hi[3], m.dst[3], m.units[3]), (0x6c, 0x6c, 0x002e, 1));
    assert_eq((m.lo[4], m.hi[4], m.dst[4], m.units[4]), (0x04, 0x07, 0x0031, 1));
}

/// Two-byte codes, and the array form of `bfrange`, which is one range per element.
#[test]
fn a_bfrange_array_form_is_one_range_per_element() {
    let src = "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n2 beginbfrange\n<0003> <0004> <0020>\n<0010> <0012> [<0041> <00660069> <20AC>]\nendbfrange\n";
    let w: [u8; 160] = window(src);
    let m = scan_cmap::<160, 32>(w, src.as_bytes().len(), true);
    assert_eq(m.count, 4);
    assert_eq((m.lo[0], m.hi[0], m.dst[0], m.units[0]), (0x0003, 0x0004, 0x0020, 1));
    assert_eq((m.lo[1], m.hi[1], m.dst[1], m.units[1]), (0x0010, 0x0010, 0x0041, 1));
    assert_eq((m.lo[2], m.hi[2], m.dst[2], m.units[2]), (0x0011, 0x0011, 0x00660069, 2));
    assert_eq((m.lo[3], m.hi[3], m.dst[3], m.units[3]), (0x0012, 0x0012, 0x20ac, 1));
}

use crate::table::{derive_rows, hints, justify};
use pdf_text::font::{FontDef, FontTable, GlyphRow, MAX_FONTS, MAX_GLYPH_ROWS};

/// The lowest code declared last: the row hint sorts it to the front, reading the slot before it
/// only while there is one.
#[test]
fn a_two_byte_cmap_declared_out_of_order_justifies_its_rows() {
    let src = "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0010> <0012> <0041>\nendbfrange\n1 beginbfchar\n<0003> <0020>\nendbfchar\n";
    let w: [u8; 160] = window(src);
    let m = scan_cmap::<160, 32>(w, src.as_bytes().len(), true);
    let blank = GlyphRow { key: 0, span: 0, out: [0; 3], out_len: 0, adv: 0, has_out: false, next_key: 0 };
    let mut t = FontTable {
        fonts: [FontDef { name: 0, width: 1 }; MAX_FONTS],
        font_count: 1,
        rows: [blank; MAX_GLYPH_ROWS],
        row_count: 0,
    };
    t.fonts[0] = FontDef { name: 0x4631, width: 2 };
    let d = crate::dict::empty();
    // Safety: `justify` checks every row and citation below.
    let t = unsafe { derive_rows::<1>(t, 1, [m], [d]) };
    assert_eq(t.row_count, 2);
    let h = unsafe { hints(t, 0, m, d) };
    assert_eq(h.n_cmap, 4);
    assert_eq((h.cmap_r[0], h.cmap_k[0]), (1, 0));
    assert_eq((h.cmap_r[3], h.cmap_k[3]), (0, 2));
    justify(t, 0, m, d, h, true);
}

#[test(should_fail_with = "CMap is not what was stated")]
fn a_cmap_section_left_open_is_refused() {
    let src = "1 beginbfchar\n<01> <00A3>\n";
    let w: [u8; 64] = window(src);
    let _ = scan_cmap::<64, 16>(w, src.as_bytes().len(), true);
}

#[test(should_fail_with = "CMap is not what was stated")]
fn a_cmap_line_left_half_written_is_refused() {
    let src = "1 beginbfchar\n<01>\nendbfchar\n";
    let w: [u8; 64] = window(src);
    let _ = scan_cmap::<64, 16>(w, src.as_bytes().len(), true);
}

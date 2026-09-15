use crate::dict::{XINDEX_MAX, XW_MAX};
use crate::source::Source;
use crate::xref::{assert_member, assert_object, finish, IN_OBJSTM, read_stream, read_table, StreamShape, XREF_MAX};

fn source<let L: u32>(text: str<L>) -> Source<256> {
    let mut bytes: [u8; 256] = [0; 256];
    for i in 0..L {
        bytes[i] = text.as_bytes()[i];
    }
    Source::new(bytes, L)
}

fn table() -> Source<256> {
    source("xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000017 00000 n \ntrailer\n")
}

/// Object 0 free, then objects 3 and 4 in a second subsection.
fn two_subsections() -> Source<256> {
    source("xref\n0 1\n0000000000 65535 f \n3 2\n0000000009 00000 n \n0000000017 00000 n \ntrailer\n")
}

/// An update: object 2 moved, object 3 freed.
fn update() -> Source<256> {
    source("xref\n2 2\n0000000050 00000 n \n0000000000 00001 f \ntrailer\n")
}

fn original() -> Source<256> {
    source("xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000017 00000 n \n0000000025 00000 n \ntrailer\n")
}

fn fresh() -> [u32; XREF_MAX] {
    [0; XREF_MAX]
}

fn shape(w: [u32; XW_MAX], index: [u32; XINDEX_MAX], index_len: u32, predictor: u32, columns: u32) -> StreamShape {
    StreamShape { w, w_len: XW_MAX, index, index_len, predictor, columns }
}

#[test]
fn xref_offsets_are_exactly_the_active_definitions() {
    let e = fresh();
    let (e, implied, trailer) = read_table(table(), 0, 100, e, true, true);
    let e = finish(e);
    assert_eq(implied, 3);
    assert_eq(trailer, 69);
    assert_eq((e[0], e[1], e[2], e[3]), (0, 9, 17, 0));
    assert_object(e, 2, 17, true);
}

#[test]
fn a_table_of_two_subsections_places_each_row_by_its_number() {
    let e = fresh();
    let (e, implied, trailer) = read_table(two_subsections(), 0, 100, e, true, true);
    let e = finish(e);
    assert_eq(implied, 5);
    assert_eq(trailer, 73);
    assert_eq((e[0], e[1], e[2], e[3], e[4]), (0, 0, 0, 9, 17));
}

#[test]
fn a_newer_table_overrides_and_frees_what_an_older_one_defined() {
    let e = fresh();
    let (e, implied, _) = read_table(update(), 0, 100, e, true, true);
    assert_eq(implied, 4);
    let (e, _, _) = read_table(original(), 0, 100, e, false, true);
    assert_eq((finish(e)[0], finish(e)[1], finish(e)[2], finish(e)[3]), (0, 9, 50, 0));
}

#[test]
fn an_idle_table_read_records_nothing() {
    let e = fresh();
    let (e, _, _) = read_table(original(), 0, 100, e, false, false);
    assert_eq(e, [0; XREF_MAX]);
}

#[test(should_fail_with = "cross-reference lists an object twice")]
fn a_table_naming_an_object_twice_is_refused() {
    let e = fresh();
    let src = source("xref\n1 1\n0000000009 00000 n \n1 1\n0000000017 00000 n \ntrailer\n");
    let (e, _, _) = read_table(src, 0, 100, e, true, true);
}

#[test(should_fail_with = "object is not the active xref definition")]
fn xref_rejects_an_embedded_or_old_object_header() {
    let e = fresh();
    let (e, _, _) = read_table(table(), 0, 100, e, true, true);
    assert_object(e, 2, 27, true);
}

#[test(should_fail_with = "object is not the active xref definition")]
fn xref_rejects_a_free_or_absent_object() {
    let e = fresh();
    let (e, _, _) = read_table(table(), 0, 100, e, true, true);
    assert_object(e, 3, 17, true);
}

#[test(should_fail_with = "object number exceeds supported xref bounds")]
fn xref_rejects_an_out_of_range_object() {
    assert_object([0; XREF_MAX], XREF_MAX, 1, true);
}

#[test(should_fail_with = "active xref entry has nonzero generation")]
fn xref_rejects_nonzero_generations() {
    let e = fresh();
    let mut src = table();
    src.bytes[44] = 49;
    let (e, _, _) = read_table(src, 0, 100, e, true, true);
}

#[test(should_fail_with = "active xref entry is outside the file")]
fn xref_rejects_offsets_after_the_file() {
    let e = fresh();
    let (e, _, _) = read_table(table(), 0, 16, e, true, true);
}

#[test(should_fail_with = "xref object zero must be free")]
fn xref_rejects_an_active_object_zero() {
    let e = fresh();
    let src = source("xref\n0 1\n0000000009 00000 n \ntrailer\n");
    let (e, _, _) = read_table(src, 0, 100, e, true, true);
}

/// Rows of `/W [1 2 1]`: object 0 free, object 1 at offset 9, object 2 the first member of
/// object stream 5.
fn rows() -> [u8; 32] {
    let mut p: [u8; 32] = [0; 32];
    let bytes = [0, 0, 0, 0, 1, 0, 9, 0, 2, 0, 5, 0];
    for i in 0..12 {
        p[i] = bytes[i];
    }
    p
}

#[test]
fn an_xref_stream_places_offsets_and_members() {
    let e = fresh();
    let mut index: [u32; XINDEX_MAX] = [0; XINDEX_MAX];
    index[1] = 3;
    let e = finish(read_stream(rows(), 12, shape([1, 2, 1], index, 2, 1, 1), 100, e, true));
    assert_eq((e[0], e[1], e[2]), (0, 9, IN_OBJSTM + 5 * 65536));
    assert_object(e, 1, 9, true);
    assert_member(e, 2, 5, 0, true);
}

/// The same rows under PNG Up, each row tagged 2 and stored as its difference from the row above.
#[test]
fn an_xref_stream_under_a_png_predictor_reads_the_same_rows() {
    let e = fresh();
    let mut p: [u8; 32] = [0; 32];
    let bytes = [2, 0, 0, 0, 0, 2, 1, 0, 9, 0, 2, 1, 0, 252, 0];
    for i in 0..15 {
        p[i] = bytes[i];
    }
    let mut index: [u32; XINDEX_MAX] = [0; XINDEX_MAX];
    index[1] = 3;
    let e = finish(read_stream(p, 15, shape([1, 2, 1], index, 2, 12, 4), 100, e, true));
    assert_eq((e[0], e[1], e[2]), (0, 9, IN_OBJSTM + 5 * 65536));
}

/// `/Index [1 1 4 1]`: the two rows name objects 1 and 4.
#[test]
fn an_xref_stream_index_names_the_rows() {
    let e = fresh();
    let mut p: [u8; 32] = [0; 32];
    let bytes = [1, 0, 9, 0, 1, 0, 17, 0];
    for i in 0..8 {
        p[i] = bytes[i];
    }
    let mut index: [u32; XINDEX_MAX] = [0; XINDEX_MAX];
    index[0] = 1;
    index[1] = 1;
    index[2] = 4;
    index[3] = 1;
    let e = finish(read_stream(p, 8, shape([1, 2, 1], index, 4, 1, 1), 100, e, true));
    assert_eq((e[1], e[2], e[3], e[4]), (9, 0, 0, 17));
}

#[test(should_fail_with = "object is not the active xref definition")]
fn a_member_read_at_another_index_is_refused() {
    let e = fresh();
    let mut index: [u32; XINDEX_MAX] = [0; XINDEX_MAX];
    index[1] = 3;
    let e = finish(read_stream(rows(), 12, shape([1, 2, 1], index, 2, 1, 1), 100, e, true));
    assert_member(e, 2, 5, 1, true);
}

#[test(should_fail_with = "object is not the active xref definition")]
fn a_member_read_as_a_file_object_is_refused() {
    let e = fresh();
    let mut index: [u32; XINDEX_MAX] = [0; XINDEX_MAX];
    index[1] = 3;
    let e = finish(read_stream(rows(), 12, shape([1, 2, 1], index, 2, 1, 1), 100, e, true));
    assert_object(e, 2, IN_OBJSTM + 5 * 65536, true);
}

#[test(should_fail_with = "xref stream predictor filter is not None, Sub or Up")]
fn an_xref_stream_under_paeth_is_refused() {
    let e = fresh();
    let mut p: [u8; 32] = [0; 32];
    p[0] = 4;
    let mut index: [u32; XINDEX_MAX] = [0; XINDEX_MAX];
    index[1] = 1;
    let e = finish(read_stream(p, 5, shape([1, 2, 1], index, 2, 12, 4), 100, e, true));
}

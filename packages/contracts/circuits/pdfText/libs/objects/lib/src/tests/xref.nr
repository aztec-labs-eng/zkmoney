use crate::source::Source;
use crate::xref::{assert_object, read, XREF_MAX};

fn table() -> Source<128> {
    let text = "xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000017 00000 n \ntrailer\n";
    let mut bytes: [u8; 128] = [0; 128];
    for i in 0..text.as_bytes().len() {
        bytes[i] = text.as_bytes()[i];
    }
    Source::new(bytes, text.as_bytes().len())
}

#[test]
fn xref_offsets_are_exactly_the_active_definitions() {
    let (offsets, count, trailer) = read(table(), 0, 100);
    assert_eq(count, 3);
    assert_eq(trailer, 69);
    assert_eq((offsets[0], offsets[1], offsets[2], offsets[3]), (0, 9, 17, 0));
    assert_object(offsets, 2, 17, true);
}

#[test(should_fail_with = "object is not the active xref definition")]
fn xref_rejects_an_embedded_or_old_object_header() {
    let (offsets, _, _) = read(table(), 0, 100);
    assert_object(offsets, 2, 27, true);
}

#[test(should_fail_with = "object is not the active xref definition")]
fn xref_rejects_a_free_or_absent_object() {
    let (offsets, _, _) = read(table(), 0, 100);
    assert_object(offsets, 3, 17, true);
}

#[test(should_fail_with = "object number exceeds supported xref bounds")]
fn xref_rejects_an_out_of_range_object() {
    assert_object([0; XREF_MAX], XREF_MAX, 1, true);
}

#[test(should_fail_with = "active xref entry has nonzero generation")]
fn xref_rejects_nonzero_generations() {
    let mut src = table();
    src.bytes[44] = 49;
    let _ = read(src, 0, 100);
}

#[test(should_fail_with = "active xref entry is outside the file")]
fn xref_rejects_offsets_after_the_object_section() {
    let _ = read(table(), 0, 16);
}

#[test(should_fail_with = "xref must have one subsection beginning at zero")]
fn xref_rejects_a_partial_table() {
    let mut src = table();
    src.bytes[5] = 49;
    let _ = read(src, 0, 100);
}

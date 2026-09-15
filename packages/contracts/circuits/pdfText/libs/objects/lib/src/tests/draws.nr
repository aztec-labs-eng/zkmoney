//! The `draws` step over form XObjects: a text-free form is read and its own XObjects stacked, a
//! form that shows text, sits outside the first slot, names a pattern or outruns the inflate bound
//! is refused. Synthetic objects only.

use crate::blocks::{BLOCK, block_hash, DEPTH, file_root, node_hash, Region};
use crate::fold::{DRAW_XOBJECT, empty, push_draw, State};
use crate::plan::Loc;
use crate::steps::{draws, DrawAt, DrawRegions, DRAWS, STM_B, STM_C, STM_P, STM_T, stm_of};
use crate::tests::fixture::{builder, Builder, FILE, stored};
use inflate::InflateWitness;

global BLOCKS: u32 = FILE / BLOCK;

type FormWitness = InflateWitness<STM_C, STM_P, STM_T, STM_B>;

/// Three consecutive blocks from `first`, each with its path to `file_root` over the fixture file.
fn region3(bytes: [u8; FILE], first: u32) -> Region<3> {
    let mut level: [Field; BLOCKS] = [0; BLOCKS];
    for i in 0..BLOCKS {
        let mut b: [u8; BLOCK] = [0; BLOCK];
        for k in 0..BLOCK {
            b[k] = bytes[i * BLOCK + k];
        }
        level[i] = block_hash(b);
    }
    let mut zero = block_hash([0; BLOCK]);
    let mut live = BLOCKS;
    let mut paths: [[Field; DEPTH]; 3] = [[0; DEPTH]; 3];
    for d in 0..DEPTH {
        for j in 0..3 {
            let sib = ((first + j) >> d) ^ 1;
            paths[j][d] = if sib < live { level[sib] } else { zero };
        }
        let mut next: [Field; BLOCKS] = [0; BLOCKS];
        for i in 0..BLOCKS / 2 {
            if 2 * i < live {
                let l = level[2 * i];
                let r = if 2 * i + 1 < live { level[2 * i + 1] } else { zero };
                next[i] = node_hash(l, r);
            }
        }
        level = next;
        zero = node_hash(zero, zero);
        live = (live + 1) / 2;
    }
    let mut blocks: [[u8; BLOCK]; 3] = [[0; BLOCK]; 3];
    for j in 0..3 {
        for k in 0..BLOCK {
            blocks[j][k] = bytes[(first + j) * BLOCK + k];
        }
    }
    Region { first, blocks, paths }
}

fn idle_at() -> DrawAt {
    DrawAt { live: false, num: 0, kind: DRAW_XOBJECT, at: Loc { in_objstm: false, at: 0 } }
}

fn idle_region() -> DrawRegions {
    DrawRegions { object: Region { first: 0, blocks: [[0; BLOCK]; 3], paths: [[0; DEPTH]; 3] } }
}

fn no_form() -> FormWitness {
    let (w, _, _) = stored::<STM_C, STM_P, STM_T, STM_B, 1>([0], 0);
    w
}

/// A stored zlib stream of `content`, as the file carries it and as the step inflates it.
fn form_stream<let N: u32>(content: str<N>) -> (FormWitness, [u8; STM_C], u32) {
    let mut p: [u8; 64] = [0; 64];
    let c = content.as_bytes();
    for i in 0..N {
        p[i] = c[i];
    }
    stored::<STM_C, STM_P, STM_T, STM_B, 64>(p, N)
}

/// A form XObject object: its dictionary with `resources` inline and `declared` as its `/Length`,
/// then `len` bytes of the stored stream.
fn form<let R: u32>(b: &mut Builder, num: u32, resources: str<R>, data: [u8; STM_C], len: u32, declared: u32) {
    b.obj(num);
    b.text("<< /Type /XObject /Subtype /Form /BBox [0 0 300 72] /Matrix [1 0 0 1 0 0] /Resources ");
    b.text(resources);
    b.text(" /Filter /FlateDecode /Length ");
    b.number(declared);
    b.text(" >>\nstream\n");
    b.raw(data, len);
    b.text("\nendstream\nendobj\n");
}

fn image(b: &mut Builder, num: u32) {
    b.obj(num);
    b.text("<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 >>");
    b.endobj();
}

/// Objects 5 (a form drawing image 6), 6 (an image), 7 (a form drawing form 5), 8 (a form that
/// shows text), 10 (a form naming a pattern) and 12 (a form whose length outruns the bound).
fn file() -> (Builder, FormWitness, FormWitness, FormWitness) {
    let (w5, c5, l5) = form_stream("q 300 0 0 72 0 0 cm /Im1 Do Q");
    let (w7, c7, l7) = form_stream("q /Fx Do Q");
    let (w8, c8, l8) = form_stream("BT /F1 9 Tf (x) Tj ET");
    let mut b = builder();
    b.text("%PDF-1.4\n");
    b.obj(1);
    b.text("<< /Type /Catalog /Pages 2 0 R >>");
    b.endobj();
    form(&mut b, 5, "<< /XObject << /Im1 6 0 R >> /ProcSet [/PDF /ImageC] >>", c5, l5, l5);
    image(&mut b, 6);
    form(&mut b, 7, "<< /XObject << /Fx 5 0 R >> >>", c7, l7, l7);
    form(&mut b, 8, "<< /Font << /F1 9 0 R >> >>", c8, l8, l8);
    form(&mut b, 10, "<< /Pattern << /P1 11 0 R >> >>", c5, l5, l5);
    form(&mut b, 12, "<< >>", c5, l5, STM_C + 1);
    b.finish(12, 1);
    (b, w5, w7, w8)
}

/// A state with object `num` on the draw stack, over the fixture file.
fn stacked(b: Builder, num: u32) -> State {
    let mut s = empty();
    s.file_root = file_root(b.bytes);
    s.file_len = b.len;
    for n in 1..13 {
        s.xref_offsets[n] = b.at[n];
    }
    s.draws_acc = push_draw(0, num, DRAW_XOBJECT);
    s.draws_count = 1;
    s
}

fn slot(b: Builder, num: u32) -> (DrawAt, DrawRegions) {
    let at = b.at[num];
    (
        DrawAt { live: true, num, kind: DRAW_XOBJECT, at: Loc { in_objstm: false, at } },
        DrawRegions { object: region3(b.bytes, (at - 1) / BLOCK) },
    )
}

fn one(s: State, b: Builder, num: u32, w: FormWitness) -> State {
    let (a0, r0) = slot(b, num);
    let mut at: [DrawAt; DRAWS] = [idle_at(); DRAWS];
    let mut r: [DrawRegions; DRAWS] = [idle_region(); DRAWS];
    at[0] = a0;
    r[0] = r0;
    draws(s, stm_of(s, [0; STM_P]), 0, at, r, w)
}

#[test]
fn draws_reads_a_text_free_form_and_stacks_the_image_it_draws() {
    let (b, w5, _, _) = file();
    let s = one(stacked(b, 5), b, 5, w5);
    assert_eq(s.draws_count, 1);
    assert_eq(s.draws_acc, push_draw(0, 6, DRAW_XOBJECT));
    let t = one(s, b, 6, no_form());
    assert_eq(t.draws_count, 0);
    assert_eq(t.draws_acc, 0);
}

#[test]
fn draws_reads_a_form_drawn_inside_a_form_under_the_same_rule() {
    let (b, w5, w7, _) = file();
    let s = one(stacked(b, 7), b, 7, w7);
    assert_eq(s.draws_acc, push_draw(0, 5, DRAW_XOBJECT));
    let t = one(s, b, 5, w5);
    assert_eq(t.draws_acc, push_draw(0, 6, DRAW_XOBJECT));
    let u = one(t, b, 6, no_form());
    assert_eq((u.draws_acc, u.draws_count), (0, 0));
}

#[test(should_fail_with = "a form XObject shows text, which no lane reads")]
fn draws_refuses_a_form_that_shows_text() {
    let (b, _, _, w8) = file();
    let _ = one(stacked(b, 8), b, 8, w8);
}

#[test(should_fail_with = "resources name a pattern, which no lane reads")]
fn draws_refuses_a_form_naming_a_pattern() {
    let (b, w5, _, _) = file();
    let _ = one(stacked(b, 10), b, 10, w5);
}

#[test(should_fail_with = "stream longer than the inflate bound")]
fn draws_refuses_a_form_longer_than_the_inflate_bound() {
    let (b, w5, _, _) = file();
    let _ = one(stacked(b, 12), b, 12, w5);
}

#[test(should_fail_with = "a page draws a form XObject in a slot that reads no content")]
fn draws_refuses_a_form_outside_the_first_slot() {
    let (b, w5, _, _) = file();
    let mut s = stacked(b, 6);
    s.draws_acc = push_draw(s.draws_acc, 5, DRAW_XOBJECT);
    s.draws_count = 2;
    let (a0, r0) = slot(b, 6);
    let (a1, r1) = slot(b, 5);
    let mut at: [DrawAt; DRAWS] = [idle_at(); DRAWS];
    let mut r: [DrawRegions; DRAWS] = [idle_region(); DRAWS];
    at[0] = a0;
    r[0] = r0;
    at[1] = a1;
    r[1] = r1;
    let _ = draws(s, stm_of(s, [0; STM_P]), 0, at, r, w5);
}

#[test(should_fail_with = "inflate witness is not the stream's bytes")]
fn draws_refuses_a_witness_that_is_not_the_forms_stream() {
    let (b, _, w7, _) = file();
    let _ = one(stacked(b, 5), b, 5, w7);
}

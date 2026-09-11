//! The whole walk as one circuit: the reference the leaves under `pdfText/objects` partition.
//!
//! It publishes `fonts_commit` and `pages_commit` over a document it reads end to end, which is one
//! measurement and several browser leaves in size. What the escrow verifies is the leaves' root,
//! `pdfText/objects/root`, which publishes the file it walked as well. Kept because every check the
//! walk makes exists here in one place, and `test/witness.ts` runs it over a real file.

use pdf_objects::document::{ObjectsWitness, prove};

/// Bytes of PDF one proof holds. The Harbour Freight invoice is 30,666; the Lexware one 57,060.
global FILE_MAX_LEN: u32 = 32768;

fn main(w: ObjectsWitness<FILE_MAX_LEN>) -> pub (Field, Field) {
    let claim = prove(w);
    (claim.fonts_commit, claim.pages_commit)
}

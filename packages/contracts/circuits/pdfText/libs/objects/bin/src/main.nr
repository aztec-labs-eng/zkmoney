//! The objects lane as a proof: one document's page tree and glyph table.
//!
//! Public inputs, in the order the escrow's `attachment.nr` reads them:
//!
//!     0  fonts_commit
//!     1  pages_commit
//!
//! `file_commit` is computed and not published, because `OBJECTS_CLAIM_FIELDS` is two; the
//! library's README says why that leaves the file unbound and what closes it.

use pdf_objects::document::{ObjectsWitness, prove};

/// Bytes of PDF one proof holds. The Harbour Freight invoice is 30,666; the Lexware one 57,060.
global FILE_MAX_LEN: u32 = 32768;

fn main(w: ObjectsWitness<FILE_MAX_LEN>) -> pub (Field, Field) {
    let claim = prove(w);
    (claim.fonts_commit, claim.pages_commit)
}

//! One page's text, as a proof.
//!
//! A thin wrapper so `pdf_text` stays a library the recursion tree's leaves can wrap, and so
//! `nargo info` has something to measure. The obligations are in the library.

use pdf_text::font::{assert_sorted, table_commit, FontTable};
use pdf_text::scan::{show_text, PageWitness};
use pdf_text::stream::{content_commit, seal, text_commit};
use pdf_text::CONTENT_MAX_LEN;

/// What one page claims about the bytes its content streams hold.
pub struct PageClaim {
    /// The inflated content bytes the inflate lane must publish the same value over.
    pub content_commit: Field,
    /// The glyph table the font lane must publish the same value over.
    pub fonts_commit: Field,
    /// The drawn text, which is what the classifier scans.
    pub text_commit: Field,
    pub text_len: u32,
    /// Glyph codes that decoded to nothing.
    pub unmapped: u32,
}

fn main(
    content: BoundedVec<u8, CONTENT_MAX_LEN>,
    table: FontTable,
    witness: PageWitness,
) -> pub PageClaim {
    assert_sorted(table);
    let drawn = show_text(content, table, witness);
    let text = seal(drawn.text.storage(), drawn.text.len());

    PageClaim {
        content_commit: content_commit(seal(content.storage(), content.len()), content.len()),
        fonts_commit: table_commit(table),
        text_commit: text_commit(text, drawn.text.len()),
        text_len: drawn.text.len(),
        unmapped: drawn.unmapped,
    }
}

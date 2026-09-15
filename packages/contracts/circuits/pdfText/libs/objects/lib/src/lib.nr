//! The objects lane: what a PDF's own dictionaries say its pages and fonts are.
//!
//! `pdf_text` reads a page's content stream under a glyph table and owes two things it cannot
//! decide from the stream: that the table is the one the file's `/ToUnicode` and `/Differences`
//! define, and that the pages presented are every page of the catalog's tree. This crate proves
//! both, from the file's bytes, and publishes the two values the escrow pins:
//!
//!     fonts_commit    `pdf_text::font::table_commit` over the table the fonts define
//!     pages_commit    the fold over every page, in order, of its content and that table
//!
//! The walk is proved as leaves (`steps.nr`) chained by a state (`fold.nr`), joined pairwise by
//! `pdfText/objects/node` and closed by `pdfText/objects/root`, the one proof the escrow verifies.
//! A leaf opens only the file blocks it reads, against a Merkle root over the whole file
//! (`blocks.nr`). `document.nr` is the same walk as one circuit, kept as the reference the leaves
//! partition.
//!
//! # What is proven
//!
//! From the last `startxref`, through the trailer's `/Root`, the catalog's `/Pages`, every
//! `/Kids` in order to every page; from each page's `/Resources` (its own or an ancestor's) to
//! each font it names; from each font's `/ToUnicode` stream, inflated, and its `/Encoding`
//! `/Differences` to the table's rows, by the reference reader's rule: the CMap's destination
//! first, then the glyph name's code point, both projected into Windows-1252, and nothing else.
//! Every dictionary is read whole so an absent key is provably absent, every stream's data is
//! framed by `stream` and `endstream` at the length its dictionary states, and an object stream's
//! members are read through its inflated bytes.
//!
//! # Supported authority and remaining interpretation limits
//!
//! The root additionally publishes the full-file sponge and byte length, which the bound body
//! join holds to the signed attachment. Each page fold includes its authenticated compressed
//! bytes, absolute offset, length, plaintext content state and font table. The escrow requires an
//! inflate proof and complete page roots for every such entry in order.
//!
//! Object locations come from the cross-reference the last `startxref` names, not from a free
//! witness (`xref.nr`): a classic table of up to four subsections, with one older table through
//! /Prev, or an XRef stream whose type-2 rows place objects in one object stream. The supported
//! profile has at most 512 objects, generation zero for live objects, no /XRefStm, /Encrypt,
//! chained XRef streams or PDF prefix, and /DecodeParms only on the XRef stream, as a PNG None,
//! Sub or Up predictor with default colors and depth. Every page has exactly one Flate stream;
//! /Contents arrays, patterns, appearance streams and Type3 painting are refused. A form XObject
//! is admitted when its inflated content carries no text-showing operator; what it draws through
//! is read under the same rule.
//! Name escapes are refused because the dictionary scanner deliberately does not interpret them.
//!
//! This proves text evidence, not rendered pixels: images are not OCRed, glyph outlines and
//! visual occlusion are not interpreted. Glyph advances remain DEFAULT_ADV. document.nr is the
//! historical monolithic reference, not an admitted settlement circuit, and retains its older
//! unbound object-location/page-fold interface.

pub mod blocks;
pub mod bytes;
pub mod cmap;
pub mod dict;
pub mod document;
pub mod fold;
pub mod glyphlist;
pub mod header;
pub mod names;
pub mod plan;
pub mod recursion;
pub mod source;
pub mod steps;
pub mod table;
pub mod tokens;
pub mod xref;

mod tests;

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
//! # What is not
//!
//! The file is not bound to the signed attachment: the root publishes `fonts_commit` and
//! `pages_commit` and nothing about which bytes were walked, and the body tree publishes one
//! window of the decoded attachment, not all of it. Nor does a page's content stream in the file
//! reach `pages_commit`: the fold takes each page's final content state as a witness, which the
//! escrow holds to the page roots. `docs/paylink/pdf-invoice-proof.md` says what closes both.
//! An object is located by a witnessed offset checked against its `<num> <gen> obj` header, so of
//! a number the file defines twice the prover picks; the cross-reference chain is not walked.
//! Glyph advances are not read: every row carries `DEFAULT_ADV`, which the figure scan does not
//! use. A composite font's `/CIDToGIDMap` and descendant are not read, since neither changes what a
//! code draws. The README carries the bounds, the measurements and the corpus survey.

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

mod tests;

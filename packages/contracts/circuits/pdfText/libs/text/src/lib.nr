//! Read a PDF page's text in circuit, from content-stream bytes that are already inflated.
//!
//! An invoice whose whole content is an attached PDF prints its total as glyphs in a content
//! stream and nowhere else. `packages/mail-extension/src/invoice/pdfText.ts` reads those glyphs
//! back and is the arbiter here: this crate agrees with its BEHAVIOUR, pinned by the cases in
//! `tests`, and does not mirror its structure. It cannot — the reference tokenises by jumping and
//! a circuit cannot jump, so `scan.nr` is the same grammar as a byte-wide automaton.
//!
//! # Completeness, and the stream a prover would rather you did not read
//!
//! The text is worth something only if it is every glyph the page draws. A prover who could choose
//! which content stream to read would choose the one without the real total and offer a smaller
//! figure the invoice also prints, exactly as a prover who could move `zkEmail`'s body-hash split
//! point would hide six figures out of nine from the candidate scan. The rule is the one
//! `invoiceTree`'s `boundary.nr` states for body chunks: a move that costs the prover nothing must
//! change nothing.
//!
//! Three obligations carry it, and only the first is discharged here.
//!
//!   1. WITHIN A PAGE, discharged. `content` is every `/Contents` stream of one page, inflated and
//!      joined in `/Contents` order, and `stream::content_commit` covers the whole window rather
//!      than the used prefix. The sweep tests every byte of it, so there is no offset a show
//!      operator can sit at that it does not reach.
//!   2. ACROSS PAGES, owed. Nothing here says a page exists, or that the pages presented are the
//!      file's pages. The lane that parses PDF objects owes one page claim per page of the
//!      catalog's page tree, folded left to right so a dropped page is a fold that does not close.
//!      Skipping a page is otherwise free.
//!   3. ACROSS FONTS, owed. `font::table_commit` binds the table but not its honesty. A prover who
//!      presented an empty table would read a Type 3 subset font through WinAnsi and its digits
//!      would come out as control characters and vanish, which reads as an invoice that prints no
//!      total. The font lane owes that the table IS `/ToUnicode`, then `/Differences`, then
//!      WinAnsi, resolved for every font the page's `/Resources` names.
//!
//! # Where this disagrees with the reference, deliberately
//!
//! Each of these is a function of the bytes, so two provers reading one page still reach one text.
//!
//!   - Text is Windows-1252 bytes, not UTF-16 code units, because that is the encoding
//!     `zkEmail`'s `classify.nr` matches '£' and '€' in. A code point with no eight-bit form draws
//!     nothing and counts as unmapped.
//!   - A run carrying more than one show operand draws nothing; the reference draws the last.
//!     Keeping the earlier operands would cost a shift register as wide as the page's longest
//!     string, paid on every byte.
//!   - A number keeps three decimals, and a run the reference would read as `NaN` (`1.2.3`, `1-2`)
//!     has no proof rather than a position that poisons every later gap.
//!   - A kern uses the number's integer part, which is a thousandth of an em of rounding.
//!   - Before any `Tf` the reference decodes Latin-1 across the whole byte range; this decodes
//!     through WinAnsi, so 0x00 to 0x1f draw nothing. Every producer writes `Tf` first.

pub mod font;
pub mod scan;
pub mod stream;

mod tests;

/// Content-stream bytes one proof covers.
///
/// A page is bigger than this: the corpus runs 7.8 KiB (dompdf), 22.5 KiB (a German producer) and
/// 49.6 KiB (Xero with Type 3 subsets) of inflated content. A page is therefore chunked the way
/// `invoiceTree` chunks a body, and the chaining a chunked scan needs is `scan::Scan` carried
/// across the seam rather than re-derived — see the report in the pull request for what that
/// costs. This bound is what one leaf holds.
pub global CONTENT_MAX_LEN: u32 = 1024;

/// Text one proof may draw. A glyph draws at most `font::GLYPH_OUT_MAX` bytes and needs at least
/// one string byte, so text longer than the content it came from is a page of ligatures.
pub global TEXT_MAX_LEN: u32 = 1024;

/// Operand runs a content stream may hold. An operator needs its own byte and a delimiter.
pub global MAX_RUNS: u32 = CONTENT_MAX_LEN / 2;

/// Glyph codes a content stream may draw. A code needs at least one string byte.
pub global MAX_CODES: u32 = CONTENT_MAX_LEN;

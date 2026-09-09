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
/// # What a page costs, and why this bound is small
///
/// Measured with `bb gates` on 2026-09-09: 373,421 gates at 128 bytes, 704,515 at 256 and
/// 1,035,610 at 384. Exactly linear, at 2,587 gates a content byte over 42,328 fixed. A 1.5M
/// working ceiling therefore holds under 563 bytes, and the three corpus invoices carry 7,763,
/// 22,536 and 49,575 inflated content bytes, so one page is hundreds of leaves rather than tens.
/// That is not a tree worth building, and the number is here so the next lane does not measure it
/// again.
///
/// Where it goes, taken as the change in that slope with the piece ablated. The pen's arithmetic -
/// every displacement, the gap threshold and the range bound together - is 301 gates a byte, of
/// which 76 is taking `Td`, `TD` and `TL` through the text matrix. The glyph table lookup is 378.
/// The text lockstep against the witness is 8 and the hint reads are 33: both are table reads and
/// cost nothing. Carrying the state is 2.7 gates per field per byte, so all of `Scan` is about
/// 120 - a rate that holds only for a field written once, since a field
/// written at several sites costs a conditional update at each. The rest, which is most of the
/// total, is the automaton's own dispatch - the mode comparisons and the byte predicates, each of
/// which is a field equality with an inverse, and there are on the order of two hundred of them on
/// every byte.
///
/// Two shapes that read as cheaper and are not, so the next lane does not try them. Shifting a pen
/// coordinate into an unsigned window to trade the range bound's two signed compares for one costs
/// 6 gates a byte more than the pair. Carrying the gap threshold beside the em costs 10 gates a
/// byte more than recomputing it at the one comparison that wants it: a field of `Scan` is paid on
/// every byte, and the multiplication it saves is paid on the same byte either way.
///
/// So the two things to do, in order of what they return.
///
/// Classify each byte ONCE, through a 256-entry table read that yields the flags every branch
/// wants - space, digit, alpha, octal, hex, name byte, delimiter - instead of re-testing the byte
/// in each. One table read stands in for scores of equalities.
///
/// Then split the sweep in two, which is a change inside this crate rather than to any seam. Pass
/// one is the automaton alone over a state of nine fields, constraining a witness token list to be
/// exactly the tokens the bytes hold, the way `classify.nr` constrains its probe list. Pass two is
/// the text engine over that list, where a `Tm` costs its arithmetic once instead of once per byte,
/// and where the pen, the table and the drawn text stop being per-byte costs at all. A content
/// stream reaches an operator about once in six bytes, so that is what the second pass divides by.
///
/// # Chunking a page
///
/// A page is many leaves either way - the corpus's three invoices are 7,763, 22,536 and 49,575
/// content bytes - so the sweep has to chain, and what chains is `Scan` itself, published and
/// folded the way `invoiceTree` folds a `RangeClaim`. An automaton's position is not derivable
/// from any bounded window: no fixed number of bytes behind an offset says whether it is inside a
/// string. That is the CARRY shape `boundary.nr` rejects for the classifier, and it is the right
/// one here for the same reason it is the wrong one there. What it buys is the halo: two bytes
/// forward for the lookahead and one back for the `ID`/`EI` test, against the 64 and 192 a
/// classifier chunk reads past its own ends.
pub global CONTENT_MAX_LEN: u32 = 1024;

/// Text one proof may draw. A glyph draws at most `font::GLYPH_OUT_MAX` bytes and needs at least
/// one string byte, so text longer than the content it came from is a page of ligatures.
pub global TEXT_MAX_LEN: u32 = 1024;

/// Operand runs a content stream may hold. An operator needs its own byte and a delimiter.
pub global MAX_RUNS: u32 = CONTENT_MAX_LEN / 2;

/// Glyph codes a content stream may draw. A code needs at least one string byte.
pub global MAX_CODES: u32 = CONTENT_MAX_LEN;

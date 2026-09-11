//! Read a PDF page's text in circuit, from content-stream bytes that are already inflated.
//!
//! An invoice whose whole content is an attached PDF prints its total as glyphs in a content
//! stream and nowhere else. `packages/mail-extension/src/invoice/pdfText.ts` reads those glyphs
//! back and is the arbiter here: this crate agrees with its BEHAVIOUR, pinned by the cases in
//! `tests`, and does not mirror its structure. It cannot — the reference tokenises by jumping and
//! a circuit cannot jump, so `scan.nr` is the same grammar as a byte-wide automaton. `figures.nr`
//! is the same automaton without the pen, for the classifier, which needs figures and a labelled
//! account rather than layout; `CONTENT_MAX_LEN` says what each costs.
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

pub mod figures;
pub mod font;
pub mod scan;
pub mod stream;

mod tests;

/// Content-stream bytes one proof covers.
///
/// # What a page costs, and why this bound is small
///
/// Measured with `bb gates` on 2026-09-10: 347,156 gates at 128 bytes, 650,666 at 256 and
/// 954,177 at 384. Exactly linear, at 2,371 gates a content byte over 43,646 fixed. A 1.5M
/// working ceiling therefore holds under 614 bytes, and the three corpus invoices carry 7,763,
/// 22,536 and 49,575 inflated content bytes, so one page is hundreds of leaves rather than tens.
/// That is not a tree worth building, and the number is here so the next lane does not measure it
/// again.
///
/// Where it goes, taken as the change in that slope with the piece ablated. The pen's arithmetic -
/// every displacement, the gap threshold and the range bound together - is 301 gates a byte, of
/// which 76 is taking `Td`, `TD` and `TL` through the text matrix. The glyph and font lookups
/// together are 304. The text lockstep against the witness is 8 and the hint reads are 33: both are
/// table reads and cost nothing. Carrying the state is 2.7 gates per field per byte, so all of
/// `Scan` is about 120 - a rate that holds only for a field written once, since a field
/// written at several sites costs a conditional update at each. The rest, which is most of the
/// total, is the automaton's own dispatch - the mode comparisons and the byte predicates, each of
/// which is a field equality with an inverse, and there are on the order of two hundred of them on
/// every byte.
///
/// Three shapes that read as cheaper and are not, so the next lane does not try them. Shifting a
/// pen coordinate into an unsigned window to trade the range bound's two signed compares for one
/// costs 6 gates a byte more than the pair. Carrying the gap threshold beside the em costs 10 gates
/// a byte more than recomputing it at the one comparison that wants it: a field of `Scan` is paid
/// on every byte, and the multiplication it saves is paid on the same byte either way. And a
/// 256-entry read prices at about ONE field equality, not the scores a table looks like it saves,
/// so `scan.nr` tables only the composite classes and a bare `c == 40` stays a comparison; giving
/// the delimiters one-hot tables of their own measures slower.
///
/// # Walking the pen over events rather than bytes, and what it is worth
///
/// The pen is the largest single piece left. Ablating it - every displacement, the gap threshold,
/// the range bound and the state that carries them - takes the slope to 1,371, so 925 gates a byte
/// are in reach of moving it off the per-byte path. That was built and measured rather than
/// estimated, and the measurement is the reason it is not here.
///
/// The shape is three passes: the sweep writes an EVENT where the pen has something to do - a
/// drawn string, or one of the nine operators that move it - folding the kerns between two events
/// into the second; a walk over the events runs the pen and decides each run's separator; a third
/// pass lays those separators into the glyph bytes the sweep drew. It is correct, and all fifteen
/// tests pass under it.
///
/// What it costs is a walk of `MAX_EVENTS`, at 890 gates an event slot. So the whole result turns
/// on that bound, and the bound is not free to choose: a string token is two bytes, so
/// `[()()()]TJ` reaches one event every two bytes and only `CONTENT_MAX_LEN / 2` refuses no legal
/// stream. Measured at the same three lengths: 2,267 a byte at that bound, 2,047 at a quarter,
/// 1,935 at an eighth. The 4 to 16 per cent a loose bound buys is bought from completeness -
/// ordinary kerned text is one string per glyph, `[(W)-80(e)-20(l)]TJ`, which is an event every
/// five or six bytes - and at the honest bound the shape returns 1 per cent, which is less than it
/// costs to carry.
///
/// The third pass is what spends it: it and the arrays feeding it are 151 gates a byte, against a
/// walk that saves 445 at that bound. Deleting it measures 2,117 at the honest bound, and the way
/// to delete it is to WITNESS each run's separator, put it during the sweep, and have the walk
/// recompute it and assert - the same "state it, then recompute it from the bytes" that `run_hints`
/// and `glyph_hints` already are. That is the one shape here still worth building, at about six per
/// cent, and unlike the rest of this crate's wins it moves the page witness, so it costs the lane
/// that builds witnesses a field.
///
/// # The scan without the pen, measured
///
/// `figures.nr` is the automaton above with the pen deleted: no displacement, no threshold, no
/// range bound, no text matrix, no operand stack. A number is still tokenised but only a kern's
/// sign and integer part are kept. What replaces the pen is one bit, `sep`, set by a positioning
/// operator and by a kern past `figures::KERN_SPACE`, and spent by the next glyph.
///
/// Measured on 2026-09-10 as `page_figures`, the leaf over a window of the stream, at
/// `WINDOW_BYTES` 248, 496 and 744: 1,595,984, 1,888,838 and 2,181,692 gates. Exactly linear, at
/// 1,181 gates an owned byte - under the 1,371 the ablation above predicted - over 1,303,121
/// fixed. Of the fixed cost 89,676 is
/// this crate's - the font table, the content chain, the four text halo commitments and the carried
/// state - and 1,213,458 is the body leaf's two sweeps run over the drawn text: 903,212 for
/// `sweep_chunk` and 310,246 for `invoice_destination::scan`, both sized by `CHUNK_BYTES` and
/// `LEAF_WINDOW` at 5,120 and 5,440 whatever the drawn text's length, and under a 1.8M wall a leaf
/// so shaped owns 420 bytes.
///
/// Sized to the text instead - `sweep_window` and `scan_upto` over the leaf's own text window, with
/// eight figures, twenty-four probes and eight labels - the leaf at 992 owned bytes measures
/// 1,711,080, which is 1,725 a byte all in and 89,000 under the wall; at 1,116 it is 1,878,214 and
/// over. So a page leaf owns 992 bytes, and Harbour Freight's 7,763 is eight leaves. The three
/// body leaves measure the same to the gate through the generics as before them: 1,622,265,
/// 1,685,671 and 1,637,843.
///
/// Three readings the corpus then showed to be wrong, and what their fixes cost, measured at the
/// same 992 bytes: 1,711,080 before, 1,770,508 after, 30,000 under the wall, and 1,778,858 once
/// the sweep read a code before the figure and a continental grouping. A NUL inside a
/// literal string closed it as if the stream had ended, and 72 of 263 documents write composite
/// fonts' two-byte codes into literals as `(\0A\0r)`, so the sealed end is now a position, `end`,
/// and a zero before it is the byte it is; that is one comparison a byte. The glyph table held 256
/// rows and an identity `bfrange` is 65,536 codes, so a row now covers a range (`font.nr`), which
/// is a subtraction and a comparison a byte, and the table holds 512 rows over a corpus that
/// needs 262. Two resource names longer than seven bytes packed to one value, so a name is now a
/// whole field of up to thirty-one bytes, found by a hinted slot and one equality: a scan of every
/// slot for the same answer measured 100 gates a byte more, because a content byte pays for the
/// lookup whether or not it is a `Tf`. Also in that number: a three-byte glyph row for the "ffi"
/// ligature, a hex string's padded final nibble drawn before its run closes, and the run after the
/// stream's last operator held to `H_NONE`.
///
/// What the same three lengths cost with only this crate's scan, no sweep and no destination, as
/// `page` measures `show_text`: 195,386 at 128, 343,952 at 256 and 492,519 at 384, which is
/// 1,161 a byte over 46,819 fixed. The 20 a byte between that and the leaf is the content chain,
/// which absorbs a pack of 31 bytes in one Poseidon2, and the leaf's wider witness.
///
/// What the separator rule is worth, over the whole 263-PDF corpus with the reference patched to
/// run without its pen: 248 of 263 documents reach the same candidate set, and 258 the same
/// destination. The fifteen that lose figures are the pages drawn one glyph per operator - Xero's
/// shape, and the shape of about one corpus invoice in ten - which no threshold recovers, and which
/// `figures.nr` names as the page this scan cannot read. Every threshold from 100 to 300 gives the
/// same 248 and 258; the corpus writes word gaps at -250 to -333 and letter spacing at 0 to -100.
/// A gap after every show operator and a gap only after a positioning move read the corpus
/// identically, because both one-glyph producers place every glyph with its own `Td` or `Tm`; the
/// rule is the move, which is what the pen would say.
///
/// # Chunking a page
///
/// A page is many leaves either way - the corpus's three invoices are 7,763, 22,536 and 49,575
/// content bytes - so the sweep has to chain, and what chains is the automaton's state, published
/// and held leaf to leaf the way `invoiceTree` holds a `RangeClaim`'s SHA state. An automaton's
/// position is not derivable from any bounded window: no fixed number of bytes behind an offset
/// says whether it is inside a string. That is the CARRY shape `boundary.nr` rejects for the
/// classifier, and it is the right one here for the same reason it is the wrong one there. What it
/// buys is the halo: two bytes forward for the lookahead and one back for the `ID`/`EI` test,
/// against the 64 and 192 a classifier chunk reads past its own ends. `figures::ScanState` is that
/// carry, and `page_figures` is the leaf.
pub global CONTENT_MAX_LEN: u32 = 1024;

/// Text one proof may draw. A glyph draws at most `font::GLYPH_OUT_MAX` bytes and needs at least
/// one string byte, so text longer than the content it came from is a page of ligatures.
pub global TEXT_MAX_LEN: u32 = 1024;

/// Operand runs a content stream may hold. An operator needs its own byte and a delimiter.
pub global MAX_RUNS: u32 = CONTENT_MAX_LEN / 2;

/// Glyph codes a content stream may draw. A code needs at least one string byte.
pub global MAX_CODES: u32 = CONTENT_MAX_LEN;

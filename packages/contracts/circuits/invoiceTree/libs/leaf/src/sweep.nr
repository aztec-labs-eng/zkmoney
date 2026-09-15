//! The candidate sweep over one chunk of the signed body.
//!
//! A port of `zkEmail/src/classify.nr`'s scan, narrowed to a window instead of a whole body. Two
//! things change and nothing else does:
//!
//!   1. offsets are WINDOW indices, and the sweep tests only the ones this chunk owns —
//!      `[HALO_BACK, HALO_BACK + byte_len)`. A record carries the BODY offset,
//!      `start_offset + (window index - HALO_BACK)`;
//!   2. byte reads run over the window rather than over a zero-padded body. The halos put every
//!      byte the monolithic scan would read for an owned offset inside the array — 4 behind, 20
//!      ahead, and the 140-byte feature window behind — so no read is ever clamped and none needs
//!      to be.
//!
//! The number is the reference's and `@obsidion/mail-core`'s `FIGURE`, tested at every owned offset
//! through the reference's probe list and lockstep. That is the whole point: the completeness
//! argument in `invoice_claim::boundary` says a leaf's verdict at an owned offset must EQUAL the
//! monolithic circuit's verdict at that offset, and it says so by construction rather than by
//! testing.
//!
//! The reference's `document_currency` reads one currency off the whole body and a bare figure
//! takes it. A leaf sees a chunk, so it publishes the bare figure with no currency and, beside the
//! list, a mask of every mark it sees on a word boundary; the folds union the masks and the escrow
//! stamps a bare figure with the one currency the whole document names, or refuses it.
//!
//! `label` and `emph` are extracted here because their windows fit inside the leaf. The other four
//! features are properties of the whole candidate set and belong to the root.

use crate::features;
use invoice_claim::{
    boundary::{HALO_BACK, HALO_FWD, LEAF_WINDOW},
    candidate::{CandidateRecord, LABEL_BIAS, NO_CANDIDATE},
    CHUNK_BYTES,
    currency::{CUR_EUR, CUR_GBP, CUR_USD},
    MAX_CHUNK_CANDIDATES,
    refscan::REF_STATE_FIELDS,
};

/// Sentinel a stub compares witness data against, so the assertion fails at execution and the
/// optimiser cannot fold it away at compile time. Matches `zkEmail`'s convention.
global STUB_SENTINEL: Field = 0x53545542; // "STUB"

/// Offsets in one chunk at which a currency figure COULD start, and therefore at which the parse
/// runs.
///
/// Three per admitted figure, the ratio `zkEmail` carries at whole-body scale (96 probes against 32
/// figures). A start is a mark leading a number, or a digit run that nothing numeric touches with
/// a decimal tail within `MAX_WHOLE_DIGITS` bytes ahead, so a figure costs one probe and a date or
/// a version number costs one more. A chunk whose starts outrun this has no witness, so the body is
/// refused rather than scanned in part — liveness, never soundness. A probe is much the cheapest of
/// the three per-slot bounds to widen.
pub global MAX_CHUNK_PROBES: u32 = 48;

/// Most integer digits a figure may carry, and the most `ddd` groups behind a 1-3 digit head.
global MAX_WHOLE_DIGITS: u32 = 9;
global MAX_GROUPS: u32 = 2;

/// Window indices ahead of the byte under test at which a number's decimal tail may start:
/// `1..=MAX_WHOLE_DIGITS`, the head lengths every shape admits.
global DEC_N: u32 = MAX_WHOLE_DIGITS;

/// Bytes ahead of the byte under test that the lockstep reads: a decimal tail at its farthest.
global PROBE_WIN: u32 = DEC_N + 3;

/// Bytes a number match can reach from its first digit: a 1-3 digit head, its grouped runs, the
/// separator, two decimals, and the two the trailing guard reads past them.
global LOOK: u32 = 3 + 4 * MAX_GROUPS + 3 + 2;

/// Currency symbols as single bytes, the way the reference sees them: '£' and '€' are one byte in
/// the eight-bit encoding the body is read under.
global SYM_GBP: u8 = 0xa3;
global SYM_USD: u8 = 0x24;
global SYM_EUR: u8 = 0x80;

// ---------------------------------------------------------------------------------------------
// bytes
// ---------------------------------------------------------------------------------------------

pub fn is_digit(c: u8) -> bool {
    (c >= 48) & (c <= 57)
}

pub fn is_alpha(c: u8) -> bool {
    ((c >= 65) & (c <= 90)) | ((c >= 97) & (c <= 122))
}

pub fn is_word(c: u8) -> bool {
    is_digit(c) | is_alpha(c) | (c == 95)
}

/// JS `\s` over eight-bit characters: space, the 9..13 control run, and NBSP.
pub fn is_space(c: u8) -> bool {
    (c == 32) | (c == 0xa0) | ((c >= 9) & (c <= 13))
}

fn is_sep(c: u8) -> bool {
    (c == 44) | (c == 46)
}

fn is_symbol(c: u8) -> bool {
    (c == SYM_GBP) | (c == SYM_USD) | (c == SYM_EUR)
}

pub fn lower_byte(c: u8) -> u8 {
    if (c >= 65) & (c <= 90) {
        c + 32
    } else {
        c
    }
}

/// Word characters by byte. One table read a byte, where the four compares cost more.
global WORD: [bool; 256] = word_table();

fn word_table() -> [bool; 256] {
    let mut out: [bool; 256] = [false; 256];
    for i in 0..256 {
        out[i] = is_word(i as u8);
    }
    out
}

/// Per-currency counts packed in one field: GBP in the low limb, USD and EUR above it. A limb holds
/// more bytes than a window has, so the limbs never carry into one another.
global COUNT_LIMB: Field = 0x10000;

/// The code a symbol names.
fn symbol_code(c: u8) -> Field {
    if c == SYM_GBP {
        CUR_GBP
    } else if c == SYM_USD {
        CUR_USD
    } else {
        CUR_EUR
    }
}

/// Three bytes packed big-endian from window index `i`.
///
/// Indexed straight, not clamped. Every index reached from an owned offset is inside the window by
/// construction — see this module's header — so a clamp would only cost a comparison per read to
/// re-establish what the halos already guarantee.
fn pack3_at<let N: u32>(w: [u8; N], i: u32) -> Field {
    let mut p: Field = 0;
    for j in 0..3 {
        p = p * 256 + w[i + j] as Field;
    }
    p
}

/// One byte, classified. The lockstep classifies each byte once, as it enters the window.
struct Byte {
    digit: bool,
    space: bool,
    symbol: bool,
    sep: bool,
    word: bool,
    /// The symbol's currency as a packed count, zero for any other byte.
    mark: Field,
}

global BLANK: Byte =
    Byte { digit: false, space: false, symbol: false, sep: false, word: false, mark: 0 };

fn classify(c: u8) -> Byte {
    let gbp = c == SYM_GBP;
    let usd = c == SYM_USD;
    let eur = c == SYM_EUR;
    Byte {
        digit: is_digit(c),
        space: is_space(c),
        symbol: gbp | usd | eur,
        sep: is_sep(c),
        word: WORD[c as u32],
        mark: packed_count(gbp, usd, eur),
    }
}

fn packed_count(gbp: bool, usd: bool, eur: bool) -> Field {
    gbp as Field + usd as Field * COUNT_LIMB + eur as Field * (COUNT_LIMB * COUNT_LIMB)
}

/// The three limbs of a packed count, and the mask bit of each that is non-zero.
fn count_mask(packed: Field) -> u8 {
    // Safety: the equality below rebuilds `packed` from the limbs, and a `u16` limb is range
    // checked, so the split is the only one.
    let (gbp, usd, eur) = unsafe { split_count(packed) };
    assert(
        gbp as Field + usd as Field * COUNT_LIMB + eur as Field * (COUNT_LIMB * COUNT_LIMB) == packed,
        "packed count does not split",
    );
    ((gbp != 0) as Field + (usd != 0) as Field * 2 + (eur != 0) as Field * 4) as u8
}

unconstrained fn split_count(packed: Field) -> (u16, u16, u16) {
    let limb = COUNT_LIMB as u64;
    let whole = packed as u64;
    ((whole % limb) as u16, ((whole / limb) % limb) as u16, (whole / (limb * limb)) as u16)
}

// ---------------------------------------------------------------------------------------------
// candidate scan
// ---------------------------------------------------------------------------------------------

/// One of the three ISO-4217 codes, packed big-endian.
fn is_code(packed: Field) -> bool {
    let (ok, _) = code_marks(packed);
    ok
}

/// Whether three packed bytes are a code, and that code as a packed count.
fn code_marks(packed: Field) -> (bool, Field) {
    let gbp = packed == CUR_GBP;
    let usd = packed == CUR_USD;
    let eur = packed == CUR_EUR;
    (gbp | usd | eur, packed_count(gbp, usd, eur))
}

/// Nothing numeric touches the front of a number starting after `prev`, and no mark does either.
///
/// The first two are the regex's lookbehinds: they keep a date out, since `02.08.2026` offers
/// `02.08` and the `.2` behind it refuses the match, and they stop a digit inside a longer number
/// starting a figure of its own. The rest refuse a number a mark already leads, which the mark's
/// own offset reports.
fn clear_before(prev: Byte, prev2: Byte, code_before: bool) -> bool {
    !prev.digit
        & !(prev.sep & prev2.digit)
        & !prev.symbol
        & !(prev.space & prev2.symbol)
        & !code_before
}

/// Bytes a currency figure could start at, from the classified bytes around one offset.
///
/// Necessary for `scan_at`, and nothing more. Every offset this refuses is one the parse would
/// refuse, which is what lets the parse be skipped there without losing a figure. `decimal` is a
/// decimal tail within `1..=MAX_WHOLE_DIGITS` ahead, where every number shape ends its head. The
/// word boundary before a leading code is `scan_at`'s to check: a start admitted here and refused
/// there costs a probe, not a figure.
fn could_start(
    f: [Byte; PROBE_WIN],
    code_here: bool,
    prev: Byte,
    prev2: Byte,
    code_before: bool,
    decimal: bool,
) -> bool {
    let symbol = f[0].symbol & (f[1].digit | (f[1].space & f[2].digit));
    let code = code_here & (f[3].digit | (f[3].space & f[4].digit));
    let number = f[0].digit & clear_before(prev, prev2, code_before) & decimal;
    symbol | code | number
}

/// The sweep window's three bytes at `p`, packed big-endian.
fn win_pack3(w: [u8; PROBE_WIN], p: u32) -> Field {
    (w[p] as Field * 256 + w[p + 1] as Field) * 256 + w[p + 2] as Field
}

/// A separator and two digits at window index `p`: what every number shape's head runs into.
fn decimal_at(f: [Byte; PROBE_WIN], p: u32) -> bool {
    f[p].sep & f[p + 1].digit & f[p + 2].digit
}

/// `\s?` then a `GBP`/`USD`/`EUR` code on a word boundary, starting at `i`.
fn code_at<let N: u32>(w: [u8; N], i: u32) -> (bool, Field) {
    let tight = pack3_at(w, i);
    let spaced = pack3_at(w, i + 1);
    let ends_tight = !is_word(w[i + 3]);
    let ends_spaced = is_space(w[i]) & !is_word(w[i + 4]);

    let mut ok = false;
    let mut cur: Field = 0;
    for k in 0..3 {
        let want = [CUR_GBP, CUR_USD, CUR_EUR][k];
        if ((tight == want) & ends_tight) | ((spaced == want) & ends_spaced) {
            ok = true;
            cur = want;
        }
    }
    (ok, cur)
}

/// A look-ahead window over the body with every byte already classified.
struct Look {
    digit: [bool; LOOK],
    value: [Field; LOOK],
    comma: [bool; LOOK],
    dot: [bool; LOOK],
    sep: [bool; LOOK],
}

/// A number match starting at one byte offset.
struct Num {
    found: bool,
    minor: Field,
    /// First byte past the match, where a trailing mark would start.
    after: u32,
}

global NO_NUM: Num = Num { found: false, minor: 0, after: 0 };

/// The two digits behind the separator at `p`.
fn decimals(w: Look, p: u32) -> Field {
    w.value[p + 1] * 10 + w.value[p + 2]
}

/// The regex's trailing guard at `q`: nothing numeric may touch the end of a match. It is what
/// stops a figure being read out of the front of a longer number, so `1,234.567` is no figure.
fn tail_free(w: Look, q: u32) -> bool {
    !(w.digit[q] | (w.sep[q] & w.digit[q + 1]))
}

/// Only one shape can match at a byte, so a hit replaces rather than merges.
fn keep(out: Num, hit: bool, minor: Field, after: u32) -> Num {
    if hit {
        Num { found: true, minor, after }
    } else {
        out
    }
}

fn look_at<let N: u32>(b: [u8; N], anchor: u32) -> Look {
    let mut w = Look {
        digit: [false; LOOK],
        value: [0; LOOK],
        comma: [false; LOOK],
        dot: [false; LOOK],
        sep: [false; LOOK],
    };
    for k in 0..LOOK {
        let c = b[anchor + k];
        let d = is_digit(c);
        w.digit[k] = d;
        w.value[k] = if d { c as Field - 48 } else { 0 };
        w.comma[k] = c == 44;
        w.dot[k] = c == 46;
        w.sep[k] = w.comma[k] | w.dot[k];
    }
    w
}

/// Parse the reference regex's figure at the window's anchor.
///
/// Three shapes, ordered as the alternation is: `\d{1,3}(?:,\d{3}){1,2}\.\d{2}`, then
/// `\d{1,3}(?:\.\d{3}){1,2},\d{2}`, then `\d{1,9}[.,]\d{2}`, each with `tail_free` behind it. The
/// last separator is always the decimal point, and a grouped shape outranks the plain one, so
/// `2.500,00` is 250000 and `2,500.00` is too; the plain shape reads `12,34` and `12.34` alike.
///
/// No shape can compete with another, so precedence is one test per shape rather than a backtrack:
/// every head is the WHOLE digit run, the grouped shapes need different bytes at the group
/// separator, and a grouped match puts a digit inside the plain shape's trailing guard.
fn amount_in(w: Look, anchor: u32) -> Num {
    let mut out = NO_NUM;
    let mut run = true;
    let mut whole: Field = 0;

    for l in 1..(MAX_WHOLE_DIGITS + 1) {
        run = run & w.digit[l - 1];
        whole = whole * 10 + w.value[l - 1];
        let head = run & !w.digit[l];

        out = keep(
            out,
            head & w.sep[l] & w.digit[l + 1] & w.digit[l + 2] & tail_free(w, l + 3),
            whole * 100 + decimals(w, l),
            anchor + l + 3,
        );

        if l <= 3 {
            // `comma_groups[k]` and `dot_groups[k]`: the first k `ddd` runs are all there under
            // that convention. `value[k]`: the head plus them.
            let mut comma_groups: [bool; MAX_GROUPS + 1] = [true; MAX_GROUPS + 1];
            let mut dot_groups: [bool; MAX_GROUPS + 1] = [true; MAX_GROUPS + 1];
            let mut value: [Field; MAX_GROUPS + 1] = [whole; MAX_GROUPS + 1];
            for k in 1..(MAX_GROUPS + 1) {
                let p = l + 4 * (k - 1);
                let three = w.digit[p + 1] & w.digit[p + 2] & w.digit[p + 3];
                comma_groups[k] = comma_groups[k - 1] & w.comma[p] & three;
                dot_groups[k] = dot_groups[k - 1] & w.dot[p] & three;
                value[k] = value[k - 1] * 1000
                    + w.value[p + 1] * 100
                    + w.value[p + 2] * 10
                    + w.value[p + 3];
            }

            for g in 1..(MAX_GROUPS + 1) {
                let p = l + 4 * g;
                let grouped = (comma_groups[g] & w.dot[p]) | (dot_groups[g] & w.comma[p]);
                out = keep(
                    out,
                    head & grouped & w.digit[p + 1] & w.digit[p + 2] & tail_free(w, p + 3),
                    value[g] * 100 + decimals(w, p),
                    anchor + p + 3,
                );
            }
        }
    }
    out
}

fn amount_at<let N: u32>(b: [u8; N], start: u32) -> Num {
    amount_in(look_at(b, start), start)
}

/// One currency figure, before its local features are attached. A bare figure carries currency
/// zero; the escrow reads the document's.
struct Hit {
    found: bool,
    minor: Field,
    currency: Field,
}

/// Test one window index for the start of a currency figure.
///
/// Three shapes. A mark LEADS: a symbol, or a code on a word boundary, then `\s?`, then the number,
/// and the figure starts at the mark. A mark TRAILS: the number, then `\s?`, then a symbol or a
/// code on a word boundary, and the figure starts at the number. A BARE number is the trailing
/// shape without its mark. A lead and a number are exclusive at a byte, and so are the two readings
/// of `\s?`, since a space is never a digit, so a lead is one parse at the byte the number would
/// start on. The number shapes refuse a number a mark already leads, which is what keeps the
/// every-offset scan from reporting one figure twice.
///
/// `end` is the window index one past the chunk's last byte. For the final chunk that is the end of
/// the body, and the comparison is the reference's `offset < body.len()`; for an interior chunk
/// every owned offset is under it either way.
fn scan_at<let N: u32>(b: [u8; N], offset: u32, end: u32) -> Hit {
    let here = b[offset];
    let prev = b[offset - 1];
    let prev2 = b[offset - 2];

    let symbol = is_symbol(here);
    let code_here = pack3_at(b, offset);
    let coded = is_code(code_here) & !is_word(prev);
    let skip = if symbol {
        1 + is_space(b[offset + 1]) as u32
    } else {
        3 + is_space(b[offset + 3]) as u32
    };
    let led = amount_at(b, offset + skip);
    let lead = (symbol | coded) & led.found;
    let lead_currency = if symbol { symbol_code(here) } else { code_here };

    let num = amount_at(b, offset);
    let (code_after, code) = code_at(b, num.after);
    let tight = b[num.after];
    let spaced = b[num.after + 1];
    let symbol_after = is_symbol(tight) | (is_space(tight) & is_symbol(spaced));
    let code_before =
        is_code(pack3_at(b, offset - 3)) | (is_space(prev) & is_code(pack3_at(b, offset - 4)));
    let numbered = num.found & clear_before(classify(prev), classify(prev2), code_before);
    let trail = numbered & (code_after | symbol_after);
    let trail_currency = if code_after {
        code
    } else if is_symbol(tight) {
        symbol_code(tight)
    } else if symbol_after {
        symbol_code(spaced)
    } else {
        0
    };

    let found = (lead | numbered) & (offset < end);
    let minor = if lead { led.minor } else { num.minor };
    let currency = if lead { lead_currency } else { trail_currency };
    Hit {
        found,
        minor: if found { minor } else { 0 },
        currency: if found { currency } else { 0 },
    }
}

/// The window indices `could_start` admits, read straight off the window.
///
/// A hint, and treated as one: the sweep below re-derives the same predicate under constraints and
/// fails unless this list is exactly it, in order. A wrong list makes the chunk unprovable; it
/// never makes it misscored.
unconstrained fn probe_hint<let N: u32, let CHUNK: u32, let PROBES: u32>(
    b: [u8; N],
    end: u32,
) -> BoundedVec<u32, PROBES> {
    let mut out: BoundedVec<u32, PROBES> = BoundedVec::new();
    for t in 0..CHUNK {
        let i = HALO_BACK + t;
        let mut w: [u8; PROBE_WIN] = [0; PROBE_WIN];
        let mut f: [Byte; PROBE_WIN] = [BLANK; PROBE_WIN];
        for k in 0..PROBE_WIN {
            w[k] = b[i + k];
            f[k] = classify(w[k]);
        }
        let mut decimal = false;
        for p in 1..(DEC_N + 1) {
            decimal = decimal | decimal_at(f, p);
        }
        let code_before =
            is_code(pack3_at(b, i - 3)) | (is_space(b[i - 1]) & is_code(pack3_at(b, i - 4)));
        let could = could_start(
            f,
            is_code(win_pack3(w, 0)),
            classify(b[i - 1]),
            classify(b[i - 2]),
            code_before,
            decimal,
        )
            & (i < end);
        if could & (out.len() < PROBES) {
            out.push(i);
        }
    }
    out
}

/// Every currency figure starting in this chunk, in increasing body offset, and the mask of every
/// currency mark the chunk prints on a word boundary.
///
/// The returned list is EXACTLY the offsets in `[start_offset, start_offset + byte_len)` at which
/// `mail-core`'s `FIGURE` matches, in order, with the value, the mark beside it or zero, and the
/// label weight and emphasis the reference reports. Not a subset, not a superset.
pub fn sweep_chunk(
    window: [u8; LEAF_WINDOW],
    start_offset: u32,
    byte_len: u32,
) -> ([CandidateRecord; MAX_CHUNK_CANDIDATES], u32, u8) {
    sweep_window::<LEAF_WINDOW, CHUNK_BYTES, MAX_CHUNK_PROBES, MAX_CHUNK_CANDIDATES>(
        window,
        start_offset,
        byte_len,
    )
}

/// `sweep_chunk` over a window of any width: `CHUNK` owned bytes between the two halos, `PROBES`
/// starts and `CANDS` figures at most. A page leaf runs its drawn text through this, sized to the
/// text rather than to a body chunk; the body leaves are the instance above.
pub fn sweep_window<let N: u32, let CHUNK: u32, let PROBES: u32, let CANDS: u32>(
    window: [u8; N],
    start_offset: u32,
    byte_len: u32,
) -> ([CandidateRecord; CANDS], u32, u8) {
    std::static_assert(N == HALO_BACK + CHUNK + HALO_FWD, "sweep window is a chunk and its halos");
    let end = HALO_BACK + byte_len;

    // Safety: nothing downstream trusts this list. The sweep below constrains it to be exactly the
    // window indices `could_start` admits, in order.
    let probed = unsafe { probe_hint::<N, CHUNK, PROBES>(window, end) };
    let probes = probed.storage();
    let m = probed.len();

    // Walk every owned offset against that list in lockstep, over a window that shifts rather than
    // being rebuilt, so each byte is classified once. A start the list omits, an offset it invents
    // and an out-of-order list all break the same equality.
    let mut w: [u8; PROBE_WIN] = [0; PROBE_WIN];
    let mut f: [Byte; PROBE_WIN] = [BLANK; PROBE_WIN];
    for k in 0..PROBE_WIN {
        w[k] = window[HALO_BACK + k];
        f[k] = classify(w[k]);
    }
    // Decimal tails at `1..=DEC_N`, counted rather than OR-ed: a shift moves one in and one out.
    let mut decs: [bool; DEC_N] = [false; DEC_N];
    let mut dec_n: Field = 0;
    for p in 0..DEC_N {
        decs[p] = decimal_at(f, p + 1);
        dec_n += decs[p] as Field;
    }
    // Every mark on a word boundary, as packed counts; `count_mask` reads the bits off at the end.
    let mut marks: Field = 0;
    let mut cursor: u32 = 0;
    // The bytes behind the chunk's first owned offset are the back halo's last, which for the
    // body's first chunk are the zeros the monolithic `back_at` returns off the front.
    let mut prev = classify(window[HALO_BACK - 1]);
    let mut prev2 = classify(window[HALO_BACK - 2]);
    // Whether a code starts 1..=4 bytes behind the byte under test.
    let mut codes_behind: [bool; 4] = [false; 4];
    for k in 0..4 {
        codes_behind[k] = is_code(pack3_at(window, HALO_BACK - 1 - k));
    }

    for t in 0..CHUNK {
        let i = HALO_BACK + t;
        // Past the body's last byte every read is zero, so `could_start` is already false there;
        // the explicit bound is what makes that independent of the sealing rather than downstream
        // of it.
        let live = i < end;
        let (code_here, code_mark) = code_marks(win_pack3(w, 0));
        let code_before = codes_behind[2] | (prev.space & codes_behind[3]);
        let could = could_start(f, code_here, prev, prev2, code_before, dec_n != 0) & live;
        let cued = probes[if cursor < PROBES { cursor } else { 0 }];
        assert(
            could == ((cursor < m) & (cued == i)),
            "chunk has more currency-figure starts than the scan admits",
        );
        cursor += could as u32;

        // A code counts on a word boundary, as the reference's `\b` reads it; a symbol anywhere.
        let bounded = live & !prev.word & !f[3].word;
        marks += bounded as Field * code_mark + live as Field * f[0].mark;

        codes_behind = [code_here, codes_behind[0], codes_behind[1], codes_behind[2]];
        prev2 = prev;
        prev = f[0];
        for k in 0..(PROBE_WIN - 1) {
            w[k] = w[k + 1];
            f[k] = f[k + 1];
        }
        w[PROBE_WIN - 1] = window[i + PROBE_WIN];
        f[PROBE_WIN - 1] = classify(w[PROBE_WIN - 1]);
        dec_n -= decs[0] as Field;
        for p in 0..(DEC_N - 1) {
            decs[p] = decs[p + 1];
        }
        decs[DEC_N - 1] = decimal_at(f, DEC_N);
        dec_n += decs[DEC_N - 1] as Field;
    }
    assert(cursor == m, "chunk has more currency-figure starts than the scan admits");

    // The parse, at those offsets only. Every offset the parse would accept is probed here, so a
    // figure omitted from the list is still found and still breaks the lockstep above.
    let mut list: [CandidateRecord; CANDS] = [NO_CANDIDATE; CANDS];
    // Window index of each figure, kept beside the list so the feature pass reads its 140 bytes
    // without recovering the index from the body offset. Empty slots hold `HALO_BACK`, whose window
    // is inside the array like any real one's.
    let mut at: [u32; CANDS] = [HALO_BACK; CANDS];
    let mut taken: u32 = 0;
    for j in 0..PROBES {
        let live = j < m;
        // A dead slot still parses, so the loop is one shape; `HALO_BACK` keeps its reads inside
        // the window the way every live offset's are.
        let start = if live { probes[j] } else { HALO_BACK };
        let hit = scan_at(window, start, end);
        let real = hit.found & live;
        assert(
            !(real & (taken == CANDS)),
            "chunk carries more currency figures than MAX_CHUNK_CANDIDATES",
        );
        let slot = if taken < CANDS { taken } else { 0 };
        if real {
            list[slot] = CandidateRecord {
                offset: start_offset + start - HALO_BACK,
                minor: hit.minor,
                currency: hit.currency,
                label_biased: LABEL_BIAS,
                emph: false,
            };
            at[slot] = start;
        }
        taken += real as u32;
    }

    // `label` and `emph` for the figures, not for the probes: extraction is 140 bytes a figure and
    // there are three probes to a figure, so it runs here rather than in the loop above.
    for i in 0..CANDS {
        let (label_biased, emph) = features::local(window, at[i]);
        if i < taken {
            list[i].label_biased = label_biased;
            list[i].emph = emph;
        }
    }

    (list, taken, count_mask(marks))
}

/// The reference scanner's state after this chunk's bytes. NOT IMPLEMENTED.
///
/// The obligation: a pure function of `(state_in, the chunk's bytes)`, agreeing with
/// `find_reference` over the whole body once chained end to end from `REF_STATE_START`. Any field
/// of the returned state the encoding does not use must be zero, or the prover picks it.
///
/// # What the forward rewrite has to carry, which is more than one attempt
///
/// `find_reference` sweeps right to left, so "leftmost match wins" falls out of taking the last
/// write. A chained scanner runs left to right and has to freeze the first complete match instead —
/// and the state cannot be one in-flight attempt, because two can be live at once.
///
///     "invoice #inv no. 1234"
///
/// The attempt from offset 0 takes `#` as its separator and then reads the token starting at 9,
/// which is "inv" — three characters, under the four the regex needs, so it fails. The attempt from
/// offset 9 is admissible: `#` is not a word character, so `\b` holds in front of it. Its token is
/// "1234" and it succeeds. The first attempt is still live, in its token, while the second starts,
/// so a scanner tracking one attempt loses this reference.
///
/// Concurrency is bounded but not by one: a new attempt needs a non-word byte in front of it, and
/// `-` and `/` are token characters that are not word characters, so `"inv-inv-inv..."` nests
/// attempts one per group. Whatever encoding the classifier lane picks has to say how many it
/// carries and what happens to the ones it drops — dropping a live attempt is exactly the bug
/// above.
///
/// Budget: 114,416 gates to the wall once the candidate sweep is in, which is 22 g/byte over the
/// chunk against a design costed at 90. It does not fit, and it did not fit at any chunk width this
/// leaf has had — the gates have to come from somewhere else.
pub fn scan_reference(
    window: [u8; LEAF_WINDOW],
    byte_len: u32,
    state_in: [Field; REF_STATE_FIELDS],
) -> [Field; REF_STATE_FIELDS] {
    assert(window[LEAF_WINDOW - 1] as Field != STUB_SENTINEL, "reference scan is not implemented");
    assert(byte_len as Field != STUB_SENTINEL, "reference scan is not implemented");
    state_in
}

/// The DEFLATE bit cursor after this chunk's bytes. NOT IMPLEMENTED.
///
/// The obligation: a pure function of `(bit_in, the chunk's bytes)` that runs `inflate::verify`'s
/// walk over the part of the stream this chunk holds and returns the bit it stopped on, so the
/// cursors chain end to end from `INFLATE_BIT_START`. `invoice_claim::inflate` says what else a
/// resumable walk owes beyond the cursor, and why the 32 KiB output history it needs is a halo
/// this leaf cannot afford.
pub fn inflate_bits(window: [u8; LEAF_WINDOW], byte_len: u32, bit_in: u32) -> u32 {
    assert(window[LEAF_WINDOW - 1] as Field != STUB_SENTINEL, "inflate walk is not implemented");
    assert(byte_len as Field != STUB_SENTINEL, "inflate walk is not implemented");
    bit_in
}

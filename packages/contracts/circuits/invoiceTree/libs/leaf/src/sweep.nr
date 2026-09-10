//! The candidate sweep over one chunk of the signed body.
//!
//! A port of `zkEmail/src/classify.nr`'s scan, narrowed to a window instead of a whole body. Two
//! things change and nothing else does:
//!
//!   1. offsets are WINDOW indices, and the sweep tests only the ones this chunk owns —
//!      `[HALO_BACK, HALO_BACK + byte_len)`. A record carries the BODY offset,
//!      `start_offset + (window index - HALO_BACK)`;
//!   2. byte reads run over the window rather than over a zero-padded body. The halos put every
//!      byte the monolithic scan would read for an owned offset inside the array — 2 behind, 18
//!      ahead, and the 140-byte feature window behind — so no read is ever clamped and none needs
//!      to be.
//!
//! The parse, the shapes it matches, the `could_start` predicate and the lockstep that ties them
//! together are the reference's, unchanged. That is the whole point: the completeness argument in
//! `invoice_claim::boundary` says a leaf's verdict at an owned offset must EQUAL the monolithic
//! circuit's verdict at that offset, and it says so by construction rather than by testing.
//!
//! `label` and `emph` are extracted here because their windows fit inside the leaf. The other four
//! features are properties of the whole candidate set and belong to the root.
//!
//! # WHERE THIS HAS FALLEN BEHIND THE REFERENCE
//!
//! The completeness argument needs this sweep and `classify.nr`'s to agree at every owned offset,
//! and three things moved there and not here.
//!
//!   1. CURRENCY IS A PROPERTY OF THE DOCUMENT. `document_currency` sweeps the body for one
//!      distinct currency and every figure carries it, so a figure written with no symbol and no
//!      trailing code is a candidate. It is not one here, which is what `code_near` below is still
//!      for. This is the half that cannot be ported into a leaf unchanged: the currency is global
//!      to the body, so a leaf reports the marks it saw and the reading folds up the tree the way
//!      `DestState` does, reducing at the root.
//!   2. `could_start` collapsed to `shaped & !prev_digit & !(prev2_digit & prev_sep)` — a digit run
//!      with a separator and two digits behind it — and the symbol lead, `CODE_LO/HI/N` and the
//!      code window went with it. Strictly cheaper than what is here.
//!   3. `amount_in` is three ordered shapes tried grouped-first with no backtrack, so a dot-grouped
//!      `2.500,00` is 250000. The comma-form backtrack below reads it as 250.
//!
//! `tests.nr` pins (3) and the bare-figure half of (1) as they behave HERE, so the gap is
//! executable rather than a note. Both fail when the port lands, which is when they should.

use crate::features;
use invoice_claim::{
    boundary::{HALO_BACK, HALO_FWD, LEAF_WINDOW},
    candidate::{CandidateRecord, LABEL_BIAS, NO_CANDIDATE},
    CHUNK_BYTES,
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
/// figures) and for the same reason: the trailing-code form probes about two offsets per figure,
/// because the digit after a decimal point sits inside the next figure's code window. A chunk whose
/// starts outrun this has no witness, so the body is refused rather than scanned in part — liveness,
/// never soundness.
///
/// The corpus keeps the ratio honest: over the bodies the root would admit, the worst chunk probes
/// 31 offsets at a 5,120-byte chunk and 34 at 6,144, against 31 figures. At 1,830 gates a probe this
/// is much the cheapest of the three per-slot bounds to widen.
pub global MAX_CHUNK_PROBES: u32 = 48;

/// Most integer digits a figure may carry, and the most `,ddd` groups behind a 1-3 digit head.
global MAX_WHOLE_DIGITS: u32 = 9;
global MAX_GROUPS: u32 = 2;

/// Bytes past a figure's first digit that `amount_in` can end at, at the widest and the narrowest.
/// Derived, so widening either bound moves the currency-code window with it.
global NUM_MAX_REACH: u32 = if MAX_WHOLE_DIGITS + 3 > 3 + 4 * MAX_GROUPS + 3 {
    MAX_WHOLE_DIGITS + 3
} else {
    3 + 4 * MAX_GROUPS + 3
};
global NUM_MIN_REACH: u32 = 1 + 3;

/// Where a trailing currency code may start, measured from the figure's first digit.
global CODE_LO: u32 = NUM_MIN_REACH;
global CODE_HI: u32 = NUM_MAX_REACH + 1;
global CODE_N: u32 = CODE_HI - CODE_LO + 1;

/// Bytes ahead of the byte under test that the sweep reads.
global PROBE_WIN: u32 = CODE_HI + 3;

/// Bytes a number match can reach from its first digit: a 1-3 digit head, its `,ddd` groups, the
/// separator and two decimals.
global LOOK: u32 = 15;

/// ISO-4217 codes packed big-endian.
global CUR_GBP: Field = 0x474250;
global CUR_USD: Field = 0x555344;
global CUR_EUR: Field = 0x455552;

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

// ---------------------------------------------------------------------------------------------
// candidate scan
// ---------------------------------------------------------------------------------------------

/// One of the three ISO-4217 codes, packed big-endian.
fn is_code(packed: Field) -> bool {
    (packed == CUR_GBP) | (packed == CUR_USD) | (packed == CUR_EUR)
}

/// Bytes a currency figure could start at, from the bytes around one offset.
///
/// Necessary for `scan_at`, and nothing more. Every offset this refuses is one the parse would
/// refuse, which is what lets the parse be skipped there without losing a figure.
fn could_start(here: u8, ahead1: u8, ahead2: u8, prev: u8, code_near: bool) -> bool {
    let lead = is_symbol(here) & (is_digit(ahead1) | (is_space(ahead1) & is_digit(ahead2)));
    let trail = is_digit(here) & !is_digit(prev) & (prev != 44) & !is_symbol(prev) & code_near;
    lead | trail
}

/// The sweep window's three bytes at `p`, packed big-endian.
fn win_pack3(w: [u8; PROBE_WIN], p: u32) -> Field {
    (w[p] as Field * 256 + w[p + 1] as Field) * 256 + w[p + 2] as Field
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
    sep: [bool; LOOK],
}

/// A number match starting at one byte offset.
struct Num {
    found: bool,
    minor: Field,
    /// First byte past the match, where a trailing currency code would start.
    after: u32,
}

global NO_NUM: Num = Num { found: false, minor: 0, after: 0 };

/// The two digits behind the separator at `p`.
fn decimals(w: Look, p: u32) -> Field {
    w.value[p + 1] * 10 + w.value[p + 2]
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
    let mut w =
        Look { digit: [false; LOOK], value: [0; LOOK], comma: [false; LOOK], sep: [false; LOOK] };
    for k in 0..LOOK {
        let c = b[anchor + k];
        let d = is_digit(c);
        w.digit[k] = d;
        w.value[k] = if d { c as Field - 48 } else { 0 };
        w.comma[k] = c == 44;
        w.sep[k] = (c == 44) | (c == 46);
    }
    w
}

/// Parse the reference regex's number at the window's anchor.
///
/// The shape is `\d{1,3}(?:,\d{3})*|\d+` then `[.,]` then exactly two digits. The alternation is
/// tried comma-form first, and the comma form backtracks: with a maximal run of G groups, either
/// the separator after group G opens the decimals, or — when it does not — the comma that OPENS
/// group G is read as the decimal point and that group's first two digits are the decimals.
fn amount_in(w: Look, anchor: u32) -> Num {
    let mut out = NO_NUM;
    let mut run = true;
    let mut whole: Field = 0;

    for l in 1..(MAX_WHOLE_DIGITS + 1) {
        run = run & w.digit[l - 1];
        whole = whole * 10 + w.value[l - 1];
        let head = run & !w.digit[l];

        if l <= 3 {
            let mut groups: [bool; MAX_GROUPS + 2] = [true; MAX_GROUPS + 2];
            let mut value: [Field; MAX_GROUPS + 2] = [whole; MAX_GROUPS + 2];
            for k in 1..(MAX_GROUPS + 2) {
                let p = l + 4 * (k - 1);
                groups[k] =
                    groups[k - 1] & w.comma[p] & w.digit[p + 1] & w.digit[p + 2] & w.digit[p + 3];
                value[k] = value[k - 1] * 1000
                    + w.value[p + 1] * 100
                    + w.value[p + 2] * 10
                    + w.value[p + 3];
            }

            for g in 0..(MAX_GROUPS + 1) {
                let widest = head & groups[g] & !groups[g + 1];
                let p = l + 4 * g;
                let greedy = w.sep[p] & w.digit[p + 1] & w.digit[p + 2];
                out = keep(out, widest & greedy, value[g] * 100 + decimals(w, p), anchor + p + 3);

                if g >= 1 {
                    let q = l + 4 * (g - 1);
                    out = keep(
                        out,
                        widest & !greedy,
                        value[g - 1] * 100 + decimals(w, q),
                        anchor + q + 3,
                    );
                }
            }
        } else {
            let hit = head & w.sep[l] & w.digit[l + 1] & w.digit[l + 2];
            out = keep(out, hit, whole * 100 + decimals(w, l), anchor + l + 3);
        }
    }
    out
}

fn amount_at<let N: u32>(b: [u8; N], start: u32) -> Num {
    amount_in(look_at(b, start), start)
}

/// One currency figure, before its local features are attached.
struct Hit {
    found: bool,
    minor: Field,
    currency: Field,
}

/// Test one window index for the start of a currency figure.
///
/// Two shapes, matching the reference regex: a leading symbol with an optional space then the
/// number; or the number followed by an optional space and a `GBP`/`USD`/`EUR` code on a word
/// boundary. The code form refuses to start inside another figure, which is what keeps the
/// every-offset scan from reporting the tail of one figure as a second figure.
///
/// `end` is the window index one past the chunk's last byte. For the final chunk that is the end of
/// the body, and the comparison is the reference's `offset < body.len()`; for an interior chunk
/// every owned offset is under it either way.
fn scan_at<let N: u32>(b: [u8; N], offset: u32, end: u32) -> Hit {
    let here = amount_at(b, offset);
    let next = amount_at(b, offset + 1);
    let after = amount_at(b, offset + 2);

    let symbol = b[offset];
    let symbol_code = if symbol == SYM_GBP {
        CUR_GBP
    } else if symbol == SYM_USD {
        CUR_USD
    } else {
        CUR_EUR
    };

    // `\s?` is greedy, but a space is never a digit, so the two readings are exclusive.
    let lead = is_symbol(symbol) & (next.found | (is_space(b[offset + 1]) & after.found));
    let lead_minor = if next.found { next.minor } else { after.minor };

    let prev = b[offset - 1];
    let inside_figure =
        is_digit(prev) | (prev == 44) | is_symbol(prev) | (is_space(prev) & is_symbol(b[offset - 2]));
    let (coded, code) = code_at(b, here.after);
    let trail = here.found & coded & !inside_figure;

    let found = (lead | trail) & (offset < end);
    let minor = if lead { lead_minor } else { here.minor };
    let currency = if lead { symbol_code } else { code };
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
        let mut near = false;
        for d in 0..CODE_N {
            near = near | is_code(pack3_at(b, i + CODE_LO + d));
        }
        let could = could_start(b[i], b[i + 1], b[i + 2], b[i - 1], near) & (i < end);
        if could & (out.len() < PROBES) {
            out.push(i);
        }
    }
    out
}

/// Every currency figure starting in this chunk, in increasing body offset.
///
/// The returned list is EXACTLY the offsets in `[start_offset, start_offset + byte_len)` at which
/// `classify.nr`'s `scan_candidate` reports a figure, in order, with the value, currency, label
/// weight and emphasis it reports. Not a subset, not a superset.
pub fn sweep_chunk(
    window: [u8; LEAF_WINDOW],
    start_offset: u32,
    byte_len: u32,
) -> ([CandidateRecord; MAX_CHUNK_CANDIDATES], u32) {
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
) -> ([CandidateRecord; CANDS], u32) {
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
    for k in 0..PROBE_WIN {
        w[k] = window[HALO_BACK + k];
    }
    let mut codes: [bool; CODE_N] = [false; CODE_N];
    for d in 0..CODE_N {
        codes[d] = is_code(win_pack3(w, CODE_LO + d));
    }
    let mut cursor: u32 = 0;
    // The byte before the chunk's first owned offset is the back halo's last byte, which for the
    // body's first chunk is the zero the monolithic `back_at` returns off the front.
    let mut prev: u8 = window[HALO_BACK - 1];

    for t in 0..CHUNK {
        let i = HALO_BACK + t;
        let mut near = false;
        for d in 0..CODE_N {
            near = near | codes[d];
        }
        // Past the body's last byte every read is zero, so `could_start` is already false there;
        // the explicit bound is what makes that independent of the sealing rather than downstream
        // of it.
        let could = could_start(w[0], w[1], w[2], prev, near) & (i < end);
        let cued = probes[if cursor < PROBES { cursor } else { 0 }];
        assert(
            could == ((cursor < m) & (cued == i)),
            "chunk has more currency-figure starts than the scan admits",
        );
        cursor += could as u32;

        prev = w[0];
        for k in 0..(PROBE_WIN - 1) {
            w[k] = w[k + 1];
        }
        w[PROBE_WIN - 1] = window[i + PROBE_WIN];
        for d in 0..(CODE_N - 1) {
            codes[d] = codes[d + 1];
        }
        codes[CODE_N - 1] = is_code(win_pack3(w, CODE_HI));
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

    (list, taken)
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

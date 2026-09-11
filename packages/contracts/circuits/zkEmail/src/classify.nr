//! Pick the payable total out of the signed body.
//!
//! A port of `packages/mail-core/src/classify.ts`, which already scores correctly on real
//! invoices. Port it exactly — the weights, the label list, the window sizes and the tie-break are
//! all load-bearing, and a redesign here silently breaks agreement with the reference.
//!
//! Completeness of the candidate set is the security property. A prover who could choose which
//! figures to present would hide the real total and offer a convenient one, so every byte offset is
//! tested rather than searched. What every offset is tested against is `could_start`, a condition
//! every currency figure meets; the parse itself runs only where that passes. A figure therefore
//! still has nowhere to hide, and the body-length pass costs a handful of byte comparisons instead
//! of a backtracking number parse.
//!
//! A figure carries no currency of its own. The body names one, once, and every figure in it takes
//! that: a set that mixed pounds with euros would make `pair_sum` add amounts that cannot be added.
//!
//! The reference reads the body one byte per character, so every symbol and every label byte here
//! is a single byte and every offset is a byte offset.
//!
//! No pass keeps a body-length array of its own. Each carries a window of a few bytes and moves,
//! because an array that long, written in a loop, costs the compiler tens of gigabytes before it
//! reaches the first optimisation.

use crate::{BODY_MAX_LEN, MAX_CANDIDATES};
use poseidon::poseidon2::Poseidon2;

/// Longest label the window scan matches, in bytes ("total before tax").
pub global LABEL_MAX_LEN: u32 = 16;

/// How far back a label may sit from the figure it labels.
pub global LABEL_WINDOW: u32 = 220;

/// How far past a label's end the figure may sit and still be considered labelled by it.
pub global LABEL_GAP: u32 = 120;

/// How far back emphasis markup counts.
pub global EMPH_WINDOW: u32 = 120;

/// Cap on how many times a repeated value scores for repetition.
pub global REPEATS_CAP: u32 = 4;

/// Score weights in hundredths, in feature order: repeats, label, isMax, pairSum, allSum, emph.
/// Magnitudes only — the sign of a
/// feature lives in the feature, which is why `label` is the one that can go negative.
pub global WEIGHTS: [u32; 6] = [160, 140, 120, 400, 60, 50];

/// Bytes ahead of a figure the label scan actually reads.
///
/// A label is at most `LABEL_MAX_LEN` long and must end within `LABEL_GAP` of the figure, so no
/// usable match starts further back than that sum and `LABEL_WINDOW` never binds.
global LABEL_SPAN: u32 = if LABEL_GAP + LABEL_MAX_LEN < LABEL_WINDOW {
    LABEL_GAP + LABEL_MAX_LEN
} else {
    LABEL_WINDOW
};

/// First window index the emphasis test may match at.
global EMPH_START: u32 = LABEL_SPAN - EMPH_WINDOW;

global NUM_LABELS: u32 = 67;

/// Label lengths, weights and packed bytes, in the reference's order, which decides a tie between
/// labels of one length ending at the same byte. An accented entry is its Latin-1 bytes: the
/// reference reads one byte per character and both sides fold only ASCII.
global LABEL_LEN: [u32; NUM_LABELS] = [
    10, 9, 14, 13, 11, 8, 10, 14, 7, 7, 10, 7, 7, 5, 6, 9, 8, 9, 8, 12, 11, 11, 8, 15, 6, 9, 9, 11,
    5, 7, 6, 5, 6, 8, 9, 9, 16, 15, 9, 10, 5, 11, 13, 14, 11, 11, 8, 9, 8, 11, 3, 3, 9, 10, 4, 12,
    12, 9, 9, 11, 9, 15, 6, 6, 6, 4, 6,
];
global LABEL_WEIGHT: [i32; NUM_LABELS] = [
    8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0,
    0, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -3, -3, -3, -3, -3, -3,
    -3, -3, -3, -3, -3, -3, -3, -3, -3, -3, -3,
];
global LABEL_PACKED: [Field; NUM_LABELS] = [
    pack_str("amount due"),
    pack_str("total due"),
    pack_str("amount payable"),
    pack_str("total payable"),
    pack_str("balance due"),
    pack_str("residual"),
    pack_str("zahlbetrag"),
    pack_str("offener betrag"),
    pack_bytes([0xe0, 0x20, 0x70, 0x61, 0x79, 0x65, 0x72]), // "à payer"
    pack_str("a payer"),
    pack_str("te betalen"),
    pack_str("a pagar"),
    pack_bytes([0x6b, 0x20, 0xfa, 0x68, 0x72, 0x61, 0x64]), // "k úhrad"
    pack_str("total"),
    pack_str("amount"),
    pack_str("incl. vat"),
    pack_str("incl vat"),
    pack_str("incl. tax"),
    pack_str("inc. tax"),
    pack_str("gesamtbetrag"),
    pack_str("gesamtsumme"),
    pack_str("bruttosumme"),
    pack_str("endsumme"),
    pack_str("rechnungsbetrag"),
    pack_str("brutto"),
    pack_str("endbetrag"),
    pack_str("total ttc"),
    pack_str("totaal incl"),
    pack_str("kopum"),
    pack_str("overall"),
    pack_str("gesamt"),
    pack_str("summe"),
    pack_str("vat id"),
    pack_str("subtotal"),
    pack_str("sub total"),
    pack_str("sub-total"),
    pack_str("total before tax"),
    pack_str("total excluding"),
    pack_str("net total"),
    pack_str("net of tax"),
    pack_str("netto"),
    pack_str("nettobetrag"),
    pack_str("zwischensumme"),
    pack_str("positionssumme"),
    pack_str("basisbetrag"),
    pack_str("bruttopreis"),
    pack_str("ohne ust"),
    pack_str("ohne mwst"),
    pack_str("total ht"),
    pack_str("totaal excl"),
    pack_str("tax"),
    pack_str("vat"),
    pack_str("tax total"),
    pack_str("tax amount"),
    pack_str("mwst"),
    pack_str("umsatzsteuer"),
    pack_str("steuerbetrag"),
    pack_str("total tva"),
    pack_str("total iva"),
    pack_str("amount paid"),
    pack_str("anzahlung"),
    pack_str("bereits gezahlt"),
    pack_str("abschl"),
    pack_str("zuschl"),
    pack_str("rabatt"),
    pack_bytes([0x70, 0x61, 0x79, 0xe9]), // "payé"
    pack_str("remise"),
];

/// Most integer digits a figure may carry, and the most grouped `ddd` runs behind a 1-3 digit head.
/// A longer run is not a candidate; nine digits reaches a billion.
global MAX_WHOLE_DIGITS: u32 = 9;
global MAX_GROUPS: u32 = 2;

/// Bytes ahead of the byte under test that the sweep reads: the widest head `could_start` admits,
/// then the separator and the two digits behind it.
global PROBE_WIN: u32 = MAX_WHOLE_DIGITS + 3;

/// Ceiling on offsets `could_start` admits in one body.
///
/// A figure is probed at its own first digit and nowhere else, so the excess over `MAX_CANDIDATES`
/// is what the near misses need: a run of digits carrying a separator and two more, which the
/// parse then refuses. Dates are the common one, and `dates_do_not_crowd_out_the_figures` pins a
/// body that carries one of each.
pub global MAX_PROBES: u32 = 96;

/// ISO-4217 codes packed big-endian.
global CUR_GBP: Field = 0x474250;
global CUR_USD: Field = 0x555344;
global CUR_EUR: Field = 0x455552;

/// Currency symbols as single bytes, the way the reference sees them: '£' and '€' are one byte in
/// the eight-bit encoding the body is read under, not their UTF-8 sequences.
global SYM_GBP: u8 = 0xa3;
global SYM_USD: u8 = 0x24;
global SYM_EUR: u8 = 0x80;

/// Whitespace a `font-size:` declaration may carry before its number, and decimals an `em` size
/// may carry. The reference bounds neither; a longer run is not emphasis here.
global EMPH_WS_MAX: u32 = 2;
global EMPH_FRAC_MAX: u32 = 3;

/// Longest invoice reference the extractor represents. A longer token yields no reference rather
/// than a truncated one.
global REF_MAX_LEN: u32 = 20;
global REF_CAP: u32 = REF_MAX_LEN + 1;

/// Longest keyword the reference regex opens with ("statement").
global KEY_MAX_LEN: u32 = 9;

/// Integer features for one candidate, over bounded windows. Every one of these is cheap to
/// constrain and none of them needs to look outside its window.
pub struct Features {
    /// How many candidates share this value, capped at `REPEATS_CAP`.
    pub repeats: i32,
    /// Weight of the nearest preceding label within `LABEL_WINDOW`, longest match winning so
    /// "total before tax" never scores as "total". Positive for "total due"/"amount due"/
    /// "balance due", negative for "subtotal"/"tax"/"vat".
    pub label: i32,
    /// 1 when this is the largest candidate.
    pub is_max: i32,
    /// 1 when this equals the sum of two other DISTINCT candidates. Subtotal + tax = total is the
    /// sharpest signal there is, and a fraudster cannot dodge it without the invoice failing to
    /// add up.
    pub pair_sum: i32,
    /// 1 when this equals the sum of all other distinct candidates.
    pub all_sum: i32,
    /// 1 when the figure sits inside <b>/<strong> or a large font-size within `EMPH_WINDOW`.
    pub emph: i32,
}

/// What the prover supplies to keep feature extraction bounded.
///
/// `candidate_offsets` is a compaction, not a choice: the circuit tests every byte offset for the
/// start of a currency figure and constrains this list to be exactly the offsets that match, in
/// strictly increasing order. It exists only so the quadratic feature loops run over
/// `MAX_CANDIDATES` rather than over `BODY_MAX_LEN`.
///
/// A body carrying more than `MAX_CANDIDATES` currency figures has no valid witness: the lockstep
/// walk below runs off the end of this list and fails, so such an invoice is unprovable rather
/// than silently scored over a truncated set.
pub struct ClassifyWitness {
    pub candidate_offsets: BoundedVec<u32, MAX_CANDIDATES>,
    /// Poseidon2 over `WEIGHTS`. A tripwire: a lane that edits the weights without regenerating
    /// the vectors fails here rather than quietly scoring differently.
    pub weights_hash: Field,
}

/// One currency figure in the body.
pub struct Candidate {
    pub offset: u32,
    /// Value in minor units.
    pub minor: Field,
    /// ISO-4217 code packed big-endian.
    pub currency: Field,
}

pub struct Picked {
    pub amount: Field,
    pub currency: Field,
    /// Poseidon2 over the packed invoice reference; zero when the body carries none.
    pub reference: Field,
    /// Score gap to the best DIFFERENT amount, in the same hundredths as `WEIGHTS`.
    pub margin: i32,
}

/// The scan window, flattened. `store` is zero from `len` on — `body::seal` guarantees it — and
/// zero is not a digit, a symbol or a label byte, so nothing outside the signed region can start a
/// candidate.
struct Body {
    store: [u8; BODY_MAX_LEN],
    len: u32,
}

/// Bytes a number match can reach from its first digit: a 1-3 digit head, its grouped `ddd` runs,
/// the separator, two decimals, and the two the trailing guard reads past them.
global LOOK: u32 = 3 + 4 * MAX_GROUPS + 3 + 2;

/// A look-ahead window over the body with every byte already classified.
///
/// The sweep shifts it one byte at a time, so each byte is tested once rather than once per shape
/// that reads it. Byte tests are range comparisons, and they are what the sweep costs.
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
}

global NO_NUM: Num = Num { found: false, minor: 0 };

/// The tail of the reference regex — a token and what is known about it — carried backwards
/// through the `\s*`, separator and keyword stages.
struct RefHit {
    ok: bool,
    /// The token's bytes packed little-endian; injective for runs up to `REF_MAX_LEN`.
    acc: Field,
    len: u32,
    /// The token holds at least one digit, which the reference requires of a real reference.
    digit: bool,
}

global NO_REF: RefHit = RefHit { ok: false, acc: 0, len: 0, digit: false };

// ---------------------------------------------------------------------------------------------
// bytes
// ---------------------------------------------------------------------------------------------

fn pack_str<let N: u32>(s: str<N>) -> Field {
    pack_bytes(s.as_bytes())
}

fn pack_bytes<let N: u32>(b: [u8; N]) -> Field {
    let mut p: Field = 0;
    for i in 0..N {
        p = p * 256 + b[i] as Field;
    }
    p
}

fn is_digit(c: u8) -> bool {
    (c >= 48) & (c <= 57)
}

fn is_alpha(c: u8) -> bool {
    ((c >= 65) & (c <= 90)) | ((c >= 97) & (c <= 122))
}

fn is_alnum(c: u8) -> bool {
    is_digit(c) | is_alpha(c)
}

fn is_word(c: u8) -> bool {
    is_alnum(c) | (c == 95)
}

/// JS `\s` over eight-bit characters: space, the 9..13 control run, and NBSP.
fn is_space(c: u8) -> bool {
    (c == 32) | (c == 0xa0) | ((c >= 9) & (c <= 13))
}

/// A separator a figure may carry, whether as a grouping mark or as the decimal point.
fn is_sep(c: u8) -> bool {
    (c == 44) | (c == 46)
}

fn lower_byte(c: u8) -> u8 {
    if (c >= 65) & (c <= 90) {
        c + 32
    } else {
        c
    }
}

fn body_of(v: BoundedVec<u8, BODY_MAX_LEN>) -> Body {
    Body { store: v.storage(), len: v.len() }
}

/// `body[i]`, zero past the end. The array bound folds away wherever `i` is known at compile time,
/// which is every read on the sweep.
///
/// The window's own zero padding is what puts the end of the body out of reach, so nothing here
/// compares `i` against `len`. That comparison is against a witness, so it folds away nowhere, and
/// it would be paid once per READ — several times a byte — where the padding costs one write a
/// byte. It is the sweep's most expensive redundancy.
fn at(b: Body, i: u32) -> u8 {
    let v = b.store[if i < BODY_MAX_LEN { i } else { 0 }];
    if i < BODY_MAX_LEN {
        v
    } else {
        0
    }
}

/// `body[i - back]`, zero when that runs off the front. The index is clamped before the
/// subtraction, so an unsigned wrap is impossible for a witness `i`.
fn back_at(b: Body, i: u32, back: u32) -> u8 {
    let ok = i >= back;
    let v = at(b, (if ok { i } else { back }) - back);
    if ok {
        v
    } else {
        0
    }
}

/// Bytes packed big-endian from `i`, as they are. The currency-code alternation is the one
/// place the reference matches case-sensitively.
fn raw_pack_at<let N: u32>(b: Body, i: u32) -> Field {
    let mut p: Field = 0;
    for j in 0..N {
        p = p * 256 + at(b, i + j) as Field;
    }
    p
}

/// The window's first `N` bytes packed big-endian.
fn pack_low<let N: u32>(low: [u8; KEY_MAX_LEN]) -> Field {
    let mut p: Field = 0;
    for j in 0..N {
        p = p * 256 + low[j] as Field;
    }
    p
}

// ---------------------------------------------------------------------------------------------
// candidate scan
// ---------------------------------------------------------------------------------------------

/// The currency one offset names, one-hot over [GBP, USD, EUR], all false where it names none.
///
/// A symbol names it outright; a code has to sit on a word boundary, so neither "GBPX" nor "XGBP"
/// names one. `code` is the three bytes from the offset packed big-endian, with no case folding:
/// the code alternation is the one place the reference matches case-sensitively.
fn currency_at(here: u8, code: Field, prev: u8, after: u8) -> [bool; 3] {
    let bounded = !is_word(prev) & !is_word(after);
    [
        (here == SYM_GBP) | (bounded & (code == CUR_GBP)),
        (here == SYM_USD) | (bounded & (code == CUR_USD)),
        (here == SYM_EUR) | (bounded & (code == CUR_EUR)),
    ]
}

/// The one currency a body's marks name, or zero where they name more or less than one.
///
/// Exactly one is a requirement, not an edge case: `pair_sum` adds two figures together, and a set
/// mixing pounds with euros sums to nothing meaningful. `classify` is where refusing it lives, so
/// a caller that only wants to know what the body says can ask without being stopped.
fn settle_currency(seen: [bool; 3]) -> Field {
    let mut currency: Field = 0;
    for k in 0..3 {
        if seen[k] {
            currency = [CUR_GBP, CUR_USD, CUR_EUR][k];
        }
    }
    if seen[0] as u32 + seen[1] as u32 + seen[2] as u32 == 1 {
        currency
    } else {
        0
    }
}

/// The currency every figure in `body` carries, zero when the body names more or less than one.
/// The spelling the tests read; `classify` collects `currency_at` over its own sweep rather than
/// walking the body twice.
pub fn document_currency(body: BoundedVec<u8, BODY_MAX_LEN>) -> Field {
    let b = body_of(body);
    let mut seen: [bool; 3] = [false; 3];
    for i in 0..BODY_MAX_LEN {
        let named = currency_at(
            at(b, i),
            raw_pack_at::<3>(b, i),
            back_at(b, i, 1),
            at(b, i + 3),
        );
        for k in 0..3 {
            seen[k] = seen[k] | named[k];
        }
    }
    settle_currency(seen)
}

/// Bytes a currency figure could start at, from the classified bytes around one offset.
///
/// Necessary for `scan_at`, and nothing more. Every shape reads the whole digit run, then a
/// separator and two digits, so a run without that behind it is no figure under any of them; the
/// two guards in front are the regex's lookbehinds. Every offset this refuses is one the parse
/// would refuse, which is what lets the parse be skipped there without losing a figure.
fn could_start(
    digit: [bool; PROBE_WIN],
    sep: [bool; PROBE_WIN],
    prev_digit: bool,
    prev_sep: bool,
    prev2_digit: bool,
) -> bool {
    let mut run = true;
    let mut shaped = false;
    for l in 1..(MAX_WHOLE_DIGITS + 1) {
        run = run & digit[l - 1];
        shaped = shaped | (run & !digit[l] & sep[l] & digit[l + 1] & digit[l + 2]);
    }
    shaped & !prev_digit & !(prev2_digit & prev_sep)
}

/// The sweep window's three bytes at `p`, packed big-endian.
fn win_pack3(w: [u8; PROBE_WIN], p: u32) -> Field {
    (w[p] as Field * 256 + w[p + 1] as Field) * 256 + w[p + 2] as Field
}

/// The offsets `could_start` admits, read straight off the body.
///
/// A hint, and treated as one: `classify` re-derives the same predicate under constraints and fails
/// unless this list is exactly it, in order. A wrong list makes the body unprovable; it never makes
/// it misscored.
unconstrained fn probe_hint(b: Body) -> BoundedVec<u32, MAX_PROBES> {
    let mut out: BoundedVec<u32, MAX_PROBES> = BoundedVec::new();
    for i in 0..BODY_MAX_LEN {
        let mut digit: [bool; PROBE_WIN] = [false; PROBE_WIN];
        let mut sep: [bool; PROBE_WIN] = [false; PROBE_WIN];
        for k in 0..PROBE_WIN {
            let c = at(b, i + k);
            digit[k] = is_digit(c);
            sep[k] = is_sep(c);
        }
        let prev = back_at(b, i, 1);
        let could = could_start(
            digit,
            sep,
            is_digit(prev),
            is_sep(prev),
            is_digit(back_at(b, i, 2)),
        );
        if could & (out.len() < MAX_PROBES) {
            out.push(i);
        }
    }
    out
}

/// The two digits behind the separator at `p`.
fn decimals(w: Look, p: u32) -> Field {
    w.value[p + 1] * 10 + w.value[p + 2]
}

/// The regex's trailing guard at `q`: nothing numeric may touch the end of a match.
///
/// It is what stops a figure being read out of the front of a longer number, so `1,234.567` is no
/// figure rather than `1,234.56` with a stray digit behind it.
fn tail_free(w: Look, q: u32) -> bool {
    !(w.digit[q] | (w.sep[q] & w.digit[q + 1]))
}

/// Only one shape can match at a byte, so a hit replaces rather than merges.
fn keep(out: Num, hit: bool, minor: Field) -> Num {
    if hit {
        Num { found: true, minor }
    } else {
        out
    }
}

fn look_at(b: Body, anchor: u32) -> Look {
    let mut w = Look {
        digit: [false; LOOK],
        value: [0; LOOK],
        comma: [false; LOOK],
        dot: [false; LOOK],
        sep: [false; LOOK],
    };
    for k in 0..LOOK {
        let c = at(b, anchor + k);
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
/// Three shapes, ordered as the alternation is: `\d{1,3}(?:,\d{3}){1,2}\.\d{2}` for an English
/// producer, `\d{1,3}(?:\.\d{3}){1,2},\d{2}` for a continental one, and `\d{1,9}[.,]\d{2}` for a
/// figure written without grouping. The last separator is always the decimal point, and the
/// grouped shapes outrank the plain one, or `2.500,00` reads as 2.50.
///
/// No shape can compete with another, so precedence costs nothing and the search is one test per
/// shape rather than a backtrack. Every head is the WHOLE digit run, because a shorter one leaves
/// a digit where the shape wants a separator, so one head length is viable at an offset; the
/// grouped shapes need different bytes at the group separator; and a grouped match puts a digit
/// inside the plain shape's trailing guard.
fn amount_in(w: Look) -> Num {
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
                );
            }
        }
    }
    out
}

fn amount_at(b: Body, start: u32) -> Num {
    amount_in(look_at(b, start))
}

fn scan_at(b: Body, offset: u32, num: Num, currency: Field) -> (bool, Candidate) {
    let prev = back_at(b, offset, 1);
    // The regex's two lookbehinds: nothing numeric may touch the front. They keep a date out,
    // because `02.08.2026` offers `02.08` and the `.2` behind it refuses the match, and they stop
    // a digit inside a longer number from starting a figure of its own.
    let clear = !is_digit(prev) & !(is_digit(back_at(b, offset, 2)) & is_sep(prev));

    let found = num.found & clear & (offset < b.len);
    (
        found,
        Candidate {
            offset,
            minor: if found { num.minor } else { 0 },
            currency: if found { currency } else { 0 },
        },
    )
}

/// Test one byte offset for the start of a currency figure, under the currency the document names.
///
/// No figure carries a mark of its own: the currency is declared once, in a column heading or a
/// totals row, and every figure under it is bare. So the offset is tested against the number shapes
/// alone, and `currency` is what `document_currency` read off the whole body.
///
/// Returned with `found` false and zeroed fields when the offset does not start a figure. Every
/// offset in `0..body.len()` is tested, which is what makes the candidate set provably complete.
pub fn scan_candidate(
    body: BoundedVec<u8, BODY_MAX_LEN>,
    offset: u32,
    currency: Field,
) -> (bool, Candidate) {
    let b = body_of(body);
    scan_at(b, offset, amount_at(b, offset), currency)
}

// ---------------------------------------------------------------------------------------------
// features
// ---------------------------------------------------------------------------------------------

fn window_byte(win: [u8; LABEL_SPAN], i: u32) -> u8 {
    if i < LABEL_SPAN {
        win[i]
    } else {
        0
    }
}

fn window_pack<let N: u32>(win: [u8; LABEL_SPAN], p: u32) -> Field {
    let mut acc: Field = 0;
    for j in 0..N {
        acc = acc * 256 + window_byte(win, p + j) as Field;
    }
    acc
}

/// `<b>`, `<strong>`, or a `font-size:` large enough to read as emphasis, starting at `p`.
fn emphasised_at(win: [u8; LABEL_SPAN], p: u32) -> bool {
    let mut hit = (window_pack::<3>(win, p) == pack_str("<b>"))
        | (window_pack::<8>(win, p) == pack_str("<strong>"));

    let declared = window_pack::<10>(win, p) == pack_str("font-size:");
    for w in 0..(EMPH_WS_MAX + 1) {
        let mut gap = true;
        for x in 0..EMPH_WS_MAX {
            if x < w {
                gap = gap & is_space(window_byte(win, p + 10 + x));
            }
        }
        let q = p + 10 + w;
        let c0 = window_byte(win, q);
        // (?:[3-9]\d|\d{3})px
        let two = (c0 >= 51)
            & (c0 <= 57)
            & is_digit(window_byte(win, q + 1))
            & (window_pack::<2>(win, q + 2) == pack_str("px"));
        let three = is_digit(c0)
            & is_digit(window_byte(win, q + 1))
            & is_digit(window_byte(win, q + 2))
            & (window_pack::<2>(win, q + 3) == pack_str("px"));
        // [1-9](?:\.\d+)?em
        let lead = (c0 >= 49) & (c0 <= 57);
        let mut em = lead & (window_pack::<2>(win, q + 1) == pack_str("em"));
        let dotted = lead & (window_byte(win, q + 1) == 46);
        for f in 1..(EMPH_FRAC_MAX + 1) {
            let mut digits = true;
            for y in 0..EMPH_FRAC_MAX {
                if y < f {
                    digits = digits & is_digit(window_byte(win, q + 2 + y));
                }
            }
            em = em | (dotted & digits & (window_pack::<2>(win, q + 2 + f) == pack_str("em")));
        }
        hit = hit | (declared & gap & (two | three | em));
    }
    hit
}

/// Features for one candidate against the whole candidate set, less `pair_sum`, which is supplied
/// because it is cheaper to enumerate the pairs once for every candidate than once per candidate.
fn features_with(
    body: BoundedVec<u8, BODY_MAX_LEN>,
    candidates: BoundedVec<Candidate, MAX_CANDIDATES>,
    index: u32,
    pair_sum: bool,
) -> Features {
    let all = candidates.storage();
    let n = candidates.len();
    let me = all[index];
    let mine = me.minor as u64;

    let mut repeats: u32 = 0;
    let mut is_max = true;
    let mut distinct_sum: Field = 0;

    for p in 0..MAX_CANDIDATES {
        let live = p < n;
        let same = all[p].minor == me.minor;
        if live & same {
            repeats += 1;
        }
        if live {
            is_max = is_max & ((all[p].minor as u64) <= mine);
        }

        // The reference sums the DISTINCT other values, so only a value's first appearance counts.
        let mut first = live;
        for q in 0..MAX_CANDIDATES {
            if q < p {
                first = first & !((q < n) & (all[q].minor == all[p].minor));
            }
        }
        if first & !same {
            distinct_sum += all[p].minor;
        }
    }

    let b = body_of(body);
    let mut win: [u8; LABEL_SPAN] = [0; LABEL_SPAN];
    for k in 0..LABEL_SPAN {
        win[k] = lower_byte(back_at(b, me.offset + k, LABEL_SPAN));
    }

    // A label applies to the FIRST figure after it, so one that ended before the preceding
    // candidate belongs to the figure in between. Without that, a row heading reaches down its
    // column and scores every figure printed under it. In window coordinates the cut is a floor
    // under the end index; the first candidate has none, and reads one byte past the body's front.
    let previous = all[if index == 0 { 0 } else { index - 1 }].offset;
    let reach = if index == 0 {
        me.offset + 1
    } else {
        me.offset - previous
    };
    let floor = if reach < LABEL_SPAN {
        LABEL_SPAN - reach
    } else {
        0
    };

    // Where each label ENDS, nearest to the figure. A totals block prints its rows one after
    // another, and taking the longest match anywhere in the window let "total tax" reach past its
    // own figure and claim the row below it. The last occurrence is the nearest, and it is also the
    // one with the smallest gap, so an occurrence anywhere in `LABEL_SPAN` is one that would pass.
    let mut nearest: [u32; NUM_LABELS] = [0; NUM_LABELS];
    for k in 0..LABEL_SPAN {
        let mut p: Field = 0;
        for j in 0..LABEL_MAX_LEN {
            p = p * 256 + window_byte(win, k + j) as Field;
            for l in 0..NUM_LABELS {
                if (LABEL_LEN[l] == j + 1)
                    & (k + LABEL_LEN[l] <= LABEL_SPAN)
                    & (k + LABEL_LEN[l] >= LABEL_MAX_LEN) {
                    let ends = k + LABEL_LEN[l];
                    if (p == LABEL_PACKED[l]) & (ends > nearest[l]) {
                        nearest[l] = ends;
                    }
                }
            }
        }
    }
    let mut label: i32 = 0;
    let mut closest: u32 = 0;
    let mut longest: u32 = 0;
    for l in 0..NUM_LABELS {
        let ends = nearest[l];
        if (ends > floor) & ((ends > closest) | ((ends == closest) & (LABEL_LEN[l] > longest))) {
            closest = ends;
            longest = LABEL_LEN[l];
            label = LABEL_WEIGHT[l];
        }
    }

    let mut emph = false;
    for p in EMPH_START..LABEL_SPAN {
        emph = emph | emphasised_at(win, p);
    }

    Features {
        repeats: if repeats > REPEATS_CAP {
            REPEATS_CAP
        } else {
            repeats
        } as i32,
        label,
        is_max: is_max as i32,
        pair_sum: pair_sum as i32,
        all_sum: (distinct_sum == me.minor) as i32,
        emph: emph as i32,
    }
}

/// `pair_sum` for every candidate, from one walk of the candidate pairs.
///
/// Which pairs are eligible does not depend on the candidate being scored — only the comparison
/// of a pair's sum against that candidate's own value does. The reference's two "not my own
/// value" guards are themselves properties of the pair: with `a + b == mine`, `a != mine` holds
/// exactly when `b != 0`, and `b != mine` exactly when `a != 0`. So the eligibility test leaves
/// the innermost loop and one equality stays behind.
///
/// Hits accumulate as a field sum rather than an OR because only "any" is asked at the end, and a
/// sum of booleans is linear where an OR is a multiplication per pair.
fn pair_sums(candidates: BoundedVec<Candidate, MAX_CANDIDATES>) -> [bool; MAX_CANDIDATES] {
    let all = candidates.storage();
    let n = candidates.len();

    let mut tally: [Field; MAX_CANDIDATES] = [0; MAX_CANDIDATES];
    for p in 0..MAX_CANDIDATES {
        for q in 0..MAX_CANDIDATES {
            if q > p {
                let a = all[p].minor;
                let b = all[q].minor;
                let eligible = (p < n) & (q < n) & (a != b) & (a != 0) & (b != 0);
                let sum = a + b;
                for j in 0..MAX_CANDIDATES {
                    tally[j] += (eligible & (sum == all[j].minor)) as Field;
                }
            }
        }
    }

    let mut hit: [bool; MAX_CANDIDATES] = [false; MAX_CANDIDATES];
    for j in 0..MAX_CANDIDATES {
        hit[j] = tally[j] != 0;
    }
    hit
}

/// `features_with` for one candidate, against its own `pair_sums` entry. The spelling the vectors
/// score against; `classify` shares one `pair_sums` across the whole set.
pub fn features(
    body: BoundedVec<u8, BODY_MAX_LEN>,
    candidates: BoundedVec<Candidate, MAX_CANDIDATES>,
    index: u32,
) -> Features {
    features_with(body, candidates, index, pair_sums(candidates)[index])
}

/// Dot product of the features with `WEIGHTS`, in hundredths.
pub fn score(features: Features) -> i32 {
    features.repeats * WEIGHTS[0] as i32
        + features.label * WEIGHTS[1] as i32
        + features.is_max * WEIGHTS[2] as i32
        + features.pair_sum * WEIGHTS[3] as i32
        + features.all_sum * WEIGHTS[4] as i32
        + features.emph * WEIGHTS[5] as i32
}

/// Bind the supplied weights hash to the compiled-in weights.
pub fn assert_weights(weights_hash: Field) {
    let mut packed: [Field; 6] = [0; 6];
    for i in 0..6 {
        packed[i] = WEIGHTS[i] as Field;
    }
    assert(weights_hash == Poseidon2::hash(packed, 6), "classifier weights hash mismatch");
}

// ---------------------------------------------------------------------------------------------
// invoice reference
// ---------------------------------------------------------------------------------------------

/// Poseidon2 over the first invoice reference in the body, zero when there is none.
///
/// Mirrors `REFERENCE_RE`: an "invoice"/"inv"/"receipt"/"bill"/"statement" keyword on a word
/// boundary, `\s*`, one of `no.`/`no`/`number`/`#`/`:`, `\s*`, then a token of four or more
/// `[A-Za-z0-9\-\/_]` opening with an alphanumeric — and, outside the regex, a token holding at
/// least one digit.
///
/// Built right to left, one stage per byte, so `\s*` costs a select instead of a search and stays
/// unbounded as the reference has it. Alternatives never compete: at most one separator shape can
/// match at a byte, and a shorter keyword sitting inside a longer one always fails its own
/// continuation, so first-listed-wins is exact.
fn find_reference(b: Body) -> Field {
    let mut low: [u8; KEY_MAX_LEN] = [0; KEY_MAX_LEN]; // lowercased body[i .. i + KEY_MAX_LEN)
    let mut token = NO_REF;
    let mut gaps: [RefHit; 6] = [NO_REF; 6]; // the separator stage at i+1 .. i+6
    let mut keys: [RefHit; 9] = [NO_REF; 9]; // the keyword stage at i+1 .. i+9
    let mut pending = NO_REF; // a match at i+1, still owed the word boundary in front of it
    let mut hit = NO_REF;

    for k in 0..BODY_MAX_LEN {
        let i = BODY_MAX_LEN - 1 - k;
        let c = at(b, i);
        for s in 0..(KEY_MAX_LEN - 1) {
            low[KEY_MAX_LEN - 1 - s] = low[KEY_MAX_LEN - 2 - s];
        }
        low[0] = lower_byte(c);

        let word = is_word(c);
        let space = is_space(c);
        let member = word | (c == 45) | (c == 47);
        let len = if member {
            if token.len < REF_CAP {
                token.len + 1
            } else {
                REF_CAP
            }
        } else {
            0
        };
        token = RefHit {
            ok: word & (c != 95) & (len >= 4) & (len <= REF_MAX_LEN),
            acc: if member & (len <= REF_MAX_LEN) {
                token.acc * 256 + c as Field
            } else {
                0
            },
            len,
            digit: member & (is_digit(c) | token.digit),
        };

        let gap = if space { gaps[0] } else { token };
        let separated = if pack_low::<3>(low) == pack_str("no.") {
            gaps[2]
        } else if pack_low::<2>(low) == pack_str("no") {
            gaps[1]
        } else if pack_low::<6>(low) == pack_str("number") {
            gaps[5]
        } else if (c == 35) | (c == 58) {
            gaps[0]
        } else {
            NO_REF
        };
        let key = if space { keys[0] } else { separated };

        let after = if pack_low::<7>(low) == pack_str("invoice") {
            keys[6]
        } else if pack_low::<3>(low) == pack_str("inv") {
            keys[2]
        } else if pack_low::<7>(low) == pack_str("receipt") {
            keys[6]
        } else if pack_low::<4>(low) == pack_str("bill") {
            keys[3]
        } else if pack_low::<9>(low) == pack_str("statement") {
            keys[8]
        } else {
            NO_REF
        };

        // `\b` is settled one byte late, where the byte in front of the keyword is the one in hand.
        // Sweeping backwards, the last write is the leftmost match, which is the one the
        // reference's single `match` returns.
        if pending.ok & !word {
            hit = pending;
        }
        if (i == 0) & after.ok {
            hit = after;
        }
        pending = after;

        for s in 0..5 {
            gaps[5 - s] = gaps[4 - s];
        }
        gaps[0] = gap;
        for s in 0..8 {
            keys[8 - s] = keys[7 - s];
        }
        keys[0] = key;
    }

    if hit.digit {
        Poseidon2::hash([hit.acc, hit.len as Field], 2)
    } else {
        0
    }
}

// ---------------------------------------------------------------------------------------------
// classify
// ---------------------------------------------------------------------------------------------

/// Score every currency figure in `body` and return the winner.
pub fn classify(body: BoundedVec<u8, BODY_MAX_LEN>, witness: ClassifyWitness) -> Picked {
    assert_weights(witness.weights_hash);

    let b = body_of(body);
    let offsets = witness.candidate_offsets.storage();
    let n = witness.candidate_offsets.len();

    // Safety: nothing downstream trusts this list. The sweep below constrains it to be exactly the
    // offsets `could_start` admits, in order, and the compaction after that constrains the witness
    // candidates to be exactly the ones among them the parse accepts.
    let probed = unsafe { probe_hint(b) };
    let probes = probed.storage();
    let m = probed.len();

    // Walk every offset against that list in lockstep, over a window that shifts rather than being
    // rebuilt, so each byte is classified once. A start the list omits, an offset it invents and an
    // out-of-order list all break the same equality; a body whose starts outrun `MAX_PROBES` has no
    // witness rather than a truncated one. The currency the whole document is written in rides
    // along, because it is read off the same bytes and a second pass would classify them again.
    let mut w: [u8; PROBE_WIN] = [0; PROBE_WIN];
    let mut digit: [bool; PROBE_WIN] = [false; PROBE_WIN];
    let mut sep: [bool; PROBE_WIN] = [false; PROBE_WIN];
    for k in 0..PROBE_WIN {
        let c = at(b, k);
        w[k] = c;
        digit[k] = is_digit(c);
        sep[k] = is_sep(c);
    }
    let mut cursor: u32 = 0;
    let mut prev: u8 = 0;
    let mut prev_digit = false;
    let mut prev_sep = false;
    let mut prev2_digit = false;
    let mut named: [bool; 3] = [false; 3];

    for i in 0..BODY_MAX_LEN {
        let here = currency_at(w[0], win_pack3(w, 0), prev, w[3]);
        for k in 0..3 {
            named[k] = named[k] | here[k];
        }

        let could = could_start(digit, sep, prev_digit, prev_sep, prev2_digit);
        let cued = probes[if cursor < MAX_PROBES { cursor } else { 0 }];
        assert(
            could == ((cursor < m) & (cued == i)),
            "body has more currency-figure starts than the scan admits",
        );
        cursor += could as u32;

        prev = w[0];
        prev2_digit = prev_digit;
        prev_digit = digit[0];
        prev_sep = sep[0];
        for k in 0..(PROBE_WIN - 1) {
            w[k] = w[k + 1];
            digit[k] = digit[k + 1];
            sep[k] = sep[k + 1];
        }
        let c = at(b, i + PROBE_WIN);
        w[PROBE_WIN - 1] = c;
        digit[PROBE_WIN - 1] = is_digit(c);
        sep[PROBE_WIN - 1] = is_sep(c);
    }
    assert(cursor == m, "body has more currency-figure starts than the scan admits");

    // Settled before the figure count, so a body that names no currency says so rather than
    // reporting the empty witness that follows from it.
    let currency = settle_currency(named);
    assert(currency != 0, "body does not name exactly one currency");
    assert(n != 0, "body carries no currency figure");

    // The parse, at those offsets only, against the witness in the same lockstep. Every offset the
    // parse would accept is probed here, so a figure the witness omits is still found and still
    // breaks the equality, and the cursor reaching `n` is what makes the supplied set the whole set.
    let mut list: [Candidate; MAX_CANDIDATES] =
        [Candidate { offset: 0, minor: 0, currency: 0 }; MAX_CANDIDATES];
    let mut taken: u32 = 0;
    for j in 0..MAX_PROBES {
        let live = j < m;
        let start = if live { probes[j] } else { 0 };
        let (hit, c) = scan_candidate(body, start, currency);
        let real = hit & live;
        let slot = if taken < MAX_CANDIDATES { taken } else { 0 };
        // Named before the lockstep, so a body that simply carries too many figures says so
        // instead of reporting the witness that could not have covered them.
        assert(
            !(hit & live & (taken == MAX_CANDIDATES)),
            "body carries more currency figures than MAX_CANDIDATES",
        );
        assert(
            real == (live & (taken < n) & (offsets[slot] == start)),
            "candidate offsets are not every currency figure",
        );
        if real {
            list[slot] = c;
        }
        taken += real as u32;
    }
    assert(taken == n, "candidate offsets are not every currency figure");
    let candidates = BoundedVec::from_parts(list, n);

    let paired = pair_sums(candidates);

    let mut scores: [i32; MAX_CANDIDATES] = [0; MAX_CANDIDATES];
    let mut best: u32 = 0;
    let mut best_score: i32 = 0;
    let mut seen = false;
    for j in 0..MAX_CANDIDATES {
        if j < n {
            scores[j] = score(features_with(body, candidates, j, paired[j]));
            // Strictly greater, so a tie keeps the earlier — and therefore lower — offset.
            if !seen | (scores[j] > best_score) {
                best = j;
                best_score = scores[j];
                seen = true;
            }
        }
    }
    let winner = list[best];

    // Against the best DIFFERENT amount: the same figure repeated is agreement, not ambiguity.
    let mut rival: i32 = 0;
    let mut rivalled = false;
    for j in 0..MAX_CANDIDATES {
        if (j < n) & (list[j].minor != winner.minor) & (!rivalled | (scores[j] > rival)) {
            rival = scores[j];
            rivalled = true;
        }
    }

    Picked {
        amount: winner.minor,
        currency: winner.currency,
        reference: find_reference(b),
        margin: best_score - rival,
    }
}

// ---------------------------------------------------------------------------------------------

mod tests {
    use crate::{BODY_MAX_LEN, MAX_CANDIDATES};
    use super::{
        Candidate, classify, ClassifyWitness, document_currency, features, MAX_PROBES, Picked,
        scan_candidate, score, WEIGHTS,
    };
    use poseidon::poseidon2::Poseidon2;

    global GBP: Field = 0x474250;
    global USD: Field = 0x555344;
    global EUR: Field = 0x455552;
    global POUND: u8 = 0xa3;

    fn weights_hash() -> Field {
        let mut packed: [Field; 6] = [0; 6];
        for i in 0..6 {
            packed[i] = WEIGHTS[i] as Field;
        }
        Poseidon2::hash(packed, 6)
    }

    fn text<let N: u32>(s: str<N>) -> BoundedVec<u8, BODY_MAX_LEN> {
        BoundedVec::from_parts(
            {
                let mut a: [u8; BODY_MAX_LEN] = [0; BODY_MAX_LEN];
                let b = s.as_bytes();
                for i in 0..N {
                    a[i] = b[i];
                }
                a
            },
            N,
        )
    }

    fn picked<let N: u32>(body: BoundedVec<u8, BODY_MAX_LEN>, offsets: [u32; N]) -> Picked {
        classify(
            body,
            ClassifyWitness {
                candidate_offsets: BoundedVec::from_array(offsets),
                weights_hash: weights_hash(),
            },
        )
    }

    /// The candidates at `offsets`, and what the model scores each of them. The currency is passed
    /// rather than read off the body, so a constrained test does not pay for a body-length pass.
    fn scored<let N: u32>(
        body: BoundedVec<u8, BODY_MAX_LEN>,
        offsets: [u32; N],
        currency: Field,
    ) -> ([Candidate; MAX_CANDIDATES], [i32; N]) {
        let mut list: [Candidate; MAX_CANDIDATES] =
            [Candidate { offset: 0, minor: 0, currency: 0 }; MAX_CANDIDATES];
        for j in 0..N {
            let (hit, c) = scan_candidate(body, offsets[j], currency);
            assert(hit, "offset is not a currency figure");
            list[j] = c;
        }
        let all = BoundedVec::from_parts(list, N);
        let mut out: [i32; N] = [0; N];
        for j in 0..N {
            out[j] = score(features(body, all, j));
        }
        (list, out)
    }

    /// The `invoice-nine-figures` vector's canonicalised body, byte for byte. The pound sign is
    /// 0xa3, the single byte the reference reads it as.
    fn invoice() -> BoundedVec<u8, BODY_MAX_LEN> {
        let mut b: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
        b.extend_from_array(
            "<html><body style=\"font-family:Arial,sans-serif\">\r\n<h1>Harbour Freight Ltd</h1>\r\n<p>Invoice #TC-2026-04417</p>\r\n<p>Billing period 1 to 31 March 2026</p>\r\n<table cellpadding=\"6\">\r\n<tr><td>Business broadband, 12 month term</td><td>"
                .as_bytes(),
        );
        b.push(POUND);
        b.extend_from_array("429.00</td></tr>\r\n<tr><td>Managed router rental</td><td>".as_bytes());
        b.push(POUND);
        b.extend_from_array("165.00</td></tr>\r\n<tr><td>Static IP block</td><td>".as_bytes());
        b.push(POUND);
        b.extend_from_array("16.00</td></tr>\r\n<tr><td>Out of hours support</td><td>".as_bytes());
        b.push(POUND);
        b.extend_from_array("24.00</td></tr>\r\n<tr><td>Subtotal</td><td>".as_bytes());
        b.push(POUND);
        b.extend_from_array("620.00</td></tr>\r\n<tr><td>VAT at 20%</td><td>".as_bytes());
        b.push(POUND);
        b.extend_from_array(
            "124.00</td></tr>\r\n<tr><td><strong>Total due</strong></td><td><strong>".as_bytes(),
        );
        b.push(POUND);
        b.extend_from_array(
            "744.00</strong></td></tr>\r\n</table>\r\n<div style=\"margin-top:18px;padding:12px;border:1px solid #cccccc;background:#f6f6f6\">\r\nAmount due by 14 April 2026: "
                .as_bytes(),
        );
        b.push(POUND);
        b.extend_from_array(
            "744.00\r\n</div>\r\n<p>Pay by bank transfer quoting the invoice number. Late payment carries interest at the\r\nstatutory rate. Our registered office is 4 Wharf Road, Bristol. Company number 09912847.</p>\r\n<p>Balance due "
                .as_bytes(),
        );
        b.push(POUND);
        b.extend_from_array("744.00. Thank you for your business.</p>\r\n</body></html>\r\n"
            .as_bytes());
        b
    }

    global INVOICE_OFFSETS: [u32; 9] = [230, 287, 338, 393, 436, 482, 552, 707, 923];

    #[test]
    fn invoice_body_is_the_vector() {
        let b = invoice();
        assert_eq(b.len(), 981);
        assert_eq(b.get(229), POUND);
        assert_eq(b.get(922), POUND);
    }

    // Brillig. `classify` sweeps every byte offset, and the constrained backend unrolls that
    // sweep; `nargo compile` is what proves the sweep holds as constraints.
    //
    /// The nine-figure invoice: 744.00 by label, repetition and subtotal + tax, never 620.00 or
    /// 124.00. Every value here is the reference's own output for this body.
    #[test]
    unconstrained fn invoice_picks_the_payable_total() {
        let p = picked(invoice(), INVOICE_OFFSETS);
        assert_eq(p.amount, 74400);
        assert(p.amount != 62000, "picked the subtotal");
        assert(p.amount != 12400, "picked the tax");
        assert_eq(p.currency, GBP);
        // 21.70 for the emphasised "Total due" row against 1.60 for a bare line item.
        assert_eq(p.margin, 2010);
        assert(p.reference != 0, "reference TC-2026-04417 not found");
    }

    /// A zero figure is not an addend, so it cannot make every other figure a pair sum.
    ///
    /// `pair_sums` asks that neither addend is zero where the per-candidate spelling asked that
    /// neither equals the candidate's own value. Given `a + b == mine` the two are the same
    /// condition, and a zero candidate is the one place they would part company if they were not.
    #[test]
    fn a_zero_figure_is_not_an_addend() {
        let body = invoice();
        let minors: [Field; 4] = [0, 300, 700, 1000];
        let mut list: [Candidate; MAX_CANDIDATES] =
            [Candidate { offset: 0, minor: 0, currency: 0 }; MAX_CANDIDATES];
        for j in 0..4 {
            list[j] = Candidate { offset: 100, minor: minors[j], currency: GBP };
        }
        let all = BoundedVec::from_parts(list, 4);

        assert_eq(features(body, all, 3).pair_sum, 1); // 1000 is 300 + 700
        assert_eq(features(body, all, 2).pair_sum, 0); // 700 is not 0 + 700
        assert_eq(features(body, all, 1).pair_sum, 0);
        assert_eq(features(body, all, 0).pair_sum, 0);
    }

    /// Every figure in the body scores the way the reference scores it.
    #[test]
    fn invoice_features_match_the_reference() {
        let body = invoice();
        let (list, scores) = scored(body, INVOICE_OFFSETS, GBP);
        let minors: [Field; 9] = [42900, 16500, 1600, 2400, 62000, 12400, 74400, 74400, 74400];
        let expect: [i32; 9] = [160, 160, 160, 160, -120, -260, 2170, 2120, 2120];
        for j in 0..9 {
            assert_eq(list[j].minor, minors[j]);
            assert_eq(list[j].currency, GBP);
            assert_eq(scores[j], expect[j]);
        }

        let all = BoundedVec::from_parts(list, 9);
        // The pair signal is subtotal + tax, and only the total carries it.
        assert_eq(features(body, all, 6).pair_sum, 1);
        assert_eq(features(body, all, 4).pair_sum, 0);
        // Nearest wins: the VAT row takes "vat" from its own row, not "subtotal" from the one
        // above it. Reaching past a figure onto the row below is what picked the subtotal.
        assert_eq(features(body, all, 5).label, -3);
        assert_eq(features(body, all, 6).label, 8);
        // Emphasis is per occurrence: only the <strong> row carries it.
        assert_eq(features(body, all, 6).emph, 1);
        assert_eq(features(body, all, 7).emph, 0);
    }

    /// Dropping a figure from the witness is not a shorter scan, it is an invalid one.
    #[test(should_fail_with = "candidate offsets are not every currency figure")]
    unconstrained fn a_hidden_figure_has_no_witness() {
        let _ = picked(invoice(), [230, 287, 338, 393, 436, 482, 552, 707]);
    }

    /// More figures than `MAX_CANDIDATES` is unprovable, not scored over a truncated set, and it
    /// says which bound it hit.
    #[test(should_fail_with = "body carries more currency figures than MAX_CANDIDATES")]
    unconstrained fn too_many_figures_has_no_witness() {
        let mut body: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
        for _ in 0..(MAX_CANDIDATES + 1) {
            body.extend_from_array("$1.00 ".as_bytes());
        }
        let mut list: [u32; MAX_CANDIDATES] = [0; MAX_CANDIDATES];
        for j in 0..MAX_CANDIDATES {
            list[j] = j * 6 + 1;
        }
        let _ = picked(body, list);
    }

    /// A body of dates and figures still has a witness.
    ///
    /// A date is the near miss the probe sweep cannot tell from a figure without parsing it, so
    /// `MAX_PROBES` has to carry one per figure on top of the figures themselves. The three real
    /// invoices in the extension's corpus probe 15, 6 and 7 offsets against 15, 3 and 7 figures.
    #[test]
    unconstrained fn dates_do_not_crowd_out_the_figures() {
        let mut body: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
        body.extend_from_array("$".as_bytes());
        for _ in 0..MAX_CANDIDATES {
            body.extend_from_array("02.08.2026 12.34 ".as_bytes());
        }
        let mut list: [u32; MAX_CANDIDATES] = [0; MAX_CANDIDATES];
        for j in 0..MAX_CANDIDATES {
            list[j] = j * 17 + 12;
        }
        let _ = picked(body, list);
    }

    /// More possible starts than `MAX_PROBES` is unprovable the same way more figures than
    /// `MAX_CANDIDATES` is. `1.234 ` is a start the parse then refuses, because the digit behind
    /// the two decimals puts the match inside a longer number.
    #[test(should_fail_with = "body has more currency-figure starts than the scan admits")]
    unconstrained fn too_many_starts_has_no_witness() {
        let mut body: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
        for _ in 0..(MAX_PROBES + 1) {
            body.extend_from_array("1.234 ".as_bytes());
        }
        body.extend_from_array("$5.00".as_bytes());
        let _ = picked(body, [(MAX_PROBES + 1) * 6 + 1]);
    }

    #[test(should_fail_with = "classifier weights hash mismatch")]
    unconstrained fn the_model_is_committed() {
        let _ = classify(
            invoice(),
            ClassifyWitness {
                candidate_offsets: BoundedVec::from_array(INVOICE_OFFSETS),
                weights_hash: 1,
            },
        );
    }

    /// The one currency the body names, however it names it. Nothing else is a candidate's
    /// currency, so a figure carrying no mark of its own still knows what it is denominated in.
    #[test]
    unconstrained fn the_document_names_the_currency() {
        assert_eq(document_currency(text("Total due 49.99 EUR")), EUR);
        assert_eq(document_currency(text("Unit Price $ Amount $")), USD);
        // Codes sit on a word boundary, so a word that merely contains one names nothing.
        assert_eq(document_currency(text("EURO rates and $12.00")), USD);
        // More or less than one is no currency, and `classify` is what refuses the body for it.
        assert_eq(document_currency(text("10.00 or 12.00")), 0);
        assert_eq(document_currency(text("$10.00 or 12.00 EUR")), 0);
    }

    /// Two currencies make every sum below meaningless, so the body has no witness rather than a
    /// candidate set that adds pounds to dollars.
    #[test(should_fail_with = "body does not name exactly one currency")]
    unconstrained fn two_currencies_have_no_witness() {
        let mut body: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
        body.extend_from_array("Total ".as_bytes());
        body.push(POUND);
        body.extend_from_array("10.00 or $12.00".as_bytes());
        let _ = picked(body, [7]);
    }

    #[test(should_fail_with = "body does not name exactly one currency")]
    unconstrained fn a_body_naming_no_currency_has_no_witness() {
        let _ = picked(text("Total 10.00"), [6]);
    }

    /// A figure carrying no mark of its own is still a figure. This is the ordinary shape of an
    /// invoice's totals block: the currency is declared once and every figure under it is bare.
    #[test]
    fn a_bare_figure_is_a_figure() {
        let (list, _) = scored(text("Amount due 2,231.46 Subtotal 1,859.55"), [11, 29], GBP);
        assert_eq(list[0].minor, 223146);
        assert_eq(list[1].minor, 185955);
        assert_eq(list[1].currency, GBP);
    }

    #[test]
    fn a_trailing_code_is_a_figure() {
        let (list, _) = scored(text("Total due 1,234.56 USD today"), [10], USD);
        assert_eq(list[0].minor, 123456);
        assert_eq(list[0].currency, USD);
    }

    /// The every-offset scan must not split one figure into several: the digits inside
    /// "1,234.56 USD" do not start figures of their own.
    #[test]
    fn a_figure_starts_only_at_its_own_front() {
        let body = text("Total due 1,234.56 USD today");
        for k in 11..17 {
            let (hit, _) = scan_candidate(body, k, USD);
            assert(!hit, "a figure started inside another");
        }
    }

    /// Two decimals behind a separator is the whole shape, so a run without them is no figure and
    /// a date is not one either: `12.04.2026` offers `12.04` and the `.2` behind it refuses it.
    #[test]
    fn an_integer_and_a_date_are_not_figures() {
        let body = text("Invoice no. 12345 dated 12.04.2026");
        for k in 0..34 {
            let (hit, _) = scan_candidate(body, k, GBP);
            assert(!hit, "a number with no decimals scored as a figure");
        }
    }

    /// Shapes the invoice vector does not carry, each checked against the reference's own output:
    /// both thousands conventions, and a symbol the figure does not touch.
    #[test]
    unconstrained fn awkward_numbers_match_the_reference() {
        let mut grouped: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
        grouped.extend_from_array("Grand Total: ".as_bytes());
        grouped.push(POUND);
        grouped.extend_from_array("1,234.56 due".as_bytes());
        let g = picked(grouped, [14]);
        assert_eq(g.amount, 123456);
        assert_eq(g.currency, GBP);
        assert_eq(g.margin, 420);

        // The last separator is the decimal point, so the dots here group and the comma divides.
        // Reading the comma alone would call this 234.56, a thousandfold error.
        let c = picked(text("Amount due 1.234,56 USD now"), [11]);
        assert_eq(c.amount, 123456);
        assert_eq(c.currency, USD);
        assert_eq(c.margin, 1400);

        let mut spaced: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
        spaced.extend_from_array("Balance due ".as_bytes());
        spaced.push(POUND);
        spaced.extend_from_array(" 89.50 today".as_bytes());
        let s = picked(spaced, [14]);
        assert_eq(s.amount, 8950);
        assert_eq(s.margin, 1400);
    }

    /// Two groups under either convention, and one group too many under neither.
    ///
    /// The group count is where the reference stops: `1,234,567,890.12` is no figure at all, and
    /// not `1,234,567.89` with a tail, because nothing numeric may touch the end of a match.
    #[test]
    unconstrained fn two_groups_are_the_most_a_figure_carries() {
        let english = picked(text("Grand Total: $1,234,567.89 due"), [14]);
        assert_eq(english.amount, 123456789);
        assert_eq(english.currency, USD);

        let german = picked(text("Gesamtbetrag 1.234.567,89 EUR"), [13]);
        assert_eq(german.amount, 123456789);
        assert_eq(german.currency, EUR);

        let body = text("Total $1,234,567,890.12 due");
        for k in 0..27 {
            let (hit, _) = scan_candidate(body, k, USD);
            assert(!hit, "a fourth group scored as a figure");
        }
    }

    /// The emphasis test is a size threshold, not the presence of a font-size: 28px is not
    /// emphasis, 38px and 1.5em are, and so is <b>.
    #[test]
    fn emphasis_matches_the_reference() {
        let (_, small) = scored(
            text(
                "<div style=\"font-size:28px\">Total due $100.00</div> subtotal $40.00 tax $60.00",
            ),
            [39, 62, 73],
            USD,
        );
        assert_eq(small, [1860, -120, -260]);

        let (_, large) = scored(
            text(
                "<div style=\"font-size: 38px\">Total due $100.00</div> subtotal $40.00 tax $60.00",
            ),
            [40, 63, 74],
            USD,
        );
        assert_eq(large, [1910, -70, -210]);

        let (_, mixed) = scored(
            text("<b>Total due</b> $12.00 and font-size:1.5em $9.00"),
            [18, 45],
            USD,
        );
        assert_eq(mixed, [1450, 210]);
    }

    /// A reference needs the keyword, the separator and a digit in the token. The token class
    /// carries '-' and '/'.
    #[test]
    unconstrained fn a_reference_needs_a_digit() {
        let mut slashed: BoundedVec<u8, BODY_MAX_LEN> = BoundedVec::new();
        slashed.extend_from_array("Invoice no. INV-2026/77 total due ".as_bytes());
        slashed.push(POUND);
        slashed.extend_from_array("1,000.00 vat ".as_bytes());
        slashed.push(POUND);
        slashed.extend_from_array("200.00 subtotal ".as_bytes());
        slashed.push(POUND);
        slashed.extend_from_array("800.00".as_bytes());
        let p = picked(slashed, [35, 49, 66]);
        assert_eq(p.amount, 100000);
        assert_eq(p.currency, GBP);
        assert_eq(p.margin, 1980);
        assert(p.reference != 0, "INV-2026/77 is a reference");

        let wordy = picked(text("Invoice #NOTANUMBER total due $12.00"), [31]);
        assert_eq(wordy.reference, 0);
    }
}

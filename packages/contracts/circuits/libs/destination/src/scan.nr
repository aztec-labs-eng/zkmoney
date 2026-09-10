//! Finding every label in a window of the signed body that names where to pay, and reading it.
//!
//! A port of the destination half of `packages/mail-core/src/payout.ts`, which already reads a
//! remittance block correctly on real invoices. What is ported is the shape of a match, not the
//! regex engine: this recognises a SUPERSET of what `payoutInBody` matches, which is the safe
//! direction. A label this admits and the reference does not costs a refusal; a label the reference
//! admits and this does not would let a second printed account go unseen, and the whole point of
//! the scan is that it cannot.
//!
//! Where it is deliberately wider than the reference: the line-start and mid-line forms are one
//! rule, `[^A-Za-z]` before the label, so a qualifier like `Beneficiary ` needs no case of its own;
//! the gap is any run of `[ \t:=]` rather than that alternation; and the optional `number`/`no.`/`#`
//! is admitted after an `account` label in the IBAN slot as well as the account-number one.
//!
//! Where it is narrower, and each is a bound rather than a rule: the gap after a label runs to
//! `GAP_MAX` bytes, the space inside `sort code` to `SORT_GAP_MAX`, and the run an IBAN is read out
//! of to `IBAN_RAW_MAX`, which is the reference's own cap.
//!
//! # Completeness
//!
//! `could_label` is tested at EVERY owned offset, and it is necessary for every match `read_at`
//! could make, so the parse is skipped only where no label could start. The sweep COUNTS the
//! offsets it admits; the list the parse opens is an unconstrained hint, held to that count, to
//! strictly increasing order, and to every entry really being such an offset. A set of `m` distinct
//! members of a set the sweep sized at `m` is the whole set, so a prover cannot drop a label by
//! leaving it off the list. A window with more label starts than the bound has no witness rather
//! than a truncated scan.

use crate::bytes::{is_alnum, is_alpha, is_blank, is_digit, lower, upper};
use crate::hash::pack_le;
use crate::iban::iban_of;
use crate::{DEST_NONE, DestState, IBAN_MAX_LEN, UK_ACCOUNT_LEN, UK_SORT_LEN, merge};

/// Bytes from a label's first byte that a match can reach: the label, an optional `number`, the
/// gap, the widest value, and the byte after it that ends a digit run.
///
/// This is also the forward halo a leaf of the recursion tree must read past its own chunk, and
/// `invoice_claim::boundary::HALO_FWD` is sized against it.
pub global DEST_REACH: u32 = 72;

/// Label starts a whole body may hold, and the bound a caller scanning one window uses. A chunk of
/// a recursion tree passes its own, smaller. A window naming more is unprovable rather than
/// scanned in part, so this is a liveness bound, never a soundness one.
pub global DEST_MAX_PROBES: u32 = 32;

/// Bytes of `[ \t:=]` a label may be separated from its value by.
global GAP_MAX: u32 = 4;

/// Blanks admitted between a label and an `account number`-style qualifier, and inside `sort code`.
global TRAIL_GAP_MAX: u32 = 2;
global SORT_GAP_MAX: u32 = 2;

/// The reference's own cap on the raw run an IBAN is read out of: `[A-Z0-9][A-Z0-9 \t-]{13,48}`.
global IBAN_RAW_MAX: u32 = 49;

/// The three lowered bytes every label opens with. Cheap enough to test at every offset, and
/// necessary for all of `iban`, `account`, `acct`, `acc`, `a/c`, `sort code` and `sortcode`.
global W_IBA: Field = 0x696261;
global W_ACC: Field = 0x616363;
global W_A_C: Field = 0x612f63;
global W_SOR: Field = 0x736f72;

/// Bytes a label could start at, from the byte before it and the three from it.
pub fn could_label(prev: u8, c0: u8, c1: u8, c2: u8) -> bool {
    let head = (lower(c0) as Field * 256 + lower(c1) as Field) * 256 + lower(c2) as Field;
    // One rule for both of the reference's anchors: a label never continues a word.
    !is_alpha(prev)
        & ((head == W_IBA) | (head == W_ACC) | (head == W_A_C) | (head == W_SOR))
}

/// Read every payout label the owned offsets of `window` start, and reduce them to one state.
///
/// `OWN_START ..< OWN_END` are the offsets this call is answerable for. The monolithic circuit owns
/// its whole window; a leaf of the tree owns its chunk and reads its halos, so a label straddling a
/// chunk edge is read once, whole, by the chunk holding its first byte.
pub fn scan<let N: u32, let OWN_START: u32, let OWN_END: u32, let PROBES: u32>(
    window: [u8; N],
) -> DestState {
    scan_upto::<N, OWN_START, OWN_END, PROBES>(window, OWN_END)
}

/// `scan` over an owned range that ends at `own_end`, a runtime bound at most `OWN_END`.
///
/// A page leaf owns as much drawn text as its window drew, which no compile-time bound says; a
/// label starting past `own_end` is the next leaf's. At a constant `own_end` the bound folds and
/// this is `scan` to the gate.
pub fn scan_upto<let N: u32, let OWN_START: u32, let OWN_END: u32, let PROBES: u32>(
    window: [u8; N],
    own_end: u32,
) -> DestState {
    assert(own_end <= OWN_END, "owned range ends past the window's bound");
    // Safety: nothing downstream trusts this list. The count, the ordering and the per-entry check
    // below constrain it to be exactly the offsets `could_label` admits.
    let probed = unsafe { probe_hint::<N, OWN_START, OWN_END, PROBES>(window, own_end) };
    let probes = probed.storage();
    let m = probed.len();

    let mut prev: u8 = 0;
    let mut c0 = at(window, 0);
    let mut c1 = at(window, 1);
    let mut c2 = at(window, 2);
    let mut cursor: u32 = 0;

    for i in 0..N {
        // The comptime bounds cost nothing per byte; the runtime one folds where it is constant.
        let could =
            (i >= OWN_START) & (i < OWN_END) & (i < own_end) & could_label(prev, c0, c1, c2);
        cursor += could as u32;

        prev = c0;
        c0 = c1;
        c1 = c2;
        c2 = at(window, i + 3);
    }
    assert(cursor == m, "signed body holds more payout labels than the scan admits");

    let mut state = DEST_NONE;
    let mut previous: u32 = 0;
    let mut seen = false;
    for j in 0..PROBES {
        let live = j < m;
        let start = if live { probes[j] } else { 0 };

        // Strictly increasing, so the entries are distinct; each one really starts a label the
        // sweep counted. `m` distinct members of a set the sweep sized at `m` are the whole set,
        // which is what a per-byte comparison against this list would otherwise have to establish.
        assert(!(live & seen) | (start > previous), "payout labels are not in offset order");
        previous = if live { start } else { previous };
        seen = seen | live;

        let mut reach: [u8; DEST_REACH] = [0; DEST_REACH];
        for k in 0..DEST_REACH {
            reach[k] = at(window, start + k);
        }
        let named = (start >= OWN_START)
            & (start < OWN_END)
            & (start < own_end)
            & could_label(back(window, start), reach[0], reach[1], reach[2]);
        assert(!live | named, "a listed offset does not start a payout label");

        let reading = read_at(reach);
        state = merge(state, if live { reading } else { DEST_NONE });
    }
    state
}

unconstrained fn probe_hint<let N: u32, let OWN_START: u32, let OWN_END: u32, let PROBES: u32>(
    window: [u8; N],
    own_end: u32,
) -> BoundedVec<u32, PROBES> {
    let mut out: BoundedVec<u32, PROBES> = BoundedVec::new();
    for i in 0..N {
        let could = (i >= OWN_START)
            & (i < OWN_END)
            & (i < own_end)
            & could_label(back(window, i), at(window, i), at(window, i + 1), at(window, i + 2));
        if could & (out.len() < PROBES) {
            out.push(i);
        }
    }
    out
}

/// What one label start says, or `DEST_NONE` when the bytes after it are not a destination.
fn read_at(w: [u8; DEST_REACH]) -> DestState {
    let iban_label = word_at(w, 0, "iban".as_bytes());
    let account_label = word_at(w, 0, "account".as_bytes());
    let acct_label = word_at(w, 0, "acct".as_bytes());
    let acc_label = word_at(w, 0, "acc".as_bytes());
    let a_c_label = word_at(w, 0, "a/c".as_bytes());
    let (sort_label, sort_end) = sort_label_end(w);

    // At most one of these opens at any offset, and the account alternation takes its longest
    // match, which is the one the reference's ordering reaches. So there is one value to find.
    let (end, trailing) = if iban_label {
        (4, false)
    } else if account_label {
        (7, true)
    } else if acct_label {
        (4, true)
    } else if acc_label {
        (3, true)
    } else if a_c_label {
        (3, true)
    } else if sort_label {
        (sort_end, false)
    } else {
        (0, false)
    };
    let (introduced, value) = value_start(w, end, trailing);

    // The same word opens an IBAN on a European invoice and eight digits on a British one, so both
    // parsers are run and each rejects the other's value rather than either label having to guess.
    let named = iban_label | account_label;
    let numbered = account_label | acct_label | acc_label | a_c_label;

    DestState {
        iban: if named & introduced { read_iban(w, value) } else { 0 },
        iban_split: false,
        sort: if sort_label & introduced { read_sort(w, value) } else { 0 },
        sort_split: false,
        account: if numbered & introduced { read_account(w, value) } else { 0 },
        account_split: false,
    }
}

/// `sort[ \t]*code`, and where it ends.
fn sort_label_end(w: [u8; DEST_REACH]) -> (bool, u32) {
    let head = word_at(w, 0, "sort".as_bytes());
    let mut q: u32 = 4;
    for _ in 0..SORT_GAP_MAX {
        q = if is_blank(at(w, q)) { q + 1 } else { q };
    }
    (head & word_at(w, q, "code".as_bytes()), q + 4)
}

/// Where a label's value begins, and whether anything separated the two.
///
/// The reference introduces a value with a colon, an equals sign or a run of blanks, and admits an
/// optional `number`/`no`/`no.`/`#` in front of that. Something has to be there: `quoting your
/// account number in the reference` introduces nothing.
fn value_start(w: [u8; DEST_REACH], label_end: u32, trailing: bool) -> (bool, u32) {
    let mut q = label_end;
    for _ in 0..TRAIL_GAP_MAX {
        q = if is_blank(at(w, q)) { q + 1 } else { q };
    }
    let after_word = if word_at(w, q, "number".as_bytes()) {
        q + 6
    } else if word_at(w, q, "no.".as_bytes()) {
        q + 3
    } else if word_at(w, q, "no".as_bytes()) {
        q + 2
    } else if at(w, q) == 35 {
        q + 1
    } else {
        label_end
    };

    let mut p = if trailing { after_word } else { label_end };
    let mut taken: u32 = 0;
    for _ in 0..GAP_MAX {
        let c = at(w, p);
        let gap = is_blank(c) | (c == 58) | (c == 61);
        p = if gap { p + 1 } else { p };
        taken = if gap { taken + 1 } else { taken };
    }
    (taken != 0, p)
}

/// The IBAN at the head of the run beginning at `v`, as `iban_hash`, or zero.
///
/// `ibanPrefix`'s packing: the run's blanks and hyphens are dropped and its letters upper-cased,
/// and the country's own length then says where the number ends.
fn read_iban(w: [u8; DEST_REACH], v: u32) -> Field {
    let mut chars: [u8; IBAN_MAX_LEN] = [0; IBAN_MAX_LEN];
    let mut count: u32 = 0;
    // The reference's value class opens on `[A-Z0-9]`, so a run led by a separator is no run.
    let mut ended = !is_alnum(at(w, v));

    for k in 0..IBAN_RAW_MAX {
        let c = at(w, v + k);
        let keep = is_alnum(c);
        ended = ended | !(keep | is_blank(c) | (c == 45));
        let take = keep & !ended & (count < IBAN_MAX_LEN);
        let slot = if take { count } else { 0 };
        let held = chars[slot];
        chars[slot] = if take { upper(c) } else { held };
        count = if take { count + 1 } else { count };
    }

    iban_of(chars, count)
}

/// `\d{2}[ \t-]?\d{2}[ \t-]?\d{2}(?!\d)`, hyphenated the way it is printed and checked.
fn read_sort(w: [u8; DEST_REACH], v: u32) -> Field {
    let a0 = at(w, v);
    let a1 = at(w, v + 1);
    let mut p = v + 2;
    p = if separated(at(w, p)) { p + 1 } else { p };
    let b0 = at(w, p);
    let b1 = at(w, p + 1);
    let mut q = p + 2;
    q = if separated(at(w, q)) { q + 1 } else { q };
    let c0 = at(w, q);
    let c1 = at(w, q + 1);

    let ok = is_digit(a0)
        & is_digit(a1)
        & is_digit(b0)
        & is_digit(b1)
        & is_digit(c0)
        & is_digit(c1)
        & !is_digit(at(w, q + 2));

    let text: [u8; UK_SORT_LEN] = [a0, a1, 45, b0, b1, 45, c0, c1];
    if ok {
        pack_le(text)[0]
    } else {
        0
    }
}

fn separated(c: u8) -> bool {
    is_blank(c) | (c == 45)
}

/// `\d{6,8}(?!\d)`, padded to eight the way the banks pad it.
fn read_account(w: [u8; DEST_REACH], v: u32) -> Field {
    let mut run: u32 = 0;
    let mut ended = false;
    for k in 0..(UK_ACCOUNT_LEN + 1) {
        ended = ended | !is_digit(at(w, v + k));
        run = if ended { run } else { run + 1 };
    }
    let ok = (run >= 6) & (run <= UK_ACCOUNT_LEN);

    let pad = UK_ACCOUNT_LEN - (if ok { run } else { UK_ACCOUNT_LEN });
    let mut text: [u8; UK_ACCOUNT_LEN] = [48; UK_ACCOUNT_LEN];
    for k in 0..UK_ACCOUNT_LEN {
        let inside = k < run;
        let slot = if inside { pad + k } else { 0 };
        let held = text[slot];
        text[slot] = if inside { at(w, v + k) } else { held };
    }

    if ok {
        pack_le(text)[0]
    } else {
        0
    }
}

fn word_at<let W: u32>(w: [u8; DEST_REACH], from: u32, word: [u8; W]) -> bool {
    let mut ok = true;
    for j in 0..W {
        ok = ok & (lower(at(w, from + j)) == word[j]);
    }
    ok
}

/// `window[i]`, zero past either end. The scan's own bound is what keeps a read inside the bytes
/// the signature covers; off the end the monolithic body reads zero, and so does this.
fn at<let N: u32>(window: [u8; N], i: u32) -> u8 {
    let inside = i < N;
    let v = window[if inside { i } else { 0 }];
    if inside {
        v
    } else {
        0
    }
}

fn back<let N: u32>(window: [u8; N], i: u32) -> u8 {
    let inside = i != 0;
    let v = window[if inside { i - 1 } else { 0 }];
    if inside {
        v
    } else {
        0
    }
}

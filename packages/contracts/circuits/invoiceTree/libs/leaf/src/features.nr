//! The two classifier features whose windows fit inside a leaf: `label` and `emph`.
//!
//! Both read `[o - LABEL_SPAN, o)` and nothing else, which the back halo covers, so a leaf can
//! extract them where the bytes are and carry them up in the candidate record. The other four
//! features — `repeats`, `is_max`, `pair_sum`, `all_sum` — are properties of the whole candidate
//! set and belong to the root.
//!
//! A port of the feature block of `zkEmail/src/classify.nr::features_with`, with one change:
//! `applies` is derived from a rolling pack of the last `LABEL_MAX_LEN` window bytes instead of
//! from the `LABEL_SPAN x LABEL_MAX_LEN x NUM_LABELS` triple loop. The predicate is the same one —
//! label `l` occurs in the window ending no earlier than window index `LABEL_MAX_LEN` — because a
//! label of length `len` ending at window index `e` starts at `e - len >= 0` exactly when
//! `e >= len`, and `len <= LABEL_MAX_LEN <= e` already gives that. So the reference's two guards
//! collapse into one that is decided at compile time, and each window byte is packed once rather
//! than `NUM_LABELS` times.
//!
//! `emphasised_at` is the reference's, byte for byte.
//!
//! # Why this runs per candidate and not as a sweep
//!
//! A sweep would pay the whole cost on every byte of the chunk. Measured, that is the wrong side of
//! the trade: `MAX_CHUNK_CANDIDATES` is 16 and each extraction reads 140 bytes, so per-candidate
//! work is 2,240 byte-positions against a sweep's 4,236. Extraction is bounded by the candidate
//! count, so it belongs there.

use crate::sweep::{is_digit, is_space, lower_byte};
use invoice_claim::candidate::LABEL_BIAS;

/// Longest label the window scan matches, in bytes ("total amount payable").
global LABEL_MAX_LEN: u32 = 20;

/// How far back a label may sit from the figure it labels.
global LABEL_GAP: u32 = 120;

/// How far back a label may be looked for at all.
global LABEL_WINDOW: u32 = 220;

/// How far back emphasis markup counts.
global EMPH_WINDOW: u32 = 120;

/// Bytes behind a figure the label scan actually reads. A label is at most `LABEL_MAX_LEN` long and
/// must end within `LABEL_GAP` of the figure, so no usable match starts further back than the sum
/// and `LABEL_WINDOW` never binds.
pub global LABEL_SPAN: u32 = if LABEL_GAP + LABEL_MAX_LEN < LABEL_WINDOW {
    LABEL_GAP + LABEL_MAX_LEN
} else {
    LABEL_WINDOW
};

/// First window index the emphasis test may match at.
global EMPH_START: u32 = LABEL_SPAN - EMPH_WINDOW;

global NUM_LABELS: u32 = 16;

/// Label lengths, weights and packed bytes, in the reference's order. Order decides ties: the
/// reference keeps the first label of the longest matching length, so "total amount due" (+3) wins
/// over the equally long "total before tax" (-2).
global LABEL_LEN: [u32; NUM_LABELS] = [16, 20, 11, 10, 9, 14, 11, 16, 15, 9, 8, 9, 3, 3, 5, 6];
global LABEL_WEIGHT: [i32; NUM_LABELS] = [3, 3, 3, 3, 3, 3, 3, -2, -2, -3, -2, -2, -3, -3, 2, 1];
global LABEL_PACKED: [Field; NUM_LABELS] = [
    pack_str("total amount due"),
    pack_str("total amount payable"),
    pack_str("balance due"),
    pack_str("amount due"),
    pack_str("total due"),
    pack_str("amount payable"),
    pack_str("grand total"),
    pack_str("total before tax"),
    pack_str("total excluding"),
    pack_str("total tax"),
    pack_str("subtotal"),
    pack_str("sub total"),
    pack_str("vat"),
    pack_str("tax"),
    pack_str("total"),
    pack_str("amount"),
];

/// Whitespace a `font-size:` declaration may carry before its number, and decimals an `em` size may
/// carry. The reference bounds neither; a longer run is not emphasis here.
global EMPH_WS_MAX: u32 = 2;
global EMPH_FRAC_MAX: u32 = 3;

fn pack_str<let N: u32>(s: str<N>) -> Field {
    let b = s.as_bytes();
    let mut p: Field = 0;
    for i in 0..N {
        p = p * 256 + b[i] as Field;
    }
    p
}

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

/// `label` and `emph` for a figure starting at window index `offset`.
///
/// `offset` is at least `HALO_BACK`, which is wider than `LABEL_SPAN`, so the window is inside the
/// leaf's bytes and the subtraction cannot wrap. Off the front of the BODY the back halo is zero,
/// which is what the reference's `back_at` returns there. Generic over the window width so a page
/// leaf's text window reads through the same extraction as a body chunk.
pub fn local<let N: u32>(b: [u8; N], offset: u32) -> (u8, bool) {
    let mut win: [u8; LABEL_SPAN] = [0; LABEL_SPAN];
    for k in 0..LABEL_SPAN {
        win[k] = lower_byte(b[offset - LABEL_SPAN + k]);
    }

    // A label applies when it occurs in the window at all: the reference takes the LAST occurrence
    // and then checks the gap, and the last occurrence is the one with the smallest gap, so an
    // occurrence anywhere in `LABEL_SPAN` is exactly an occurrence that would pass.
    //
    // `suf[l]` is the last `l` window bytes packed big-endian, so a label of length `l` ends here
    // exactly when `suf[l]` is its packed form.
    let mut suf: [Field; LABEL_MAX_LEN + 1] = [0; LABEL_MAX_LEN + 1];
    let mut applies: [bool; NUM_LABELS] = [false; NUM_LABELS];
    for k in 0..LABEL_SPAN {
        let c = win[k] as Field;
        for s in 0..LABEL_MAX_LEN {
            let l = LABEL_MAX_LEN - s;
            suf[l] = suf[l - 1] * 256 + c;
        }
        if k + 1 >= LABEL_MAX_LEN {
            for l in 0..NUM_LABELS {
                applies[l] = applies[l] | (suf[LABEL_LEN[l]] == LABEL_PACKED[l]);
            }
        }
    }

    let mut label: i32 = 0;
    let mut longest: u32 = 0;
    for l in 0..NUM_LABELS {
        if applies[l] & (LABEL_LEN[l] > longest) {
            longest = LABEL_LEN[l];
            label = LABEL_WEIGHT[l];
        }
    }

    let mut emph = false;
    for p in EMPH_START..LABEL_SPAN {
        emph = emph | emphasised_at(win, p);
    }

    ((label + LABEL_BIAS as i32) as u8, emph)
}

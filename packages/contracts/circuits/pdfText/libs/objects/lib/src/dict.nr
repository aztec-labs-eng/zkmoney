//! Read one PDF dictionary and pin what it says about a fixed set of keys.
//!
//! A dictionary is `<< /Key value ... >>`, where a value is a name, a number, a reference `n g R`,
//! a string, or a nested dictionary or array. `tokens::verify` pins the tokens; this walks them.
//!
//! # What comes out, and how it is trusted
//!
//! The facts a caller reads - the kind and value of every key in `KEYS`, the entries of one
//! captured array, the entries of a `/Font` resource map, the entries of a `/Differences` array -
//! are derived once as a hint and then asserted token by token, so the prover never writes them.
//! A value is settled by the token that follows it: `7 0 R` is a reference and `7` before a name
//! is a number, so a value closes when the next key opens or the dictionary does. Every key is
//! counted in a bounded base-256 sum, which is what makes a key stated absent provably absent and a key
//! written twice a dictionary with no proof.
//!
//! # Focus
//!
//! Only a few nestings matter: `/Resources << /Font << ... >> >>`, `/Encoding << /Differences
//! [ ... ] >>`, an XRef stream's `/W`, `/Index` and `/DecodeParms`, and the one array a caller asks
//! for. Every other container is skipped whole, with its depth tracked and nothing recorded. A dictionary read through a reference starts with the
//! focus its key would have given it; an `/Annots` array read through a reference is the array
//! itself, scanned at `F_ANNOTS`.

use crate::bytes::pack;
use crate::tokens::{
    NUM_BAD, T_ACLOSE, T_AOPEN, T_COMMENT, T_DCLOSE, T_DOPEN, T_HEX, T_LIT, T_NAME, T_NUM, T_WORD,
    Tokens, tokenize, verify,
};
use pdf_text::font::{NAME_MAX_LEN, NAME_OVERLONG};

/// Deepest container a scan follows. Beyond it a dictionary has no proof.
global DEPTH_MAX: u32 = 6;

// Keys the scan records. The id is the index into `Dict`'s per-key arrays.
pub global KEY_COUNT: u32 = 31;
pub global K_OTHER: u32 = 0;
pub global K_TYPE: u32 = 1;
pub global K_PAGES: u32 = 2;
pub global K_KIDS: u32 = 3;
pub global K_CONTENTS: u32 = 4;
pub global K_RESOURCES: u32 = 5;
pub global K_FONT: u32 = 6;
pub global K_SUBTYPE: u32 = 7;
pub global K_ENCODING: u32 = 8;
pub global K_BASE_ENCODING: u32 = 9;
pub global K_DIFFERENCES: u32 = 10;
pub global K_TO_UNICODE: u32 = 11;
pub global K_DESCENDANT_FONTS: u32 = 12;
pub global K_LENGTH: u32 = 13;
pub global K_FILTER: u32 = 14;
pub global K_ROOT: u32 = 15;
pub global K_FIRST: u32 = 16;
pub global K_N: u32 = 17;
pub global K_XOBJECT: u32 = 18;
pub global K_PATTERN: u32 = 19;
pub global K_ANNOTS: u32 = 20;
pub global K_AP: u32 = 21;
pub global K_PREV: u32 = 22;
pub global K_ENCRYPT: u32 = 23;
pub global K_DECODE_PARMS: u32 = 24;
pub global K_SIZE: u32 = 25;
pub global K_XREF_STM: u32 = 26;
pub global K_W: u32 = 27;
pub global K_INDEX: u32 = 28;
pub global K_PREDICTOR: u32 = 29;
pub global K_COLUMNS: u32 = 30;

global KEY_PACKED: [Field; KEY_COUNT] = [
    0,
    comptime { pack("Type") },
    comptime { pack("Pages") },
    comptime { pack("Kids") },
    comptime { pack("Contents") },
    comptime { pack("Resources") },
    comptime { pack("Font") },
    comptime { pack("Subtype") },
    comptime { pack("Encoding") },
    comptime { pack("BaseEncoding") },
    comptime { pack("Differences") },
    comptime { pack("ToUnicode") },
    comptime { pack("DescendantFonts") },
    comptime { pack("Length") },
    comptime { pack("Filter") },
    comptime { pack("Root") },
    comptime { pack("First") },
    comptime { pack("N") },
    comptime { pack("XObject") },
    comptime { pack("Pattern") },
    comptime { pack("Annots") },
    comptime { pack("AP") },
    comptime { pack("Prev") },
    comptime { pack("Encrypt") },
    comptime { pack("DecodeParms") },
    comptime { pack("Size") },
    comptime { pack("XRefStm") },
    comptime { pack("W") },
    comptime { pack("Index") },
    comptime { pack("Predictor") },
    comptime { pack("Columns") },
];

// Value kinds.
pub global V_NONE: u8 = 0;
pub global V_NAME: u8 = 1;
pub global V_NUM: u8 = 2;
pub global V_REF: u8 = 3;
pub global V_ARR: u8 = 4;
pub global V_DICT: u8 = 5;
pub global V_STR: u8 = 6;
/// `true`, `false`, `null`, or a number that is not a non-negative integer.
pub global V_OTHER: u8 = 7;

// What a container is being read as.
pub global F_TOP: u8 = 0;
pub global F_RES: u8 = 1;
pub global F_FONTMAP: u8 = 2;
pub global F_ENC: u8 = 3;
pub global F_DIFF: u8 = 4;
pub global F_ARR: u8 = 5;
pub global F_SKIP: u8 = 6;
pub global F_XOBJMAP: u8 = 7;
pub global F_ANNOTS: u8 = 8;
/// An XRef stream's `/W` and `/Index` number arrays, and its `/DecodeParms`.
pub global F_XW: u8 = 9;
pub global F_XINDEX: u8 = 10;
pub global F_PARMS: u8 = 11;

/// Which keys are recorded at which focus, so `/Type` inside an inline `/Encoding` is not the
/// object's own `/Type` written twice.
fn records(focus: u8, kid: u32) -> bool {
    if focus == F_TOP {
        (kid != K_OTHER) & (kid != K_PREDICTOR) & (kid != K_COLUMNS)
    } else if focus == F_RES {
        (kid == K_FONT) | (kid == K_XOBJECT) | (kid == K_PATTERN)
    } else if focus == F_ENC {
        (kid == K_BASE_ENCODING) | (kid == K_DIFFERENCES)
    } else if focus == F_PARMS {
        (kid == K_PREDICTOR) | (kid == K_COLUMNS)
    } else {
        false
    }
}

// What a dictionary level expects next.
global E_KEY: u8 = 0;
global E_VALUE: u8 = 1;
/// A number has been read; a second number and `R` would make it a reference.
global E_VALUE_NUM: u8 = 2;

/// Entries one captured array may hold.
pub global ARR_MAX: u32 = 4;
/// Fonts one `/Font` resource map may name; each is merged into the walk's `fold::FONTS_MAX` list.
pub global FONTMAP_MAX: u32 = 16;
/// `/XObject` entries and annotations one node may carry. Each is one read in a `draws` step.
pub global XOBJMAP_MAX: u32 = 8;
pub global ANNOTS_MAX: u32 = 8;
pub global DIFF_MAX: u32 = 8;
/// `/W` field widths, and `/Index` numbers: `xref::SUBSECTIONS` pairs.
pub global XW_MAX: u32 = 3;
pub global XINDEX_MAX: u32 = 8;

/// Everything a scan pins.
pub struct Dict {
    pub kind: [u8; KEY_COUNT],
    /// A number's value, or a reference's object number.
    pub num: [u32; KEY_COUNT],
    /// A name value, packed big-endian.
    pub name: [Field; KEY_COUNT],
    /// Elements of the array under `arr_key`: `V_REF` with the object number, or `V_NAME` with the
    /// packed name. Anything else in that array has no proof.
    pub arr_kind: [u8; ARR_MAX],
    pub arr_val: [Field; ARR_MAX],
    pub arr_len: u32,
    /// `/Font` resource map entries: name packed as `pdf_text::font` packs it, and the object each
    /// refers to.
    pub font_name: [Field; FONTMAP_MAX],
    pub font_obj: [u32; FONTMAP_MAX],
    pub font_count: u32,
    /// `/XObject` entries and `/Annots` elements, as the objects each names. What they draw is
    /// read by a `draws` step, not here.
    pub xobj_obj: [u32; XOBJMAP_MAX],
    pub xobj_count: u32,
    pub annot_obj: [u32; ANNOTS_MAX],
    pub annot_count: u32,
    /// `/Differences` entries: the code each name lands on, the name packed, its byte length.
    pub diff_code: [u32; DIFF_MAX],
    pub diff_name: [Field; DIFF_MAX],
    pub diff_len: [u32; DIFF_MAX],
    pub diff_count: u32,
    /// An XRef stream's `/W` widths and `/Index` numbers, in order.
    pub xw: [u32; XW_MAX],
    pub xw_len: u32,
    pub xindex: [u32; XINDEX_MAX],
    pub xindex_len: u32,
}

pub fn empty() -> Dict {
    Dict {
        kind: [V_NONE; KEY_COUNT],
        num: [0; KEY_COUNT],
        name: [0; KEY_COUNT],
        arr_kind: [V_NONE; ARR_MAX],
        arr_val: [0; ARR_MAX],
        arr_len: 0,
        font_name: [0; FONTMAP_MAX],
        font_obj: [0; FONTMAP_MAX],
        font_count: 0,
        xobj_obj: [0; XOBJMAP_MAX],
        xobj_count: 0,
        annot_obj: [0; ANNOTS_MAX],
        annot_count: 0,
        diff_code: [0; DIFF_MAX],
        diff_name: [0; DIFF_MAX],
        diff_len: [0; DIFF_MAX],
        diff_count: 0,
        xw: [0; XW_MAX],
        xw_len: 0,
        xindex: [0; XINDEX_MAX],
        xindex_len: 0,
    }
}

/// State of the innermost container.
struct Level {
    focus: u8,
    is_array: bool,
    expect: u8,
    kid: u32,
    key: Field,
    key_len: u32,
    v_kind: u8,
    v_n1: u32,
    v_n2: u32,
    v_nums: u32,
    v_name: Field,
    /// `/Differences` cursor.
    code: u32,
}

/// What an enclosing level needs back when a container inside it closes.
struct Saved {
    focus: u8,
    is_array: bool,
    kid: u32,
    v_kind: u8,
}

struct Walk {
    depth: u32,
    lvl: Level,
    saved: [Saved; DEPTH_MAX],
    done: bool,
    seen: Field,
    arr_i: u32,
    font_i: u32,
    xobj_i: u32,
    annot_i: u32,
    diff_i: u32,
    xw_i: u32,
    xindex_i: u32,
    ok: bool,
}

fn blank(focus: u8, is_array: bool) -> Level {
    Level {
        focus,
        is_array,
        expect: E_KEY,
        kid: K_OTHER,
        key: 0,
        key_len: 0,
        v_kind: V_NONE,
        v_n1: 0,
        v_n2: 0,
        v_nums: 0,
        v_name: 0,
        code: 0,
    }
}

/// Read the dictionary at the start of `win`: tokens pinned against the bytes, facts derived as a
/// hint and pinned against the tokens. Returns the facts and the offset past the closing `>>`.
///
/// `T` bounds the tokens; a dictionary with more has no proof at this bound. `live` false runs
/// everything and asserts nothing, for a slot the witness does not use.
pub fn scan<let W: u32, let T: u32>(win: [u8; W], focus0: u8, arr_key: u32, live: bool) -> (Dict, u32) {
    // Safety: both hints are checked, by `verify` against the bytes and by `walk` against the tokens.
    let toks: Tokens<T> = unsafe { tokenize(win, W, true) };
    let end = verify(win, toks, live);
    let mut d = unsafe { read(toks, focus0, arr_key) };
    walk::<T, 0>(toks, focus0, arr_key, &mut d, live);
    (d, end)
}

unconstrained fn read<let T: u32>(toks: Tokens<T>, focus0: u8, arr_key: u32) -> Dict {
    let mut d = empty();
    walk::<T, 1>(toks, focus0, arr_key, &mut d, false);
    d
}

// Keep the hint's dispatch helpers as calls. Flattening their nested branches into its token
// loop creates a pathological LICM graph in Noir beta.25. The constrained FILL=0 walk below
// still inlines and checks exactly the same grammar and every value produced by these helpers.
#[inline_never]
unconstrained fn read_scalar(s: Walk, kind: u8, is_r: bool, val: Field, len: u32, mut d: Dict) -> (Walk, Dict) {
    let next = apply_scalar::<1>(s, kind, is_r, val, len, &mut d);
    (next, d)
}

#[inline_never]
unconstrained fn read_finish_key(s: Walk, l: Level, mut d: Dict) -> (Walk, Dict) {
    let next = finish_key::<1>(s, l, &mut d);
    (next, d)
}

#[inline_never]
unconstrained fn read_open_container(s: Walk, focus0: u8, arr_key: u32, is_array: bool) -> Walk {
    open_container(s, focus0, arr_key, is_array)
}

#[inline_never]
unconstrained fn read_close_container(s: Walk, is_array: bool) -> Walk {
    close_container(s, is_array)
}

/// The facts and end of the dictionary at the start of `win`, unchecked. For planning.
pub unconstrained fn read_at<let W: u32, let T: u32>(win: [u8; W], focus0: u8, arr_key: u32) -> (Dict, u32) {
    let toks: Tokens<T> = tokenize(win, W, true);
    let d = read(toks, focus0, arr_key);
    let last = if toks.count > 0 { toks.count - 1 } else { 0 };
    (d, toks.at[last] + toks.len[last])
}

/// The grammar, over tokens. With `FILL` set it writes the facts into `d`; otherwise it asserts
/// `d` at every point a fact is settled. A reference rather than a value, so the facts are not
/// carried through every token's branches.
fn walk<let T: u32, let FILL: u32>(toks: Tokens<T>, focus0: u8, arr_key: u32, d: &mut Dict, live: bool) {
    // These generic/global constants are checked during compilation, even for idle scans.
    // They are part of the no-carry/no-wrap proof for the key occurrence commitment.
    assert(T < 256, "dictionary token bound must remain below the key radix");
    assert(KEY_COUNT <= 31, "dictionary key sum exceeds the scalar field capacity");
    let idle = Saved { focus: F_SKIP, is_array: false, kid: K_OTHER, v_kind: V_NONE };
    let mut s = Walk {
        depth: 0,
        lvl: blank(F_SKIP, false),
        saved: [idle; DEPTH_MAX],
        done: false,
        seen: 0,
        arr_i: 0,
        font_i: 0,
        xobj_i: 0,
        annot_i: 0,
        diff_i: 0,
        xw_i: 0,
        xindex_i: 0,
        ok: true,
    };

    for k in 0..T {
        let on = (k < toks.count) & !s.done;
        let kind = if on { toks.kind[k] } else { T_COMMENT };
        let val = toks.val[k];
        let len = toks.len[k];
        let before = s.lvl;
        let dict_level = is_dict_level(before.focus);

        let is_name = kind == T_NAME;
        let is_num = kind == T_NUM;
        let is_r = (kind == T_WORD) & (val == 82) & (len == 1);
        let is_word = (kind == T_WORD) & !is_r;
        let is_str = (kind == T_LIT) | (kind == T_HEX);
        let opens = (kind == T_DOPEN) | (kind == T_AOPEN);
        let closes = (kind == T_DCLOSE) | (kind == T_ACLOSE);
        let is_array = (kind == T_AOPEN) | (kind == T_ACLOSE);
        let scalar = is_name | is_num | is_r | is_word | is_str;

        let opens_key = is_name & dict_level & (before.expect != E_VALUE);
        if scalar {
            s = if FILL == 1 {
                // Safety: these hints are checked by the unchanged FILL=0 branch in scan.
                let (next, facts) = unsafe { read_scalar(s, kind, is_r, val, len, *d) };
                *d = facts;
                next
            } else {
                apply_scalar::<FILL>(s, kind, is_r, val, len, d)
            };
        }
        let closes_level = closes & dict_level & (s.depth > 0);
        s.ok = s.ok & !(opens_key & closes_level);
        let fin = if opens_key { before } else { s.lvl };
        if opens_key | closes_level {
            s = if FILL == 1 {
                // Safety: scan checks every hinted dictionary fact in its FILL=0 walk.
                let (next, facts) = unsafe { read_finish_key(s, fin, *d) };
                *d = facts;
                next
            } else {
                finish_key::<FILL>(s, fin, d)
            };
        }
        if opens {
            s = if FILL == 1 {
                // Safety: the constrained walk checks the container grammar independently.
                unsafe { read_open_container(s, focus0, arr_key, is_array) }
            } else {
                open_container(s, focus0, arr_key, is_array)
            };
        } else if closes {
            s = if FILL == 1 {
                // Safety: the constrained walk checks the container grammar independently.
                unsafe { read_close_container(s, is_array) }
            } else {
                close_container(s, is_array)
            };
        }
        // A token outside any container is not a dictionary.
        s.ok = s.ok & (!on | opens | (s.depth > 0) | s.done);
        // Every token is spent inside the dictionary: the last one closes it.
        s.ok = s.ok & (!on | !s.done | (k + 1 == toks.count));
    }
    s.ok = s.ok & s.done;

    if FILL == 1 {
        (*d).arr_len = s.arr_i;
        (*d).font_count = s.font_i;
        (*d).xobj_count = s.xobj_i;
        (*d).annot_count = s.annot_i;
        (*d).diff_count = s.diff_i;
        (*d).xw_len = s.xw_i;
        (*d).xindex_len = s.xindex_i;
    } else {
        s.ok = s.ok & (s.seen == expected_seen(*d));
        s.ok = s.ok & (s.arr_i == (*d).arr_len);
        s.ok = s.ok & (s.font_i == (*d).font_count);
        s.ok = s.ok & (s.xobj_i == (*d).xobj_count);
        s.ok = s.ok & (s.annot_i == (*d).annot_count);
        s.ok = s.ok & (s.diff_i == (*d).diff_count);
        s.ok = s.ok & (s.xw_i == (*d).xw_len);
        s.ok = s.ok & (s.xindex_i == (*d).xindex_len);
        assert(!live | s.ok, "dictionary is not what was stated");
    }
}

/// The base-256 key sum a dictionary with exactly the stated keys produces.
fn expected_seen(d: Dict) -> Field {
    let mut acc: Field = 0;
    let mut place: Field = 1;
    for k in 0..KEY_COUNT {
        if (k != K_OTHER) & (d.kind[k] != V_NONE) {
            acc += place;
        }
        place *= 256;
    }
    acc
}

// A token settles at most one recorded key, and walk statically bounds T below 256.
// No radix digit can therefore carry into another key. At most 31 base-256 digits
// use 248 bits, strictly below the BN254 scalar field modulus; field wrap is impossible.
global KEY_PLACES: [Field; KEY_COUNT] = comptime {
    let mut out = [0; KEY_COUNT];
    let mut place: Field = 1;
    for k in 0..KEY_COUNT {
        out[k] = place;
        place *= 256;
    }
    out
};

fn key_id(packed: Field) -> u32 {
    let mut id = K_OTHER;
    for k in 1..KEY_COUNT {
        if packed == KEY_PACKED[k] {
            id = k;
        }
    }
    id
}

/// A resource name as `pdf_text::font` packs it. `len` counts the name's bytes after the slash.
fn font_name(packed: Field, len: u32) -> Field {
    if len <= NAME_MAX_LEN {
        packed
    } else {
        NAME_OVERLONG + len as Field
    }
}

fn is_dict_level(f: u8) -> bool {
    (f == F_TOP) | (f == F_RES) | (f == F_FONTMAP) | (f == F_ENC) | (f == F_XOBJMAP) | (f == F_PARMS)
}

/// Settle a level's open value. `l` is the level as it stood when the value ended: before a new
/// key opened, or as the dictionary closed.
fn finish_key<let FILL: u32>(mut s: Walk, l: Level, d: &mut Dict) -> Walk {
    let open = (l.expect == E_VALUE_NUM) | ((l.expect == E_KEY) & (l.v_kind != V_NONE));
    s.ok = s.ok & (l.expect != E_VALUE);
    s.ok = s.ok & (!open | (l.v_kind != V_NUM) | (l.v_nums == 1));
    let kind = if (l.v_kind == V_NUM) & (l.v_n1 == 0xffffffff) { V_OTHER } else { l.v_kind };
    let fontmap = open & (l.focus == F_FONTMAP);
    let recorded = open & records(l.focus, l.kid);

    s.ok = s.ok & (!fontmap | ((kind == V_REF) & (s.font_i < FONTMAP_MAX)));
    let fi = if s.font_i < FONTMAP_MAX { s.font_i } else { 0 };
    let want_name = font_name(l.key, l.key_len);
    if FILL == 1 {
        if fontmap {
            (*d).font_name[fi] = want_name;
            (*d).font_obj[fi] = l.v_n2;
        }
    } else {
        s.ok = s.ok & (!fontmap | (((*d).font_name[fi] == want_name) & ((*d).font_obj[fi] == l.v_n2)));
    }
    s.font_i += fontmap as u32;

    let xobj = open & (l.focus == F_XOBJMAP);
    s.ok = s.ok & (!xobj | ((kind == V_REF) & (s.xobj_i < XOBJMAP_MAX)));
    let xi = if s.xobj_i < XOBJMAP_MAX { s.xobj_i } else { 0 };
    if FILL == 1 {
        if xobj {
            (*d).xobj_obj[xi] = l.v_n2;
        }
    } else {
        s.ok = s.ok & (!xobj | ((*d).xobj_obj[xi] == l.v_n2));
    }
    s.xobj_i += xobj as u32;

    let k = l.kid;
    let value = if kind == V_REF {
        l.v_n2
    } else if kind == V_NUM {
        l.v_n1
    } else {
        0
    };
    let name = if kind == V_NAME { l.v_name } else { 0 };
    if FILL == 1 {
        if recorded {
            (*d).kind[k] = kind;
            (*d).num[k] = value;
            (*d).name[k] = name;
        }
    } else {
        s.ok = s.ok & (!recorded | (((*d).kind[k] == kind) & ((*d).num[k] == value) & ((*d).name[k] == name)));
    }
    s.seen += if recorded { KEY_PLACES[k] } else { 0 };
    s
}

/// One scalar token, at whatever level is open.
fn apply_scalar<let FILL: u32>(mut s: Walk, kind: u8, is_r: bool, val: Field, len: u32, d: &mut Dict) -> Walk {
    let f = s.lvl.focus;
    let dict_level = is_dict_level(f);
    let expect = s.lvl.expect;
    let is_name = kind == T_NAME;
    let is_num = kind == T_NUM;
    let n = if val == NUM_BAD { 0xffffffff } else { val as u32 };
    let name_len = len - 1;

    if dict_level {
        if is_name {
            if expect == E_VALUE {
                s.lvl.v_kind = V_NAME;
                s.lvl.v_name = val;
                s.lvl.expect = E_KEY;
            } else {
                // A key. The value before it was settled by the caller.
                s.lvl.kid = key_id(val);
                s.lvl.key = val;
                s.lvl.key_len = name_len;
                s.lvl.expect = E_VALUE;
                s.lvl.v_kind = V_NONE;
                s.lvl.v_nums = 0;
            }
        } else if is_num {
            s.ok = s.ok & (expect != E_KEY);
            s.lvl.v_nums += 1;
            s.ok = s.ok & (s.lvl.v_nums <= 2);
            if expect == E_VALUE {
                s.lvl.v_kind = V_NUM;
                s.lvl.v_n1 = n;
                s.lvl.v_n2 = 0;
                s.lvl.expect = E_VALUE_NUM;
            } else {
                s.lvl.v_n2 = s.lvl.v_n1;
                s.lvl.v_n1 = n;
            }
        } else if is_r {
            s.ok = s.ok & (expect == E_VALUE_NUM) & (s.lvl.v_nums == 2) & (s.lvl.v_n1 == 0);
            s.lvl.v_kind = V_REF;
            s.lvl.expect = E_KEY;
        } else {
            s.ok = s.ok & (expect == E_VALUE);
            s.lvl.v_kind = if kind == T_WORD { V_OTHER } else { V_STR };
            s.lvl.expect = E_KEY;
        }
    } else if f == F_ARR {
        let element = is_r | is_name;
        s.ok = s.ok & (!is_r | ((s.lvl.v_nums == 2) & (s.lvl.v_n1 == 0)));
        s.ok = s.ok & (!is_name | (s.lvl.v_nums == 0));
        s.ok = s.ok & (element | is_num);
        s.ok = s.ok & (!element | (s.arr_i < ARR_MAX));
        let ai = if s.arr_i < ARR_MAX { s.arr_i } else { 0 };
        let e_kind = if is_r { V_REF } else { V_NAME };
        let e_val = if is_r { s.lvl.v_n2 as Field } else { val };
        if FILL == 1 {
            if element {
                (*d).arr_kind[ai] = e_kind;
                (*d).arr_val[ai] = e_val;
            }
        } else {
            s.ok = s.ok & (!element | (((*d).arr_kind[ai] == e_kind) & ((*d).arr_val[ai] == e_val)));
        }
        s.arr_i += element as u32;
        if is_num {
            s.lvl.v_n2 = s.lvl.v_n1;
            s.lvl.v_n1 = n;
            s.lvl.v_nums += 1;
            s.ok = s.ok & (s.lvl.v_nums <= 2);
        } else {
            s.lvl.v_nums = 0;
        }
    } else if f == F_ANNOTS {
        s.ok = s.ok & (is_r | is_num);
        s.ok = s.ok & (!is_r | ((s.lvl.v_nums == 2) & (s.lvl.v_n1 == 0)));
        s.ok = s.ok & (!is_r | (s.annot_i < ANNOTS_MAX));
        let ai = if s.annot_i < ANNOTS_MAX { s.annot_i } else { 0 };
        if FILL == 1 {
            if is_r {
                (*d).annot_obj[ai] = s.lvl.v_n2;
            }
        } else {
            s.ok = s.ok & (!is_r | ((*d).annot_obj[ai] == s.lvl.v_n2));
        }
        s.annot_i += is_r as u32;
        if is_num {
            s.lvl.v_n2 = s.lvl.v_n1;
            s.lvl.v_n1 = n;
            s.lvl.v_nums += 1;
            s.ok = s.ok & (s.lvl.v_nums <= 2);
        } else {
            s.lvl.v_nums = 0;
        }
    } else if (f == F_XW) | (f == F_XINDEX) {
        // Number lists: every element is a non-negative integer, in order.
        let xw = f == F_XW;
        s.ok = s.ok & is_num & (val != NUM_BAD);
        s.ok = s.ok & (!xw | (s.xw_i < XW_MAX)) & (xw | (s.xindex_i < XINDEX_MAX));
        let wi = if s.xw_i < XW_MAX { s.xw_i } else { 0 };
        let ii = if s.xindex_i < XINDEX_MAX { s.xindex_i } else { 0 };
        if FILL == 1 {
            if xw {
                (*d).xw[wi] = n;
            } else {
                (*d).xindex[ii] = n;
            }
        } else {
            s.ok = s.ok & (if xw { (*d).xw[wi] == n } else { (*d).xindex[ii] == n });
        }
        s.xw_i += xw as u32;
        s.xindex_i += (!xw) as u32;
    } else if f == F_DIFF {
        s.ok = s.ok & (is_num | is_name);
        s.ok = s.ok & (!is_name | (s.diff_i < DIFF_MAX));
        s.ok = s.ok & (is_name | (val != NUM_BAD));
        let di = if s.diff_i < DIFF_MAX { s.diff_i } else { 0 };
        if FILL == 1 {
            if is_name {
                (*d).diff_code[di] = s.lvl.code;
                (*d).diff_name[di] = val;
                (*d).diff_len[di] = name_len;
            }
        } else {
            s.ok = s.ok
                & (!is_name
                    | (((*d).diff_code[di] == s.lvl.code)
                        & ((*d).diff_name[di] == val)
                        & ((*d).diff_len[di] == name_len)));
        }
        s.diff_i += is_name as u32;
        s.lvl.code = if is_name { if s.lvl.code < 0xffffffff { s.lvl.code + 1 } else { s.lvl.code } } else { n };
    }
    s
}

fn child_focus(parent: u8, kid: u32, is_array: bool) -> u8 {
    if parent == F_TOP {
        if (kid == K_RESOURCES) & !is_array {
            F_RES
        } else if (kid == K_FONT) & !is_array {
            F_FONTMAP
        } else if (kid == K_ENCODING) & !is_array {
            F_ENC
        } else if (kid == K_DIFFERENCES) & is_array {
            F_DIFF
        } else if (kid == K_ANNOTS) & is_array {
            F_ANNOTS
        } else if (kid == K_W) & is_array {
            F_XW
        } else if (kid == K_INDEX) & is_array {
            F_XINDEX
        } else if (kid == K_DECODE_PARMS) & !is_array {
            F_PARMS
        } else {
            F_SKIP
        }
    } else if parent == F_RES {
        if (kid == K_FONT) & !is_array {
            F_FONTMAP
        } else if (kid == K_XOBJECT) & !is_array {
            F_XOBJMAP
        } else {
            F_SKIP
        }
    } else if parent == F_ENC {
        if (kid == K_DIFFERENCES) & is_array { F_DIFF } else { F_SKIP }
    } else {
        F_SKIP
    }
}

fn open_container(mut s: Walk, focus0: u8, arr_key: u32, is_array: bool) -> Walk {
    s.ok = s.ok & (s.depth < DEPTH_MAX);
    let f = s.lvl.focus;
    let dict_level = is_dict_level(f);
    let top = s.depth == 0;
    // An object read as `/Annots` is the array itself; every other object read is a dictionary.
    s.ok = s.ok & (!top | (is_array == (focus0 == F_ANNOTS)));
    s.ok = s.ok & (!dict_level | (s.lvl.expect == E_VALUE));
    // The lists this reader captures hold scalars only.
    s.ok = s.ok & (top | dict_level | (f == F_SKIP));
    let mut child = child_focus(f, s.lvl.kid, is_array);
    if (f == F_TOP) & (s.lvl.kid == arr_key) & is_array & (arr_key != K_OTHER) {
        child = F_ARR;
    }
    if top {
        child = focus0;
    }
    s.lvl.v_kind = if is_array { V_ARR } else { V_DICT };
    s.lvl.expect = E_KEY;
    let depth = if s.depth < DEPTH_MAX { s.depth } else { 0 };
    s.saved[depth] = Saved { focus: f, is_array: s.lvl.is_array, kid: s.lvl.kid, v_kind: s.lvl.v_kind };
    s.depth += 1;
    s.lvl = blank(child, is_array);
    s
}

fn close_container(mut s: Walk, is_array: bool) -> Walk {
    s.ok = s.ok & (s.depth > 0);
    s.ok = s.ok & (s.lvl.is_array == is_array);
    let refs = (s.lvl.focus == F_ARR) | (s.lvl.focus == F_ANNOTS);
    s.ok = s.ok & (!refs | (s.lvl.v_nums == 0));
    s.depth = if s.depth > 0 { s.depth - 1 } else { 0 };
    let depth = if s.depth < DEPTH_MAX { s.depth } else { 0 };
    let r = s.saved[depth];
    s.lvl = Level {
        focus: r.focus,
        is_array: r.is_array,
        expect: E_KEY,
        kid: r.kid,
        key: 0,
        key_len: 0,
        v_kind: r.v_kind,
        v_n1: 0,
        v_n2: 0,
        v_nums: 0,
        v_name: 0,
        code: 0,
    };
    s.done = s.depth == 0;
    s
}

/// The old radix-eight sum admitted nine copies of key k plus an invented adjacent key:
/// 9 * 8^k == 8^k + 8^(k+1). Exercise the constrained verifier with an explicitly forged
/// hint, because honest hint generation would never invent the absent Pages field.
#[test(should_fail_with = "dictionary is not what was stated")]
fn duplicate_key_carry_cannot_invent_pages() {
    let win = "<< /Type /Catalog /Type /Catalog /Type /Catalog /Type /Catalog /Type /Catalog /Type /Catalog /Type /Catalog /Type /Catalog /Type /Catalog >>".as_bytes();
    // Safety: the tokens are verified against every source byte below.
    let toks: Tokens<32> = unsafe { tokenize(win, win.len(), true) };
    let _ = verify(win, toks, true);
    // Safety: the deliberately corrupted hint is passed to the constrained walk below.
    let mut d = unsafe { read(toks, F_TOP, K_OTHER) };
    d.kind[K_PAGES] = V_REF;
    d.num[K_PAGES] = 2;
    walk::<32, 0>(toks, F_TOP, K_OTHER, &mut d, true);
}

#[test]
fn adjacent_keys_are_independently_present() {
    let win = "<< /Type /Catalog /Pages 2 0 R >>".as_bytes();
    let (d, _) = scan::<33, 16>(win, F_TOP, K_OTHER, true);
    assert_eq(d.kind[K_TYPE], V_NAME);
    assert_eq(d.kind[K_PAGES], V_REF);
    assert_eq(d.num[K_PAGES], 2);
}

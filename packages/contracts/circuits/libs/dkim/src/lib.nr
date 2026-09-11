//! Signature, domain binding and freshness.
//!
//! The vendored zkemail.nr ignores `d=`, `l=` and `x=` outright (see the note at the top of
//! `lib/zkemail/src/headers/body_hash.nr`). Domain binding is the whole point of an invoice proof,
//! so this module owns the tags the library drops, and its verdicts must agree with
//! `packages/backend/invoice-scanner/src/mailcore/dkim.ts` on every test vector.
//!
//! `header` is fixed by the signature: changing a byte of it is a SHA-256 preimage break. Every
//! other field of the witness is a pointer into it, so the work here is proving each pointer lands
//! where it claims — and rejecting when it cannot be proven.
//!
//! Relaxed header canonicalisation only. The library matches field names against lowercase bytes,
//! which is what relaxed produces; `simple` preserves the sender's casing and fails.
//!
//! A lib crate because two binaries need it: `zkEmail`, which proves a whole invoice in one
//! circuit, and `invoiceTree/root`, which proves the same claim over a recursion tree. Nargo does
//! not let one binary depend on another, and a second copy of a signature verifier is a divergence
//! nothing would catch.

mod tests;
mod vectors;
pub mod key;

use key::SignerKey;
use poseidon::poseidon2::Poseidon2;
use sha256::sha256_var;
use zkemail::{
    dkim::RSAPubkey,
    headers::{body_hash::get_body_hash, constrain_header_field},
    KEY_LIMBS_2048,
    Sequence,
};

/// Largest canonicalised signed header block. Every consumer sizes its witness against this one,
/// so the two circuits verify the same signature rather than two shapes that happen to agree.
pub global HEADER_MAX_LEN: u32 = 1024;

/// Longest domain the circuit will bind, in bytes.
pub global DOMAIN_MAX_LEN: u32 = 64;

/// Longest DKIM-Signature field the tag scan covers. The library's own uninterrupted-field check
/// stops here too, so a longer field would carry bytes neither pass has looked at.
global DKIM_FIELD_MAX_LEN: u32 = 300;

/// Longest From field the '@' count covers.
global FROM_FIELD_MAX_LEN: u32 = 320;

global DKIM_NAME_LEN: u32 = 14;
global FROM_NAME_LEN: u32 = 4;

/// "\r\nfrom:" — the bytes a From field starts with, and its width.
global FROM_WINDOW: u32 = 7;
global CRLF_FROM_COLON: Field = 0x0d0a66726f6d3a;
global FROM_COLON: Field = 0x66726f6d3a;

/// u64 holds 19 decimal digits; 18 leaves the accumulator no way to wrap.
global EXPIRY_MAX_DIGITS: u32 = 18;

/// "dkim/key" packed little-endian into one field: the first Poseidon2 input of `dkim_key_hash`.
global DKIM_KEY_SEPARATOR: Field = 0x79656b2f6d696b64;
/// "eip/payee" packed little-endian into one field: the first Poseidon2 input of `payee_field`.
global PAYEE_SEPARATOR: Field = 0x65657961702f706965;
global PACK_BYTES: u32 = 31;
global PAYEE_PACKED_FIELDS: u32 = (DOMAIN_MAX_LEN + PACK_BYTES - 1) / PACK_BYTES;

global SEMICOLON: u8 = 0x3b;
global EQUALS: u8 = 0x3d;
global AT: u8 = 0x40;
global CLOSE_ANGLE: u8 = 0x3e;
global DOT: u8 = 0x2e;
global DIGIT_ZERO: u8 = 0x30;
global DIGIT_NINE: u8 = 0x39;

/// Everything the prover supplies about the signature.
///
/// `header` is the exact byte string the signer ran RSA over: the fields named in `h=`, in `h=`
/// order and consumed bottom-up, plus the DKIM-Signature field itself with its `b=` value emptied.
/// Building that string is the caller's job; the circuit re-hashes what it is given, so every
/// other field here indexes into it.
pub struct DkimWitnessOf<Key, let KEY_LIMBS: u32> {
    pub header: BoundedVec<u8, HEADER_MAX_LEN>,
    pub signature: [Field; KEY_LIMBS],
    pub pubkey: Key,
    /// The DKIM-Signature field inside `header`.
    pub dkim_field: Sequence,
    /// The From field inside `header`.
    pub from_field: Sequence,
    /// Offset of the base64 `bh=` value inside `header`.
    pub body_hash_index: u32,
    /// The `d=` value inside the DKIM-Signature field.
    pub sdid: Sequence,
    /// The domain part of the From address, after the '@', inside the From field.
    pub from_domain: Sequence,
    /// The `x=` expiry as seconds, or zero when the signature carries no `x=` tag.
    pub expiry: u64,
}

pub type DkimWitness = DkimWitnessOf<RSAPubkey<KEY_LIMBS_2048>, KEY_LIMBS_2048>;

pub struct VerifiedDkim {
    /// The `bh=` value, decoded. What `body` must reproduce.
    pub body_hash: [u8; 32],
    /// `payee_field` over the From domain.
    pub payee_domain_hash: Field,
    /// `dkim_key_hash`: the key, bound to the `d=` it signed under.
    pub signer_key_hash: Field,
    /// Poseidon2 over the signature limbs.
    pub nullifier: Field,
}

/// Verify the signature and bind the signing domain to the sender.
///
/// Step 5 is the one the library does not give you. Without it an aligned-looking pass is the
/// signing platform's word, not the payee's: an ESP that signs for one customer would verify for
/// another.
pub fn verify_dkim<Key, let KEY_LIMBS: u32>(
    witness: DkimWitnessOf<Key, KEY_LIMBS>,
    now: u64,
) -> VerifiedDkim
where
    Key: SignerKey<KEY_LIMBS>,
{
    let header = witness.header;
    let dkim_field = witness.dkim_field;

    // 1. RSA over the preimage, which pins every byte the rest of this function reads.
    let header_hash = sha256_var(header.storage(), header.len() as u64);
    let signer = witness.pubkey.verify_signer(header_hash, witness.signature);

    // 2. The `bh=` value. RFC 6376 appends the signature's own field after every other, so pinning
    // the field to the end of the preimage rules out a second DKIM-Signature that `h=` names.
    assert(dkim_field.end_index() == header.len(), "DKIM-Signature must be the last signed field");
    assert(dkim_field.length <= DKIM_FIELD_MAX_LEN, "DKIM-Signature field is too long");
    let body_hash = get_body_hash(header, dkim_field, witness.body_hash_index);

    let tags = scan_tags(header, dkim_field);

    // 3. A body-length limit lets content be appended after signing.
    assert(tags.l_count == 0, "l= tag rejected");

    // 4. Freshness, over the `x=` actually present rather than one the prover names.
    // Zero at a count of 0 or 1 and nowhere else the scan can reach, so this is `<= 1` without
    // the decomposition a Field comparison would carry.
    assert(tags.x_count * (tags.x_count - 1) == 0, "x= tag repeats");
    let expiry = parse_expiry(
        header,
        tags.x_value,
        dkim_field.end_index(),
        tags.x_count == 1,
    );
    assert(witness.expiry == expiry, "expiry does not match the x= tag");
    assert(!((witness.expiry != 0) & (witness.expiry < now)), "signature expired");

    // 5. Domain binding.
    let signing = signing_domain(header, dkim_field, tags, witness.sdid);
    let payee = payee_domain(header, witness.from_field, witness.from_domain);
    assert(domains_aligned(signing, payee), "signing domain is not aligned with From");

    // 6. Public identity of the payee, the key and the message.
    VerifiedDkim {
        body_hash,
        payee_domain_hash: payee_field(payee),
        signer_key_hash: witness.pubkey.key_hash(signing),
        nullifier: signer.nullifier,
    }
}

/// `H("eip/payee", len, domain)`: the payee field a payment commitment carries, and the lock an
/// invoice escrow's note holds. The escrow compares this against the note, and a leaf that finds
/// the domain printed in the document publishes the same value, so one function decides all three.
///
/// The domain is packed little-endian, 31 bytes to a field and length-prefixed, which is how
/// `packStringBound` packs it on the TypeScript side.
pub fn payee_field(domain: BoundedVec<u8, DOMAIN_MAX_LEN>) -> Field {
    std::static_assert(PAYEE_PACKED_FIELDS == 3, "payee_field hashes three packed fields");
    let bytes = domain.storage();
    let mut packed: [Field; PAYEE_PACKED_FIELDS] = [0; PAYEE_PACKED_FIELDS];
    for f in 0..PAYEE_PACKED_FIELDS {
        let mut weight: Field = 1;
        for k in 0..PACK_BYTES {
            let at = f * PACK_BYTES + k;
            if at < DOMAIN_MAX_LEN {
                packed[f] += bytes[at] as Field * weight;
            }
            weight *= 256;
        }
    }
    Poseidon2::hash(
        [PAYEE_SEPARATOR, domain.len() as Field, packed[0], packed[1], packed[2]],
        2 + PAYEE_PACKED_FIELDS,
    )
}

/// Organizational alignment on the registrable suffix, erring toward NOT aligned.
///
/// Mirrors `aligned()` in the oracle: equal domains, or one ends with "." + the other. An empty
/// domain aligns with nothing.
pub fn domains_aligned(
    signing_domain: BoundedVec<u8, DOMAIN_MAX_LEN>,
    from_domain: BoundedVec<u8, DOMAIN_MAX_LEN>,
) -> bool {
    let populated = (signing_domain.len() != 0) & (from_domain.len() != 0);
    let same = domains_equal(signing_domain, from_domain);
    let sub =
        is_dot_suffix(signing_domain, from_domain) | is_dot_suffix(from_domain, signing_domain);
    populated & (same | sub)
}

fn domains_equal(a: BoundedVec<u8, DOMAIN_MAX_LEN>, b: BoundedVec<u8, DOMAIN_MAX_LEN>) -> bool {
    let mut equal = a.len() == b.len();
    for i in 0..DOMAIN_MAX_LEN {
        if i < a.len() {
            equal = equal & (a.get_unchecked(i) == b.get_unchecked(i));
        }
    }
    equal
}

/// True when `long` is `short` with at least one more label in front: "mail.a.example" over
/// "a.example". The dot is what keeps "nottelcom.example" off "telcom.example".
fn is_dot_suffix(
    long: BoundedVec<u8, DOMAIN_MAX_LEN>,
    short: BoundedVec<u8, DOMAIN_MAX_LEN>,
) -> bool {
    let longer = long.len() > short.len();
    // Clamped so the offsets stay in range on the branch that has already lost.
    let start = long.len() - (if longer { short.len() } else { long.len() });
    let dot = start - (if longer { 1 } else { 0 });

    let mut suffix = longer & (long.get_unchecked(dot) == DOT);
    for i in 0..DOMAIN_MAX_LEN {
        if i < short.len() {
            suffix = suffix & (long.get_unchecked(start + i) == short.get_unchecked(i));
        }
    }
    suffix
}

/// Where each tag the circuit cares about starts inside the DKIM-Signature field.
///
/// The counts are Fields because the scan only ever adds a boolean to them, and a Field add is
/// linear where a u32 add carries an overflow check at every scanned offset. A count cannot reach
/// the field modulus, so the two agree on every input.
struct Tags {
    l_count: Field,
    x_count: Field,
    /// Offset of the `x=` value, or the end of the field when there is none.
    x_value: u32,
    d_count: Field,
    /// Offset of the `d=` value, or the end of the field when there is none.
    d_value: u32,
}

/// Find `l=`, `x=` and `d=` in the DKIM-Signature field.
///
/// A tag starts at the field value or after ';' or whitespace, matching the oracle's tag regex.
/// That is looser than a strict RFC 6376 tag parse and deliberately so: it finds every strict tag
/// start and some non-starts besides, so `l=` has nowhere to hide and a second `d=` is caught.
/// Names are matched case-insensitively for the same reason.
fn scan_tags(header: BoundedVec<u8, HEADER_MAX_LEN>, field: Sequence) -> Tags {
    let value_start = field.index + DKIM_NAME_LEN + 1;
    let field_end = field.end_index();

    let mut l_count: Field = 0;
    let mut x_count: Field = 0;
    let mut d_count: Field = 0;
    // Offsets summed over every hit rather than captured at the first. The callers reject anything
    // but a single `x=` and a single `d=`, so on every path that survives the sum over the hits is
    // the one hit's offset. Those two rejections are load-bearing for the offsets, and relaxing
    // either fails open: a repeated `x=` reports `field_end`, which reads as no expiry at all.
    // Capture at the first hit would report the earlier expiry instead.
    let mut x_offsets: Field = 0;
    let mut d_offsets: Field = 0;

    // One read per byte: the two bytes behind the cursor stay in registers. `name` starts as a
    // separator so a tag at the very start of the value counts as one.
    let mut before = 0;
    let mut name = SEMICOLON;
    // The cursor is inside the field; it stays monotone, so equality carries it rather than a
    // fresh comparison at every offset.
    let mut inside = value_start < field_end;

    for i in 0..DKIM_FIELD_MAX_LEN {
        let at = value_start + i;
        let byte = header.get_unchecked(if inside { at } else { 0 });

        // A tag starts one byte back: `name` under the cursor, `before` the separator ahead of it.
        let boundary = (before == SEMICOLON) | is_space(before);
        let starts = inside & (i != 0) & boundary & (byte == EQUALS);

        let offset = (at + 1) as Field;

        l_count += (starts & is_name(name, 0x6c)) as Field;

        let hit_x = (starts & is_name(name, 0x78)) as Field;
        x_count += hit_x;
        x_offsets += hit_x * offset;

        let hit_d = (starts & is_name(name, 0x64)) as Field;
        d_count += hit_d;
        d_offsets += hit_d * offset;

        before = name;
        name = byte;
        inside = inside & (at + 1 != field_end);
    }

    Tags {
        l_count,
        x_count,
        x_value: if x_count == 1 {
            x_offsets as u32
        } else {
            field_end
        },
        d_count,
        d_value: if d_count == 1 {
            d_offsets as u32
        } else {
            field_end
        },
    }
}

/// Read the `x=` value as seconds. Zero when the field carries no `x=`, which is also what a
/// literal `x=0` gives — the oracle treats that as no expiry too.
fn parse_expiry(
    header: BoundedVec<u8, HEADER_MAX_LEN>,
    start: u32,
    field_end: u32,
    present: bool,
) -> u64 {
    let mut value: u64 = 0;
    let mut digits: u32 = 0;
    let mut ended = false;

    for i in 0..EXPIRY_MAX_DIGITS {
        let at = start + i;
        let inside = at < field_end;
        let byte = header.get_unchecked(if inside { at } else { 0 });
        let digit = inside & (byte >= DIGIT_ZERO) & (byte <= DIGIT_NINE);
        ended = ended | !digit;
        if !ended {
            value = value * 10 + (byte - DIGIT_ZERO) as u64;
            digits += 1;
        }
    }

    // Digits and nothing else: `x=12ab` is a malformed tag, not an expiry of 12.
    let term = start + digits;
    let at_end = term >= field_end;
    let byte = header.get_unchecked(if at_end { 0 } else { term });
    assert(!present | (digits != 0), "x= tag has no digits");
    assert(!present | at_end | (byte == SEMICOLON) | is_space(byte), "x= tag is not a decimal");
    value
}

/// The `d=` value, lowercased.
///
/// Uniqueness matters as much as position: with two `d=` tags the prover would pick the friendlier
/// one, so a repeat is a rejection rather than a choice.
fn signing_domain(
    header: BoundedVec<u8, HEADER_MAX_LEN>,
    field: Sequence,
    tags: Tags,
    sdid: Sequence,
) -> BoundedVec<u8, DOMAIN_MAX_LEN> {
    assert(tags.d_count == 1, "d= tag must appear exactly once");
    assert(sdid.index == tags.d_value, "sdid is not the d= value");
    assert(sdid.end_index() <= field.end_index(), "sdid runs past the DKIM-Signature field");

    // The charset check inside `domain_at` rules out a ';' or a space within the value, so pinning
    // its end to a tag boundary makes the sequence exactly the tag.
    let term = sdid.end_index();
    let at_end = term == field.end_index();
    let byte = header.get_unchecked(if at_end { 0 } else { term });
    assert(at_end | (byte == SEMICOLON) | is_space(byte), "sdid does not end at a tag boundary");

    domain_at(header, sdid)
}

/// The domain of the From address, lowercased.
///
/// The From field has to be in the preimage for this to mean anything, and it has to be the only
/// one: a message carrying two would show a reader the first and let the prover bind the second.
fn payee_domain(
    header: BoundedVec<u8, HEADER_MAX_LEN>,
    field: Sequence,
    domain: Sequence,
) -> BoundedVec<u8, DOMAIN_MAX_LEN> {
    let name: [u8; FROM_NAME_LEN] = comptime { "from".as_bytes() };
    assert(field.length <= FROM_FIELD_MAX_LEN, "From field is too long");
    constrain_header_field::<HEADER_MAX_LEN, FROM_FIELD_MAX_LEN, FROM_NAME_LEN>(
        header,
        field,
        name,
    );
    assert(count_from_fields(header) == 1, "From must appear exactly once");

    assert(domain.index > field.index, "From domain runs past the field start");
    assert(domain.end_index() <= field.end_index(), "From domain runs past the field end");
    assert(header.get_unchecked(domain.index - 1) == AT, "From domain must follow '@'");
    assert(count_at(header, field) == 1, "From field must hold exactly one address");

    let term = domain.end_index();
    let at_end = term == field.end_index();
    let byte = header.get_unchecked(if at_end { 0 } else { term });
    assert(at_end | (byte == CLOSE_ANGLE), "From domain must end at '>' or the end of the field");

    domain_at(header, domain)
}

/// Copy a domain out of the header, lowercased, rejecting anything a domain may not hold.
fn domain_at(
    header: BoundedVec<u8, HEADER_MAX_LEN>,
    seq: Sequence,
) -> BoundedVec<u8, DOMAIN_MAX_LEN> {
    assert((seq.length != 0) & (seq.length <= DOMAIN_MAX_LEN), "domain length out of range");
    assert(seq.end_index() <= header.len(), "domain runs past the header");

    let mut storage: [u8; DOMAIN_MAX_LEN] = [0; DOMAIN_MAX_LEN];
    for i in 0..DOMAIN_MAX_LEN {
        if i < seq.length {
            let byte = to_lower(header.get_unchecked(seq.index + i));
            assert(is_domain_byte(byte), "domain holds a byte no domain may hold");
            storage[i] = byte;
        }
    }
    BoundedVec::from_parts(storage, seq.length)
}

/// The proof-tier registry's entry for one DKIM key: the signing domain under `payee_field`, then
/// the modulus and its Barrett parameter. The escrow requires the registry to admit it, so a key
/// counts only for the `d=` whose DNS record published it.
pub fn dkim_key_hash<let KEY_LIMBS: u32>(
    signing_domain: BoundedVec<u8, DOMAIN_MAX_LEN>,
    key: RSAPubkey<KEY_LIMBS>,
) -> Field {
    let mut inputs: [Field; 2 + 2 * KEY_LIMBS] = [0; 2 + 2 * KEY_LIMBS];
    inputs[0] = DKIM_KEY_SEPARATOR;
    inputs[1] = payee_field(signing_domain);
    for i in 0..KEY_LIMBS {
        inputs[2 + i] = key.modulus[i];
        inputs[2 + KEY_LIMBS + i] = key.redc[i];
    }
    Poseidon2::hash(inputs, 2 + 2 * KEY_LIMBS)
}

/// How many From fields the preimage holds.
///
/// The names are matched lowercase because relaxed canonicalisation is the only kind that reaches
/// here: the library's `bh=` parse demands a lowercase "dkim-signature", which `simple` never
/// produces. Every offset is packed into one field element and compared once, so the whole header
/// costs a single equality per byte.
fn count_from_fields(header: BoundedVec<u8, HEADER_MAX_LEN>) -> Field {
    let mut count: Field = 0;

    // The first field of the preimage has no CRLF in front of it.
    let mut head: Field = 0;
    for j in 0..FROM_WINDOW - 2 {
        head = head * 256 + header.get_unchecked(j) as Field;
    }
    count += ((header.len() >= FROM_WINDOW - 2) & (head == FROM_COLON)) as Field;

    let mut inside = header.len() >= FROM_WINDOW;
    for i in 0..(HEADER_MAX_LEN - FROM_WINDOW + 1) {
        let mut packed: Field = 0;
        for j in 0..FROM_WINDOW {
            packed = packed * 256 + header.get_unchecked(i + j) as Field;
        }
        count += (inside & (packed == CRLF_FROM_COLON)) as Field;
        inside = inside & (i + FROM_WINDOW != header.len());
    }
    count
}

fn count_at(header: BoundedVec<u8, HEADER_MAX_LEN>, field: Sequence) -> Field {
    let mut count: Field = 0;
    for i in 0..FROM_FIELD_MAX_LEN {
        let at = field.index + i;
        let inside = at < field.end_index();
        count += (inside & (header.get_unchecked(if inside { at } else { 0 }) == AT)) as Field;
    }
    count
}

fn is_name(byte: u8, lower: u8) -> bool {
    (byte == lower) | (byte == lower - 32)
}

pub fn to_lower(byte: u8) -> u8 {
    if (byte >= 0x41) & (byte <= 0x5a) {
        byte + 32
    } else {
        byte
    }
}

pub fn is_domain_byte(byte: u8) -> bool {
    ((byte >= 0x61) & (byte <= 0x7a))
        | ((byte >= DIGIT_ZERO) & (byte <= DIGIT_NINE))
        | (byte == 0x2d)
        | (byte == DOT)
}

/// The bytes JavaScript's `\s` matches within a latin1 header.
fn is_space(byte: u8) -> bool {
    (byte == 0x20) | ((byte >= 0x09) & (byte <= 0x0d))
}

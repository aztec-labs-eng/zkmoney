use aztec::{
    context::PrivateContext,
    macros::notes::note,
    messages::delivery::MessageDelivery,
    oracle::auth_witness::get_auth_witness,
    protocol::{
        hash::{poseidon2_hash_with_separator, sha256_to_field},
        traits::{Deserialize, Packable, Serialize},
    },
    state_vars::{Map, SinglePrivateMutable},
};

/// Secret codes are revocable account credentials beside the address-committed passkey set: the
/// account stores only a commitment `C = poseidon2(secret, salt)` per code in private mutable
/// state, and an authorization proves knowledge of `secret` inside the account's own private
/// execution. The secret never appears in a signature, a log, or any public value; the only
/// on-chain trace of a use is a domain-separated one-time nullifier.
///
/// Every read is read-and-replace (`SinglePrivateMutable`). Validation spends the current note
/// and writes it back. Rotation writes a new commitment; removal writes the zero tombstone. An
/// old secret no longer matches, and a tombstone is not a commitment.

/// `sha256_to_field("OBSIDION_SECRET_CODE_V1")` — the enrollment commitment separator.
pub global DOM_SEP__SECRET_CODE_COMMITMENT: Field =
    0x0055ab9a6b242845be8bdb9b8e50476bacb6ceb23b024ffa0fc8b385eb20b941;
/// `sha256_to_field("OBSIDION_SECRET_CODE_USE_V1")` — the one-time use nullifier separator.
pub global DOM_SEP__SECRET_CODE_USE: Field =
    0x001194bb61cfd39267e18b00a402a79fee42a38d2c7058fc8e46d05d48029c95;
/// `sha256_to_field("OBSIDION_SECRET_CODE_2FA_V1")` — the second-factor message separator.
pub global DOM_SEP__SECRET_CODE_SECOND_FACTOR: Field =
    0x00dd77bb432f3bd8ae3b061f24f56dc277f20c0c0a8968d5a52cd4d62dd8ad6c;

/// Witness layout: [id, secret, expiry]. The SDK side mirrors this in
/// `SecretCodeAlphaAuthProvider`.
pub global SECRET_CODE_WITNESS_LEN: u32 = 3;

/// One enrolled secret code, stored under its id's map slot. A removed code is the tombstone
/// `{ commitment: 0, salt: 0 }`; zero never matches a commitment, mirroring the passkey set's
/// zero padding.
#[derive(Eq, Serialize, Packable, Deserialize)]
#[note]
pub struct SecretCodeNote {
    pub commitment: Field,
    pub salt: Field,
}

pub type SecretCodeMap<Context> = Map<Field, SinglePrivateMutable<SecretCodeNote, Context>, Context>;

pub struct SecretCodeWitness {
    pub id: Field,
    pub secret: Field,
    pub expiry: u64,
}

pub unconstrained fn load_secret_code_witness(message_hash: Field) -> SecretCodeWitness {
    let fields: [Field; SECRET_CODE_WITNESS_LEN] = get_auth_witness(message_hash);
    SecretCodeWitness { id: fields[0], secret: fields[1], expiry: fields[2] as u64 }
}

/// The enrolled commitment of one secret code.
pub fn compute_secret_code_commitment(secret: Field, salt: Field) -> Field {
    poseidon2_hash_with_separator([secret, salt], DOM_SEP__SECRET_CODE_COMMITMENT)
}

/// The one-time use nullifier: unique per (secret, signed message) pair, so an authorization can
/// execute at most once, and uses of one code are unlinkable to each other and to the commitment.
pub fn compute_secret_code_use_nullifier(secret: Field, message_hash: Field) -> Field {
    poseidon2_hash_with_separator([secret, message_hash], DOM_SEP__SECRET_CODE_USE)
}

/// The message a secret code proves for in the two-factor entrypoint, derived from the passkey's
/// outer hash so one user action yields two distinct witness lookups.
pub fn compute_second_factor_message_hash(outer_hash: Field) -> Field {
    poseidon2_hash_with_separator([outer_hash], DOM_SEP__SECRET_CODE_SECOND_FACTOR)
}

fn assert_called_by_self(context: &mut PrivateContext) {
    let sender = context.maybe_msg_sender();
    assert(
        sender.is_some() & (sender.unwrap() == context.this_address()),
        "secret code management is a self-call: route it through the account entrypoint",
    );
}

/// Enrolls a new code under `id`. Self-call only, so the enrollment is authorized by whichever
/// credential validated the entrypoint. An id is enrolled at most once; removal tombstones it
/// and `rotate_secret_code` re-arms it.
pub fn enroll_secret_code(
    context: &mut PrivateContext,
    secret_codes: SecretCodeMap<&mut PrivateContext>,
    id: Field,
    commitment: Field,
    salt: Field,
) {
    assert_called_by_self(context);
    assert(commitment != 0, "secret code commitment must be nonzero");
    let note = SecretCodeNote { commitment, salt };
    // The tx origin is this account, but the sender used for note tags follows the call stack.
    // Pin it so the account can discover the note by its own address.
    secret_codes.at(id).initialize(note, context.this_address()).deliver(
        MessageDelivery::onchain_unconstrained().with_sender(context.this_address()),
    );
}

/// Replaces the code under `id` with a new commitment. Also re-arms a removed id.
pub fn rotate_secret_code(
    context: &mut PrivateContext,
    secret_codes: SecretCodeMap<&mut PrivateContext>,
    id: Field,
    new_commitment: Field,
    new_salt: Field,
) {
    assert_called_by_self(context);
    assert(new_commitment != 0, "secret code commitment must be nonzero");
    let new_note = SecretCodeNote { commitment: new_commitment, salt: new_salt };
    secret_codes.at(id).replace(|_| new_note, context.this_address()).deliver(
        MessageDelivery::onchain_unconstrained().with_sender(context.this_address()),
    );
}

/// Tombstones the code under `id`. Consuming the current note is what makes removal final: a
/// later proof over the removed note would re-emit its nullifier and be rejected.
pub fn remove_secret_code(
    context: &mut PrivateContext,
    secret_codes: SecretCodeMap<&mut PrivateContext>,
    id: Field,
) {
    assert_called_by_self(context);
    let tombstone = SecretCodeNote { commitment: 0, salt: 0 };
    secret_codes
        .at(id)
        .replace(
            |note: SecretCodeNote| {
                assert(note.commitment != 0, "secret code already removed");
                tombstone
            },
            context.this_address(),
        )
        .deliver(MessageDelivery::onchain_unconstrained().with_sender(context.this_address()));
}

/// Validates knowledge of the enrolled secret behind `message_hash`'s witness.
///
/// - Reads the current note and writes it back. An unenrolled id has no note. A removed id holds
///   the zero tombstone, which is rejected. A rotated id holds the new commitment, so the old
///   secret fails the poseidon check.
/// - Constrains `poseidon2(secret, salt) == commitment` on the note just read.
/// - Emits the one-time use nullifier over (secret, message), so this exact authorization can
///   never execute twice.
/// - Caps the tx's include-by timestamp at the witness expiry, so a proven-but-unsubmitted tx
///   dies at `expiry`.
///
/// The binding to the action is structural: `message_hash` is the authwit outer hash — the
/// payload (with its tx nonce) bound to this account, chain id and rollup version — and this
/// check runs inside the very proof that executes that payload.
pub fn validate_secret_code(
    context: &mut PrivateContext,
    secret_codes: SecretCodeMap<&mut PrivateContext>,
    message_hash: Field,
) -> bool {
    // Safety: every witness field is constrained below — the secret against the enrolled
    // commitment, the id through the note's map slot, and the expiry into the tx's
    // include-by timestamp.
    let witness = unsafe { load_secret_code_witness(message_hash) };

    let note_message = secret_codes.at(witness.id).get_note();
    let note = note_message.get_note();
    note_message.deliver(MessageDelivery::onchain_unconstrained().with_sender(context.this_address()));

    assert(note.commitment != 0, "secret code is removed");
    assert(
        compute_secret_code_commitment(witness.secret, note.salt) == note.commitment,
        "secret code does not match the enrolled commitment",
    );

    assert(witness.expiry != 0, "secret code authorization requires an expiry");
    context.set_expiration_timestamp(witness.expiry);

    context.push_nullifier_unsafe(compute_secret_code_use_nullifier(witness.secret, message_hash));

    true
}

// =============================================
// TESTS
// =============================================

// Vectors shared with the sdk parity test (`secretCode.test.ts`): secret 42, salt 7, message 0xabc.
global COMMITMENT_VECTOR: Field =
    0x0f106671e8bcfa1833518f9f834c9a8c996f1e8b1609ff076a413a1a30ccd556;
global USE_NULLIFIER_VECTOR: Field =
    0x02c01285d5d3cf02e14c2a31a3985aa7930e8742d505ecce70e6097632c91d60;
global SECOND_FACTOR_VECTOR: Field =
    0x170028e8e9b399bee8c44eac22147fc56c4915295c7b13d53a8203661e92f608;

#[test]
fn test_separators_are_pinned_labels() {
    assert(
        DOM_SEP__SECRET_CODE_COMMITMENT == sha256_to_field("OBSIDION_SECRET_CODE_V1".as_bytes()),
        "commitment separator drifted",
    );
    assert(
        DOM_SEP__SECRET_CODE_USE == sha256_to_field("OBSIDION_SECRET_CODE_USE_V1".as_bytes()),
        "use nullifier separator drifted",
    );
    assert(
        DOM_SEP__SECRET_CODE_SECOND_FACTOR
            == sha256_to_field("OBSIDION_SECRET_CODE_2FA_V1".as_bytes()),
        "second factor separator drifted",
    );
}

#[test]
fn test_commitment_vector() {
    assert(compute_secret_code_commitment(42, 7) == COMMITMENT_VECTOR, "commitment vector drifted");
}

#[test]
fn test_use_nullifier_vector() {
    assert(
        compute_secret_code_use_nullifier(42, 0xabc) == USE_NULLIFIER_VECTOR,
        "use nullifier vector drifted",
    );
}

#[test]
fn test_second_factor_vector() {
    assert(
        compute_second_factor_message_hash(0xabc) == SECOND_FACTOR_VECTOR,
        "second factor vector drifted",
    );
}

#[test]
fn test_commitment_binds_secret_and_salt() {
    let base = compute_secret_code_commitment(42, 7);
    assert(compute_secret_code_commitment(43, 7) != base, "secret must change the commitment");
    assert(compute_secret_code_commitment(42, 8) != base, "salt must change the commitment");
}

#[test]
fn test_use_nullifier_binds_secret_and_message() {
    let base = compute_secret_code_use_nullifier(42, 0xabc);
    assert(
        compute_secret_code_use_nullifier(43, 0xabc) != base,
        "secret must change the nullifier",
    );
    assert(
        compute_secret_code_use_nullifier(42, 0xabd) != base,
        "message must change the nullifier",
    );
}

#[test]
fn test_commitment_and_nullifier_domains_are_disjoint() {
    // The same (secret, x) preimage under the two separators must never collide: a published
    // nullifier must not equal a stored commitment or vice versa.
    assert(
        compute_secret_code_commitment(42, 0xabc) != compute_secret_code_use_nullifier(42, 0xabc),
        "commitment and use nullifier domains collide",
    );
}

#[test]
fn test_second_factor_message_differs_from_outer_hash() {
    assert(
        compute_second_factor_message_hash(0xabc) != 0xabc,
        "second factor message must differ from the outer hash",
    );
}

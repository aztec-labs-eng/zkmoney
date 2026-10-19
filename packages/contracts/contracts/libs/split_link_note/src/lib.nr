use aztec::{
    macros::notes::note,
    protocol::{
        address::{AztecAddress, EthAddress},
        traits::{Deserialize, Packable, Serialize, ToField},
    },
};
use oxide_lib::constants::TX_AMOUNT_CAP;
use poseidon::poseidon2::Poseidon2;
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar};

mod test;

/// Shared pot: a fixed roster funds it, and every spend, payout or savings move runs on one proposal
/// that the pot's approvers sign off-chain (Schnorr over Grumpkin).
pub global MAX_MEMBERS: u32 = 10;

/// Direct legs a proposal carries: each is a nested token call, and the tx must fit the DA cap.
pub global POT_LEGS: u32 = 2;
/// Savings fields in a proposal: L1 executor, payload hash, amount, meta hash.
pub global SAVINGS_FIELDS: u32 = 4;
pub global PROPOSAL_HASH_LEN: u32 = 6 + 2 * POT_LEGS + 2 * MAX_MEMBERS + SAVINGS_FIELDS;

/// Slots one `settle_slots` frame handles. Two frames cover the roster, and each frame's pushes are
/// its own nested calls, so a close can push every credited slot inside the kernel's per-call limits.
pub global SLOT_FRAME: u32 = 5;

// Poseidon2 domains. 4811, 4812, 4813, 4815, 4816 and 4817 are retired; never reuse them.
pub global MEMBERS_HASH_SEP: Field = 4810;
pub global POT_APPROVAL_MSG_SEP: Field = 4814;
pub global POT_IMMUTABLES_SEP: Field = 4818;
pub global POT_PROPOSAL_SEP: Field = 4819;
pub global POT_PROPOSAL_NULLIFIER_SEP: Field = 4820;
pub global POT_TERMINAL_NULLIFIER_SEP: Field = 4821;
/// Off-chain join attestation; signed and checked only by wallets.
pub global POT_JOIN_SEP: Field = 4822;

pub global ACTION_PAY: Field = 1;
pub global ACTION_CLOSE: Field = 2;
pub global ACTION_REFUND: Field = 3;
pub global ACTION_SAVINGS_IN: Field = 4;
pub global ACTION_SAVINGS_OUT: Field = 5;
pub global ACTION_SWEEP: Field = 6;
pub global ACTION_CANCEL: Field = 7;
/// Off-chain only: no entrypoint accepts it.
pub global ACTION_SAVINGS_SETTING: Field = 8;

/// `settle_slots` kind that only pushes.
pub global SLOT_PUSH: Field = 0;

/// A member's claim on the pot. Before close it is what they put in, net of approved debits; close
/// sets it to their payout and marks it closed. Pushes pay it out to the member.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PotNote {
    pub total: u128,
    pub closed: bool,
}

/// One contribution by one member: the display ledger and the "As added" payout basis.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct ContributionNote {
    pub member_index: Field,
    pub amount: u128,
}

/// Lifecycle guard, replaced by every approved pre-close action. `ended` is 0 while open, else the
/// action that ended the pot.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PotStateNote {
    pub ended: Field,
    pub actions: u32,
}

// =============================================
// CONFIG
// =============================================

/// Who approves: threshold-many member signatures, or the creator (roster slot 0) alone.
pub global MODE_MULTISIG: u32 = 0;
pub global MODE_CREATOR_ONLY: u32 = 1;

/// Packs mode, threshold, member count, and the refund date into one Field.
///
/// Memory layout (32 bytes, big-endian):
/// - Byte  21:    mode (u8)
/// - Byte  22:    threshold (u8)
/// - Byte  23:    member_count (u8)
/// - Bytes 24-31: expires_at (u64)
pub fn pack_config_data(mode: u32, threshold: u32, member_count: u32, expires_at: u64) -> Field {
    (mode as Field) * 0x100000000000000000000
        + (threshold as Field) * 0x1000000000000000000
        + (member_count as Field) * 0x10000000000000000
        + (expires_at as Field)
}

pub fn unpack_config_data(data: Field) -> (u32, u32, u32, u64) {
    let bytes: [u8; 32] = data.to_be_bytes();
    let mode = bytes[21] as u32;
    let threshold = bytes[22] as u32;
    let member_count = bytes[23] as u32;
    let mut expires_at: u64 = 0;
    for i in 0..8 {
        expires_at = expires_at * 256 + (bytes[24 + i] as u64);
    }
    (mode, threshold, member_count, expires_at)
}

/// Unpacks and validates the config. `expires_at` is the optional refund date (0 = none): past it,
/// anyone may push any slot back to its member.
pub fn checked_config_data(config_data: Field) -> (u32, u32, u32, u64) {
    let (mode, threshold, member_count, expires_at) = unpack_config_data(config_data);
    assert((member_count >= 2) & (member_count <= MAX_MEMBERS), "bad member count");
    assert((mode == MODE_MULTISIG) | (mode == MODE_CREATOR_ONLY), "bad mode");
    assert((threshold >= 1) & (threshold <= member_count), "bad threshold");
    assert((mode == MODE_MULTISIG) | (threshold == 1), "creator-only threshold must be 1");
    (mode, threshold, member_count, expires_at)
}

/// Live slots hold distinct members with distinct on-curve keys; padding is all zero. Distinct x is
/// enough: two keys sharing x are one point and its negation.
pub fn check_roster(
    members: [AztecAddress; MAX_MEMBERS],
    signer_pk_x: [Field; MAX_MEMBERS],
    signer_pk_y: [Field; MAX_MEMBERS],
    member_count: u32,
) {
    for i in 0..MAX_MEMBERS {
        if i < member_count {
            assert(!members[i].is_zero(), "zero member");
            assert(is_valid_signer_pubkey(signer_pk_x[i], signer_pk_y[i]), "bad signer pubkey");
            for j in 0..MAX_MEMBERS {
                if (i < j) & (j < member_count) {
                    assert(members[i] != members[j], "duplicate member");
                    assert(signer_pk_x[i] != signer_pk_x[j], "duplicate signer key");
                }
            }
        } else {
            assert(members[i].is_zero(), "padding must be zero");
            assert((signer_pk_x[i] == 0) & (signer_pk_y[i] == 0), "padding pubkey must be zero");
        }
    }
}

// =============================================
// HASHES
// =============================================

/// Commits the roster AND its signer pubkeys in one hash, so `checked_member_index` binds both.
/// Padding slots past `member_count` are zero addresses with zero pubkey coordinates.
pub fn compute_members_hash(
    members: [AztecAddress; MAX_MEMBERS],
    signer_pk_x: [Field; MAX_MEMBERS],
    signer_pk_y: [Field; MAX_MEMBERS],
) -> Field {
    let mut input: [Field; 3 * MAX_MEMBERS + 1] = [0; 3 * MAX_MEMBERS + 1];
    input[0] = MEMBERS_HASH_SEP;
    for i in 0..MAX_MEMBERS {
        input[i + 1] = members[i].to_field();
        input[MAX_MEMBERS + i + 1] = signer_pk_x[i];
        input[2 * MAX_MEMBERS + i + 1] = signer_pk_y[i];
    }
    Poseidon2::hash(input, 3 * MAX_MEMBERS + 1)
}

/// The escrow's immutables hash: what its address commits to, so every call proves the config it
/// was handed is the one the pot was made with. `savings_token` is zero for a pot without savings.
pub fn compute_pot_immutables_hash(
    members_hash: Field,
    config_data: Field,
    token_address: AztecAddress,
    savings_token: AztecAddress,
) -> Field {
    Poseidon2::hash(
        [
            POT_IMMUTABLES_SEP,
            members_hash,
            config_data,
            token_address.to_field(),
            savings_token.to_field(),
        ],
        5,
    )
}

/// The savings fields of a proposal; zero for every other action.
pub fn savings_fields(
    l1_executor: EthAddress,
    user_payload_hash: Field,
    amount: u128,
    meta_hash: Field,
) -> [Field; SAVINGS_FIELDS] {
    [l1_executor.to_field(), user_payload_hash, amount as Field, meta_hash]
}

/// One approval covers exactly one action: its kind, a salt, a deadline, the proposal it replaces,
/// every leg, every share or debit, and the savings move. Fields an action does not use are zero.
/// Mirrored by the SDK's `computePotProposalHash`.
pub fn compute_pot_proposal_hash(
    action: Field,
    salt: Field,
    valid_until: u64,
    memo_hash: Field,
    supersedes: Field,
    recipients: [AztecAddress; POT_LEGS],
    leg_amounts: [u128; POT_LEGS],
    shares: [u128; MAX_MEMBERS],
    debits: [u128; MAX_MEMBERS],
    savings: [Field; SAVINGS_FIELDS],
) -> Field {
    let mut input: [Field; PROPOSAL_HASH_LEN] = [0; PROPOSAL_HASH_LEN];
    input[0] = POT_PROPOSAL_SEP;
    input[1] = action;
    input[2] = salt;
    input[3] = valid_until as Field;
    input[4] = memo_hash;
    input[5] = supersedes;
    for i in 0..POT_LEGS {
        input[6 + i] = recipients[i].to_field();
        input[6 + POT_LEGS + i] = leg_amounts[i] as Field;
    }
    for i in 0..MAX_MEMBERS {
        input[6 + 2 * POT_LEGS + i] = shares[i] as Field;
        input[6 + 2 * POT_LEGS + MAX_MEMBERS + i] = debits[i] as Field;
    }
    for i in 0..SAVINGS_FIELDS {
        input[6 + 2 * POT_LEGS + 2 * MAX_MEMBERS + i] = savings[i];
    }
    Poseidon2::hash(input, PROPOSAL_HASH_LEN)
}

/// The Field a member's pot-signing key signs. Binds the pot address (no cross-pot replay) and chain
/// id + protocol version (the same key material yields the same escrow address on every network).
pub fn compute_pot_approval_message(
    pot_address: AztecAddress,
    chain_id: Field,
    version: Field,
    proposal_hash: Field,
) -> Field {
    Poseidon2::hash(
        [POT_APPROVAL_MSG_SEP, pot_address.to_field(), chain_id, version, proposal_hash],
        5,
    )
}

/// Marks a proposal executed. Keyed by the escrow's app nullifier hiding key, so only link holders
/// can tell which proposals ran.
pub fn pot_proposal_nullifier(proposal_hash: Field, nhk_app: Field) -> Field {
    Poseidon2::hash([POT_PROPOSAL_NULLIFIER_SEP, proposal_hash, nhk_app], 3)
}

/// Marks the pot closed (`kind` = ACTION_CLOSE) or refunded (ACTION_REFUND).
pub fn pot_terminal_nullifier(kind: Field, nhk_app: Field) -> Field {
    Poseidon2::hash([POT_TERMINAL_NULLIFIER_SEP, kind, nhk_app], 3)
}

// =============================================
// PROPOSAL CHECKS
// =============================================

/// Leg count and sum. A zero recipient pairs with a zero amount; legs may repeat a recipient, so a
/// payment over the token's per-tx cap splits into two legs.
pub fn checked_legs(
    recipients: [AztecAddress; POT_LEGS],
    amounts: [u128; POT_LEGS],
    pot: AztecAddress,
) -> (u32, u128) {
    let mut count: u32 = 0;
    let mut sum: u128 = 0;
    for i in 0..POT_LEGS {
        assert(recipients[i].is_zero() == (amounts[i] == 0), "malformed leg");
        assert(recipients[i] != pot, "leg to the pot");
        if amounts[i] != 0 {
            count += 1;
            sum += amounts[i];
        }
    }
    (count, sum)
}

/// Every leg pays a roster member.
pub fn legs_to_roster(
    recipients: [AztecAddress; POT_LEGS],
    members: [AztecAddress; MAX_MEMBERS],
    member_count: u32,
) {
    for i in 0..POT_LEGS {
        if !recipients[i].is_zero() {
            let mut found = false;
            for j in 0..MAX_MEMBERS {
                if (j < member_count) & (members[j] == recipients[i]) {
                    found = true;
                }
            }
            assert(found, "leg outside roster");
        }
    }
}

/// Per-slot values past the roster are zero.
pub fn slot_padding_zero(values: [u128; MAX_MEMBERS], member_count: u32) {
    for i in 0..MAX_MEMBERS {
        if i >= member_count {
            assert(values[i] == 0, "padding slot amount");
        }
    }
}

/// Slots selected for a push; all inside the roster.
pub fn push_count(pushes: [bool; MAX_MEMBERS], member_count: u32) -> u32 {
    let mut count: u32 = 0;
    for i in 0..MAX_MEMBERS {
        if pushes[i] {
            assert(i < member_count, "push outside roster");
            count += 1;
        }
    }
    count
}

/// Splits a payout at the token's per-tx cap: (paid now, left for the next push).
pub fn cap_split(amount: u128) -> (u128, u128) {
    if amount > TX_AMOUNT_CAP {
        (TX_AMOUNT_CAP, amount - TX_AMOUNT_CAP)
    } else {
        (amount, 0)
    }
}

/// Which actions an entrypoint accepts; an approval signed for one never verifies at another.
pub fn assert_close_action(action: Field) {
    assert((action == ACTION_CLOSE) | (action == ACTION_REFUND), "bad action");
}

/// SAVINGS_IN runs only while open; SAVINGS_OUT also after close, proven by the terminal nullifier
/// that `closed` names.
pub fn assert_savings_route(action: Field, closed: Field) {
    assert((action == ACTION_SAVINGS_IN) | (action == ACTION_SAVINGS_OUT), "bad action");
    assert((closed == 0) | (closed == ACTION_CLOSE) | (closed == ACTION_REFUND), "bad closed hint");
    assert((action == ACTION_SAVINGS_OUT) | (closed == 0), "pot is closed");
}

/// Asserts the approval rule over `msg`: threshold-many valid roster signatures (multisig) or a
/// valid creator signature (creator-only). Every present signature must verify at its own slot.
pub fn assert_approved(
    mode: u32,
    threshold: u32,
    member_count: u32,
    signer_pk_x: [Field; MAX_MEMBERS],
    signer_pk_y: [Field; MAX_MEMBERS],
    signatures: [[Field; 4]; MAX_MEMBERS],
    msg: Field,
) {
    let mut count: u32 = 0;
    let mut creator_signed = false;
    for i in 0..MAX_MEMBERS {
        let present = sig_limbs_present(signatures[i]);
        let in_roster = i < member_count;
        // Padding slots hold zero coordinates, which are not a curve point; the generator stands
        // in so the (unused) verification stays well-formed.
        let pubkey = if present & in_roster {
            EmbeddedCurvePoint::new(signer_pk_x[i], signer_pk_y[i])
        } else {
            EmbeddedCurvePoint::generator()
        };
        let valid = pot_signature_valid(pubkey, signatures[i], msg);
        if present {
            assert(in_roster, "signature outside roster");
            assert(valid, "invalid signature");
            count += 1;
            if i == 0 {
                creator_signed = true;
            }
        }
    }
    if mode == MODE_CREATOR_ONLY {
        assert(creator_signed, "creator signature required");
    } else {
        assert(count >= threshold, "not enough signatures");
    }
}

// =============================================
// STATE TRANSITIONS
// =============================================

/// The state after an approved pre-close action; `end` is 0, or the action that ends the pot.
pub fn next_state(prev: Option<PotStateNote>, end: Field) -> PotStateNote {
    let state = prev.unwrap_or(PotStateNote { ended: 0, actions: 0 });
    assert(state.ended == 0, "pot is closed");
    PotStateNote { ended: end, actions: state.actions + 1 }
}

/// A slot after a `fund`.
pub fn funded_slot(prev: Option<PotNote>, amount: u128) -> PotNote {
    let slot = prev.unwrap_or(PotNote { total: 0, closed: false });
    assert(!slot.closed, "pot is closed");
    PotNote { total: slot.total + amount, closed: false }
}

/// A slot after a PAY debit.
pub fn debited_slot(prev: PotNote, debit: u128) -> PotNote {
    assert(!prev.closed, "pot is closed");
    assert(debit <= prev.total, "debit over slot");
    PotNote { total: prev.total - debit, closed: false }
}

/// Whether a `settle_slots` frame rewrites slot `i`. Close and refund rewrite every roster slot, so
/// none is left open to a later `fund` or debit; sweep and push touch only what they change.
pub fn slot_touched(kind: Field, i: u32, member_count: u32, amount: u128, push: bool) -> bool {
    let in_roster = i < member_count;
    if (kind == ACTION_CLOSE) | (kind == ACTION_REFUND) {
        in_roster
    } else {
        in_roster & ((amount != 0) | push)
    }
}

/// One slot through a `settle_slots` frame: close sets it to the payout, refund adds the extra to
/// what is there, sweep adds late money after close, and a push then pays out up to the per-tx cap.
/// Returns the new slot and the amount pushed. A push is open once the slot is closed or the refund
/// date has passed; pushing an empty slot pays nothing.
pub fn settle_slot(
    prev: Option<PotNote>,
    kind: Field,
    amount: u128,
    push: bool,
    refund_date_passed: bool,
) -> (PotNote, u128) {
    let slot = prev.unwrap_or(PotNote { total: 0, closed: false });
    let settled = if kind == ACTION_CLOSE {
        assert(!slot.closed, "pot is closed");
        PotNote { total: amount, closed: true }
    } else if kind == ACTION_REFUND {
        assert(!slot.closed, "pot is closed");
        PotNote { total: slot.total + amount, closed: true }
    } else if kind == ACTION_SWEEP {
        assert(slot.closed, "pot is open");
        PotNote { total: slot.total + amount, closed: true }
    } else {
        assert(kind == SLOT_PUSH, "bad slot kind");
        assert(amount == 0, "push carries no amount");
        slot
    };
    if push {
        assert(settled.closed | refund_date_passed, "pot is still open");
        let (paid, rest) = cap_split(settled.total);
        (PotNote { total: rest, closed: settled.closed }, paid)
    } else {
        (settled, 0)
    }
}

/// The slice of a roster-wide array one `settle_slots` frame handles.
pub fn frame_slice<T>(values: [T; MAX_MEMBERS], start: u32) -> [T; SLOT_FRAME] {
    let mut out: [T; SLOT_FRAME] = [values[start]; SLOT_FRAME];
    for j in 0..SLOT_FRAME {
        out[j] = values[start + j];
    }
    out
}

// =============================================
// SIGNATURES
// =============================================

/// (s, e) scalar pair from the [s.lo, s.hi, e.lo, e.hi] limb encoding of the TS
/// `SchnorrSignature.toLimbFields()`.
pub fn schnorr_sig_from_limbs(limbs: [Field; 4]) -> (EmbeddedCurveScalar, EmbeddedCurveScalar) {
    (
        EmbeddedCurveScalar::new(limbs[0], limbs[1]),
        EmbeddedCurveScalar::new(limbs[2], limbs[3]),
    )
}

pub fn sig_limbs_present(limbs: [Field; 4]) -> bool {
    (limbs[0] != 0) | (limbs[1] != 0) | (limbs[2] != 0) | (limbs[3] != 0)
}

/// Grumpkin on-curve check (y^2 = x^3 - 17); rejects (0, 0) and any off-curve point.
pub fn is_valid_signer_pubkey(x: Field, y: Field) -> bool {
    y * y == x * x * x - 17
}

/// Total (never-asserting) Schnorr check of one member's limb-encoded signature over `msg`.
/// `pubkey` must be on-curve: callers substitute the generator for empty roster slots.
pub fn pot_signature_valid(pubkey: EmbeddedCurvePoint, limbs: [Field; 4], msg: Field) -> bool {
    schnorr::verify_signature(pubkey, schnorr_sig_from_limbs(limbs), msg)
}

/// Constrains `members` + signer pubkeys against `members_hash` and returns `member`'s index.
pub fn checked_member_index(
    members_hash: Field,
    members: [AztecAddress; MAX_MEMBERS],
    signer_pk_x: [Field; MAX_MEMBERS],
    signer_pk_y: [Field; MAX_MEMBERS],
    member: AztecAddress,
    member_count: u32,
) -> u32 {
    assert(compute_members_hash(members, signer_pk_x, signer_pk_y) == members_hash, "members mismatch");
    let mut found = false;
    let mut idx: u32 = 0;
    for i in 0..MAX_MEMBERS {
        if (i < member_count) & (members[i] == member) {
            found = true;
            idx = i;
        }
    }
    assert(found, "not a member");
    idx
}

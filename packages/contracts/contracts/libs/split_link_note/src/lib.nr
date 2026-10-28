use aztec::{
    macros::notes::note,
    protocol::{
        address::{AztecAddress, EthAddress},
        traits::{Deserialize, Packable, Serialize, ToField},
    },
};
use oxide_token_lib::deposit_message_hashing::compute_deposit_message_hash;
use poseidon::poseidon2::Poseidon2;
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar};

mod test;

/// Shared pot: a fixed roster funds it, and every spend or payout runs on one proposal that the pot's
/// approvers sign off-chain (Schnorr over Grumpkin).
pub global MAX_MEMBERS: u32 = 10;

/// Direct legs a proposal carries: each is a nested token call, and the tx must fit the DA cap.
pub global POT_LEGS: u32 = 2;
/// The out leg of a pot that saves: L1 executor, payload hash, amount. One burn per tx.
pub global OUT_FIELDS: u32 = 3;
pub global PROPOSAL_HASH_LEN: u32 = 7 + 2 * POT_LEGS + 2 * MAX_MEMBERS + OUT_FIELDS;

/// Arrivals one `credit` call takes.
pub global CREDIT_BATCH: u32 = 4;

/// The DAI portal's per-tx cap (its `txAmountCap`, the same on every deployment), which is also the
/// token's `max_note_amount`.
pub global TX_AMOUNT_CAP: u128 = 2_583_000_000_000_000_000_000;

/// Largest burn of a pot that saves. The burn redeems to more DAI than its shares while the share price
/// is above 1, and the DAI portal caps each deposit at TX_AMOUNT_CAP; this covers a price up to 1.25.
pub global SHARE_CAP: u128 = TX_AMOUNT_CAP * 4 / 5;

/// Slots one `settle_slots` frame handles. Two frames cover the roster, and each frame's pushes are
/// its own nested calls, so a close can push every credited slot inside the kernel's per-call limits.
pub global SLOT_FRAME: u32 = 5;

// Poseidon2 domains. 4811, 4812, 4813, 4815, 4816, 4817 and 4818 are retired; never reuse them.
pub global MEMBERS_HASH_SEP: Field = 4810;
pub global POT_APPROVAL_MSG_SEP: Field = 4814;
pub global POT_PROPOSAL_SEP: Field = 4819;
pub global POT_PROPOSAL_NULLIFIER_SEP: Field = 4820;
pub global POT_TERMINAL_NULLIFIER_SEP: Field = 4821;
/// Off-chain join attestation; signed and checked only by wallets.
pub global POT_JOIN_SEP: Field = 4822;
pub global ARRIVAL_SALT_SEP: Field = 4823;
pub global ARRIVAL_NULLIFIER_SEP: Field = 4824;
pub global PAYOUT_TICKET_SEP: Field = 4825;
pub global POT_IMMUTABLES_SEP: Field = 4826;

// Action codes 4, 5 and 8 are retired; never reuse them.
pub global ACTION_PAY: Field = 1;
pub global ACTION_CLOSE: Field = 2;
pub global ACTION_REFUND: Field = 3;
pub global ACTION_SWEEP: Field = 6;
pub global ACTION_CANCEL: Field = 7;

/// `settle_slot` kinds that are not signed actions: a push alone, and a proven arrival.
pub global SLOT_PUSH: Field = 0;
pub global SLOT_CREDIT: Field = 0x100;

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
/// was handed is the one the pot was made with. A pot that saves holds zk-sUSDS and names the sUSDS
/// portal its arrivals come from; a DAI pot has `arrival_portal` zero.
pub fn compute_pot_immutables_hash(
    members_hash: Field,
    config_data: Field,
    token_address: AztecAddress,
    arrival_portal: EthAddress,
) -> Field {
    Poseidon2::hash(
        [
            POT_IMMUTABLES_SEP,
            members_hash,
            config_data,
            token_address.to_field(),
            arrival_portal.to_field(),
        ],
        5,
    )
}

/// A proposal's out leg; all zero when it has none.
pub fn out_fields(l1_executor: EthAddress, user_payload_hash: Field, amount: u128) -> [Field; OUT_FIELDS] {
    if amount == 0 {
        [0; OUT_FIELDS]
    } else {
        [l1_executor.to_field(), user_payload_hash, amount as Field]
    }
}

/// What a CLOSE, REFUND or SWEEP signer saw: the slot sum, and the count of approved actions run.
pub fn seen_state(slots_total: u128, actions: u32) -> Field {
    slots_total as Field + (actions as Field) * 0x100000000000000000000000000000000
}

/// One approval covers exactly one action: its kind, a salt, a deadline, the proposal it replaces,
/// every leg, every share or debit, the out leg, and the `seen_state` its signers saw. Fields an
/// action does not use are zero. Mirrored by the SDK's `computePotProposalHash`.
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
    out: [Field; OUT_FIELDS],
    seen: Field,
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
    for i in 0..OUT_FIELDS {
        input[6 + 2 * POT_LEGS + 2 * MAX_MEMBERS + i] = out[i];
    }
    input[6 + 2 * POT_LEGS + 2 * MAX_MEMBERS + OUT_FIELDS] = seen;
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

/// Member `i`'s deposit salt: every arrival under it is that member's. Keyed by the pot's app
/// nullifier hiding key, so only link holders can make or find one.
pub fn arrival_salt(nhk_app: Field, member_index: u32) -> Field {
    Poseidon2::hash([ARRIVAL_SALT_SEP, nhk_app, member_index as Field], 3)
}

/// The portal deposit message of an arrival to `pot` for member `member_index`.
pub fn arrival_message_hash(
    arrival_portal: EthAddress,
    chain_id: Field,
    token_address: AztecAddress,
    version: Field,
    nhk_app: Field,
    member_index: u32,
    pot: AztecAddress,
    amount: u128,
    leaf_index: Field,
) -> Field {
    compute_deposit_message_hash(
        arrival_portal,
        chain_id,
        token_address,
        version,
        arrival_salt(nhk_app, member_index),
        pot,
        amount,
        leaf_index,
    )
}

/// Marks an arrival credited. Not the token's deposit nullifier, so crediting never races a spend.
pub fn arrival_nullifier(message_hash: Field, nhk_app: Field) -> Field {
    Poseidon2::hash([ARRIVAL_NULLIFIER_SEP, message_hash, nhk_app], 3)
}

/// What a member signs with their pot key to name where their slot's money goes.
pub fn payout_ticket_message(
    pot: AztecAddress,
    chain_id: Field,
    version: Field,
    slot: u32,
    l1_executor: EthAddress,
    user_payload_hash: Field,
    min_out: u128,
    valid_until: u64,
) -> Field {
    Poseidon2::hash(
        [
            PAYOUT_TICKET_SEP,
            pot.to_field(),
            chain_id,
            version,
            slot as Field,
            l1_executor.to_field(),
            user_payload_hash,
            min_out as Field,
            valid_until as Field,
        ],
        9,
    )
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

/// `cap_split` for a burn of a pot that saves.
pub fn cap_split_shares(amount: u128) -> (u128, u128) {
    if amount > SHARE_CAP {
        (SHARE_CAP, amount - SHARE_CAP)
    } else {
        (amount, 0)
    }
}

/// Which actions an entrypoint accepts; an approval signed for one never verifies at another.
pub fn assert_close_action(action: Field) {
    assert((action == ACTION_CLOSE) | (action == ACTION_REFUND), "bad action");
}

/// A DAI pot pays by legs and never burns. A pot that saves pays no legs; its one optional out leg
/// burns at most SHARE_CAP. Returns whether there is an out leg.
pub fn assert_out(
    l1_executor: EthAddress,
    amount: u128,
    arrival_portal: EthAddress,
    leg_count: u32,
) -> bool {
    let saves = !arrival_portal.is_zero();
    assert(!saves | (leg_count == 0), "a pot that saves pays no legs");
    if amount != 0 {
        assert(saves, "out leg in a DAI pot");
        assert_burn_executor(l1_executor);
        assert(amount <= SHARE_CAP, "out over the share cap");
    }
    amount != 0
}

/// The token does not bound the executor field; an over-wide value burns to an address L1 can never
/// reconstruct.
pub fn assert_burn_executor(l1_executor: EthAddress) {
    l1_executor.validate();
    assert(!l1_executor.is_zero(), "executor required");
}

/// A pay out leg burns exactly what the signed debits take from the slots.
pub fn assert_debits_match_out(debits: [u128; MAX_MEMBERS], amount: u128) {
    let mut sum: u128 = 0;
    for i in 0..MAX_MEMBERS {
        sum += debits[i];
    }
    assert(sum == amount, "debits must equal the out amount");
}

/// CLOSE, REFUND and SWEEP run only against the slot sum their signers saw.
pub fn assert_slots_total(seen: u128, slots_total: u128) {
    assert(seen == slots_total, "slots changed since signing");
}

/// Checks a `credit` batch and folds it per member: entry `k` carries the sum of every entry for its
/// member when it is that member's first entry, else 0. Unused entries are all zero.
pub fn credit_groups(
    member_index: [u32; CREDIT_BATCH],
    amounts: [u128; CREDIT_BATCH],
    member_count: u32,
) -> [u128; CREDIT_BATCH] {
    let mut groups: [u128; CREDIT_BATCH] = [0; CREDIT_BATCH];
    let mut any = false;
    for k in 0..CREDIT_BATCH {
        if amounts[k] == 0 {
            assert(member_index[k] == 0, "malformed credit");
        } else {
            assert(member_index[k] < member_count, "credit outside roster");
            any = true;
            let mut first = true;
            for j in 0..CREDIT_BATCH {
                if (j < k) & (amounts[j] != 0) & (member_index[j] == member_index[k]) {
                    first = false;
                }
            }
            if first {
                for j in 0..CREDIT_BATCH {
                    if (j >= k) & (member_index[j] == member_index[k]) {
                        groups[k] += amounts[j];
                    }
                }
            }
        }
    }
    assert(any, "nothing to credit");
    groups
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

/// The state after CLOSE or REFUND. It runs only on the action count its signers saw, so an
/// approved PAY run since voids it.
pub fn ended_state(prev: Option<PotStateNote>, end: Field, actions: u32) -> PotStateNote {
    let state = next_state(prev, end);
    assert(state.actions == actions + 1, "pot changed since signing");
    state
}

/// The state after a SWEEP. Each sweep counts, so two priced on the same state never both run.
pub fn swept_state(prev: Option<PotStateNote>, ended: Field, actions: u32) -> PotStateNote {
    assert_close_action(ended);
    let state = prev.unwrap_or(PotStateNote { ended: 0, actions: 0 });
    assert(state.ended == ended, "pot has not ended");
    assert(state.actions == actions, "pot changed since signing");
    PotStateNote { ended, actions: actions + 1 }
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

/// Whether a `settle_slots` frame rewrites slot `i`. Close, refund and sweep rewrite every roster
/// slot: they check the slot sum their signers saw, and close leaves none open to a later `fund` or
/// debit. A push touches only what it pays.
pub fn slot_touched(kind: Field, i: u32, member_count: u32, amount: u128, push: bool) -> bool {
    let in_roster = i < member_count;
    if (kind == ACTION_CLOSE) | (kind == ACTION_REFUND) | (kind == ACTION_SWEEP) {
        in_roster
    } else {
        in_roster & ((amount != 0) | push)
    }
}

/// One slot through a rewrite: close sets it to the payout, refund adds the extra to what is there,
/// sweep adds late money after close, a credit adds a proven arrival open or closed, and a push then
/// pays out up to the per-tx cap. Returns the new slot and the amount pushed. A push is open once the
/// slot is closed or the refund date has passed; pushing an empty slot pays nothing.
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
    } else if kind == SLOT_CREDIT {
        assert(!push, "a credit never pushes");
        PotNote { total: slot.total + amount, closed: slot.closed }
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

/// A slot through `push_out`: burns up to SHARE_CAP of it, never under the ticket's `min_out`. An
/// empty slot burns nothing; the rest stays for the next push or the dust path.
pub fn push_out_slot(
    prev: Option<PotNote>,
    min_out: u128,
    refund_date_passed: bool,
) -> (PotNote, u128) {
    let slot = prev.unwrap_or(PotNote { total: 0, closed: false });
    if slot.total == 0 {
        (slot, 0)
    } else {
        assert(slot.closed | refund_date_passed, "pot is still open");
        let (paid, rest) = cap_split_shares(slot.total);
        assert(paid >= min_out, "payout under the ticket minimum");
        (PotNote { total: rest, closed: slot.closed }, paid)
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
    (EmbeddedCurveScalar::new(limbs[0], limbs[1]), EmbeddedCurveScalar::new(limbs[2], limbs[3]))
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
    assert(
        compute_members_hash(members, signer_pk_x, signer_pk_y) == members_hash,
        "members mismatch",
    );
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

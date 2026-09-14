use oxide_token_contract::OxideToken;
use aztec::{
    context::PrivateContext,
    macros::notes::note,
    note::{lifecycle::destroy_note, note_getter::get_note},
    oracle::logging::debug_log_format,
    protocol::{
        address::{AztecAddress, EthAddress},
        traits::{Deserialize, FromField, Packable, Serialize, ToField},
    },
};
use paylink_proof_registry::PaylinkProofTierRegistry;
use poseidon::poseidon2::Poseidon2;

/// `Transfer.meta` width. Every paylink transfer takes a caller-supplied meta: the deposit's carries
/// the creator's memo and tag to the escrow's `Transfer` event, where a link holder reads it; the
/// claim and refund legs forward whatever the caller read there, so the payout event carries it too.
pub global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;

/// Proof tiers. The note stores one; PaylinkProofTierRegistry says which circuits it admits, so a
/// tier gains a proof type or rotates a circuit by a registry write rather than a redeploy.
pub global TIER_BEARER: Field = 0; // the link is the credential; no proof, no registry
pub global TIER_EMAIL: Field = 1; // zkJWT identity proof at claim
pub global TIER_INVOICE: Field = 2; // zkEmail invoice proof at deposit, zkJWT identity at claim

/// Proof slots within a tier. Which proof fills which slot is fixed by the escrow's code; the
/// registry only decides which circuit may fill it.
pub global ROLE_IDENTITY: Field = 0;
/// The interior-leaf circuit an invoice's chunks are proved by.
pub global ROLE_INVOICE: Field = 1;
/// Admits the payout provider's webhook-signing key, by `bridge_key_hash`. The proof at this slot
/// says a transfer exists to the IBAN the invoice printed and names the deposit address that funds
/// it, so the escrow can pin its recipient to that address. A rotated provider key is a separate
/// admission, not a silent substitution.
pub global ROLE_PAYOUT: Field = 2;
/// The final-leaf circuit, which is the one that finishes the body hash. A separate admission
/// because it is a separate circuit, and the escrow chooses between the leaf circuits by the claim's
/// own `kind`.
pub global ROLE_INVOICE_FINAL: Field = 3;
/// The base64-leaf circuit, which hashes a chunk and proves it holds no currency figure rather than
/// searching it for one. Its own admission because admitting it where `ROLE_INVOICE` belongs would
/// let a range that swept no offset stand in for one that swept every offset.
pub global ROLE_INVOICE_B64: Field = 4;
/// The attachment lanes of an invoice whose figures live in a PDF: one proof that a content stream
/// inflates to the bytes the page lane read, one per page that reads figures and an account out of
/// those bytes, and one that the font table and the page tree are the file's own.
pub global ROLE_INVOICE_INFLATE: Field = 5;
pub global ROLE_INVOICE_PAGE: Field = 6;
pub global ROLE_INVOICE_OBJECTS: Field = 7;
/// The page node, which folds a page's leaves pairwise in the browser so the escrow verifies a few
/// roots. A root is a leaf's proof or a node's, and the escrow admits both.
pub global ROLE_INVOICE_PAGE_NODE: Field = 8;

/// Note for a Paylink
/// - hash: the committed data (the email hash); direct paylinks use a fixed DIRECT_HASH
/// - sender_hash: so the initiator can reclaim in the appropriate time range
/// - data: packed amount and claim window
/// - refundable_until: end of the creator refund window, which opens at creation
/// - proof_registry/tier: which circuits this escrow accepts, looked up at proof time. Bearer
///   paylinks set the registry to zero and the tier to TIER_BEARER, and never consult either.
/// - oidc_key_registry: the identity oracle a tier carrying a zkJWT proof checks against. Held
///   here rather than behind the tier because a private call cannot read public state to learn
///   which contract to enqueue against.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct PaylinkNote {
    pub hash: Field,
    pub sender_hash: Field,
    pub data: Field,
    pub proof_registry: AztecAddress,
    pub refundable_until: Field,
    pub oidc_key_registry: AztecAddress,
    pub tier: Field,
    pub token_address: AztecAddress,
}

// =============================================
// PROOF TIER
// =============================================

/// Hold a proof's verification key to what `tier` admits at `role`. The caller has already verified
/// its proof against `vkey_hash`; this is what makes that key one the tier accepts rather than one
/// the prover chose. The enqueued view reverts the whole transaction, so an inadmissible key fails
/// the claim it was presented for.
pub fn assert_tier_admits(
    proof_registry: AztecAddress,
    tier: Field,
    role: Field,
    vkey_hash: Field,
    context: &mut PrivateContext,
) {
    PaylinkProofTierRegistry::at(proof_registry).assert_vkey(tier, role, vkey_hash).enqueue_view_incognito(
        context,
    );
}

/// The invoice-tier funding check: the key is admitted at `role`, the invoice's DKIM key is admitted
/// for its `d=`, and the escrow holds exactly the invoiced total in the settlement token's base
/// units. Replaces `assert_tier_admits` at deposit; the token's scale and the DKIM keys live in the
/// registry because a private call cannot read public state.
pub fn assert_invoice_funding(
    proof_registry: AztecAddress,
    tier: Field,
    role: Field,
    vkey_hash: Field,
    token_address: AztecAddress,
    amount: u128,
    invoice_minor: Field,
    dkim_key_hash: Field,
    context: &mut PrivateContext,
) {
    PaylinkProofTierRegistry::at(proof_registry)
        .assert_invoice_funding(tier, role, vkey_hash, token_address, amount, invoice_minor, dkim_key_hash)
        .enqueue_view_incognito(context);
}

/// Burn an invoice so it funds at most one escrow. Escrow addresses are counterfactual and one per
/// link, so a nullifier pushed inside an escrow silos to that escrow and constrains nothing; the
/// registry is the only state every escrow shares.
pub fn consume_invoice(
    proof_registry: AztecAddress,
    invoice_nullifier: Field,
    context: &mut PrivateContext,
) {
    PaylinkProofTierRegistry::at(proof_registry).consume_invoice(invoice_nullifier).enqueue(context);
}

// =============================================
// PACKING / UNPACKING
// =============================================

/// Packs a u128 amount and two u64 timestamps into a single Field element.
///
/// Memory layout (32 bytes total):
/// - Bytes 0-15:  amount (u128)
/// - Bytes 16-23: from_claimable (u64)
/// - Bytes 24-31: until_claimable (u64)
pub fn pack_data(amount: u128, from_claimable: u64, until_claimable: u64) -> Field {
    let amount_bytes: [u8; 32] = (amount as Field).to_be_bytes();
    let from_claimable_bytes: [u8; 32] = (from_claimable as Field).to_be_bytes();
    let until_claimable_bytes: [u8; 32] = (until_claimable as Field).to_be_bytes();

    let mut combined: [u8; 32] = [0; 32];

    for i in 0..16 {
        combined[i] = amount_bytes[16 + i];
    }
    for i in 0..8 {
        combined[16 + i] = from_claimable_bytes[24 + i];
    }
    for i in 0..8 {
        combined[24 + i] = until_claimable_bytes[24 + i];
    }

    pack_be_bytes_into_field::<32, 32>(combined)
}

pub fn pack_be_bytes_into_field<let NBytes: u32, let MAX_FIELD_SIZE: u32>(
    x: [u8; NBytes],
) -> Field {
    let mut result: Field = 0;
    for i in 0..MAX_FIELD_SIZE {
        result *= 256;
        result += x[i] as Field;
    }
    result
}

/// Unpacks a Field element back into (amount, from_claimable, until_claimable).
pub fn unpack_data(data_field: Field) -> (u128, u64, u64) {
    let bytes: [u8; 32] = data_field.to_be_bytes();

    let mut amount: u128 = 0;
    for i in 0..16 {
        amount = amount * 256 + (bytes[i] as u128);
    }

    let mut from_claimable: u64 = 0;
    for i in 0..8 {
        from_claimable = from_claimable * 256 + (bytes[16 + i] as u64);
    }

    let mut until_claimable: u64 = 0;
    for i in 0..8 {
        until_claimable = until_claimable * 256 + (bytes[24 + i] as u64);
    }

    (amount, from_claimable, until_claimable)
}

/// Deposit-time window invariants shared by every flavor. The refund window opens at creation and
/// may overlap the claim window but never outlive it; past `until_claimable` the expired refund
/// branch takes over.
pub fn assert_windows(from_claimable: u64, until_claimable: u64, refundable_until: u64) {
    assert(from_claimable < until_claimable, "until_claimable must exceed from_claimable");
    assert(refundable_until <= until_claimable, "refundable_until must not exceed until_claimable");
}

// =============================================
// TIME GATES (no public calls)
// =============================================

/// Enforces `from <= now <= until` from the tx's own anchor block: the anchor already lies at or
/// past `from` and inclusion comes later still; the tx expires at `until`, so an over-late tx is
/// never included. A too-early call fails here in simulation, a too-late one is refused at send.
pub fn enforce_window(from: u64, until: u64, context: &mut PrivateContext) {
    assert(context.get_anchor_block_header().timestamp() >= from, "window not open");
    context.set_expiration_timestamp(until);
}

/// True once the anchor block already lies past `until`; inclusion is later still.
pub fn is_past(until: u64, context: &PrivateContext) -> bool {
    context.get_anchor_block_header().timestamp() > until
}

// =============================================
// TRANSFER HELPER
// =============================================

/// Calls OxideToken::transfer. `meta` lands unparsed in the recipient's `Transfer` event.
pub fn transfer(
    from: AztecAddress,
    to: AztecAddress,
    amount: u128,
    token_address: AztecAddress,
    meta: [Field; TRANSFER_META_LEN],
    context: &mut PrivateContext,
) {
    debug_log_format(
        "[PAYLINK_TRANSFER] from={0} to={1}",
        [from.to_field(), to.to_field()],
    );
    debug_log_format(
        "[PAYLINK_TRANSFER] amount={0} token={1}",
        [amount as Field, token_address.to_field()],
    );
    debug_log_format("[PAYLINK_TRANSFER] nonce=0 (hardcoded)", []);
    OxideToken::at(token_address).transfer(from, to, amount, meta, 0).call(context);
    debug_log_format("[PAYLINK_TRANSFER] transfer call complete", []);
}

// =============================================
// CLAIM (shared across paylink flavors)
// =============================================

/// Shared claim logic. Reads note, enforces claim window, checks commitment hash, transfers tokens.
pub fn execute_claim(
    sender: AztecAddress,
    contract_address: AztecAddress,
    from_claimable_val: u64,
    until_claimable_val: u64,
    token_address: AztecAddress,
    amount_val: u128,
    meta: [Field; TRANSFER_META_LEN],
    context: &mut PrivateContext,
) {
    enforce_window(from_claimable_val, until_claimable_val, context);

    transfer(
        contract_address,
        sender,
        amount_val,
        token_address,
        meta,
        context,
    );
}

/// Shared L1 claim: enforces the claim window, then burns the escrow's note to `l1_recipient`
/// through the token's `withdraw`. The escrow is `from`, so no authwit is needed. Tips come out
/// of the L1 payout at the portal; the token rejects `tips > amount`.
pub fn execute_claim_to_l1(
    l1_recipient: EthAddress,
    processor_tip: u128,
    prover_tip: u128,
    contract_address: AztecAddress,
    from_claimable_val: u64,
    until_claimable_val: u64,
    token_address: AztecAddress,
    amount_val: u128,
    context: &mut PrivateContext,
) {
    enforce_window(from_claimable_val, until_claimable_val, context);
    // Neither the token nor the enclave bounds the recipient field; an over-wide value would burn
    // to an address L1 can never reconstruct.
    l1_recipient.validate();

    OxideToken::at(token_address)
        .withdraw(
            contract_address,
            l1_recipient,
            amount_val,
            processor_tip,
            prover_tip,
            [0; OxideToken::WITHDRAW_META_LEN],
            0,
        )
        .call(context);
}

pub fn get_note_and_unpack_data(
    context: &mut PrivateContext,
    commitment_hash: Field,
    storage_slot: Field,
) -> (PaylinkNote, u128, u64, u64) {
    let note = _get_note(context, storage_slot);
    assert(note.hash == commitment_hash, "Incorrect commitment to claim");
    let (amount_val, from_claimable_val, until_claimable_val) = unpack_data(note.data);
    (note, amount_val, from_claimable_val, until_claimable_val)
}
// =============================================
// REFUND (shared across paylink flavors)
// =============================================

/// Shared refund logic. Reads note, checks the sender binding, transfers tokens, then gates on
/// time from the anchor block: past `until_claimable` nothing more is needed; otherwise the tx
/// must land by `refundable_until` (the refund window opens at creation).
pub fn execute_refund(
    sender: AztecAddress,
    contract_address: AztecAddress,
    storage_slot: Field,
    meta: [Field; TRANSFER_META_LEN],
    context: &mut PrivateContext,
) {
    let sender_hash = Poseidon2::hash([sender.to_field()], 1);
    let note = _get_note(context, storage_slot);
    let (amount_val, _, until_claimable_val) = unpack_data(note.data);

    assert(sender_hash == note.sender_hash, "not the sender of the note");

    transfer(
        contract_address,
        sender,
        amount_val,
        note.token_address,
        meta,
        context,
    );

    if !is_past(until_claimable_val, context) {
        context.set_expiration_timestamp(note.refundable_until as u64);
    }
}

// =============================================
// NOTE GETTER
// =============================================

/// Reads the paylink note and pushes a nullifier to prevent replay.
/// A second call with the same storage_slot will fail due to duplicate nullifier.
pub fn _get_note(context: &mut PrivateContext, storage_slot: Field) -> PaylinkNote {
    let note = get_note(context, Option::none(), storage_slot).note;

    let nullifier = Poseidon2::hash([context.this_address().to_field(), storage_slot], 2);
    context.push_nullifier_unsafe(nullifier);

    note
}

// =============================================
// TESTS
// =============================================

#[test]
fn test_pack_unpack_timestamp_like_values() {
    let amount: u128 = 1000000000000000000;
    let from_claimable: u64 = 1704067200;
    let until_claimable: u64 = 1735689600;

    let packed = pack_data(amount, from_claimable, until_claimable);
    let (unpacked_amount, unpacked_from, unpacked_until) = unpack_data(packed);

    assert_eq(unpacked_amount, amount);
    assert_eq(unpacked_from, from_claimable);
    assert_eq(unpacked_until, until_claimable);
}

#[test(should_fail_with = "until_claimable must exceed from_claimable")]
fn test_assert_windows_rejects_empty_claim_window() {
    assert_windows(100, 100, 100);
}

#[test(should_fail_with = "refundable_until must not exceed until_claimable")]
fn test_assert_windows_rejects_refund_window_past_expiry() {
    assert_windows(0, 100, 101);
}

#[test]
fn test_assert_windows_accepts_overlapping_windows() {
    assert_windows(10, 100, 100);
}

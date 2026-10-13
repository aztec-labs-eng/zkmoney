use crate::{
    compute_signer_change_hash, RevocableSigners, SIGNER_OP_ADD, SIGNER_OP_REMOVE,
    SIGNER_REVOCATION_DELAY, signer_slot, SignerNote,
};

use aztec::{
    context::PrivateContext,
    note::{
        HintedNote, lifecycle::create_note, note_getter::view_note, note_interface::NoteHash,
        note_metadata::NoteMetadata, utils::compute_note_hash_for_nullification,
    },
    oracle::get_nullifier_membership_witness::get_low_nullifier_membership_witness,
    protocol::{
        address::AztecAddress, constants::NOTE_HASH_TREE_HEIGHT, hash::compute_siloed_nullifier,
        merkle_tree::MembershipWitness,
    },
    state_vars::StateVariable,
    test::helpers::test_environment::{PrivateContextOptions, TestEnvironment},
};
use std::test::OracleMock;

global STORAGE_SLOT: Field = 7;
global COMMITTED_KEY: Field = 0xc0;
global K1: Field = 0x1001;
global K2: Field = 0x1002;

// Shared with the SDK mirror of `compute_signer_change_hash`: (ADD, 0x1234) and (REMOVE, 0x1234).
global SIGNER_CHANGE_ADD_VECTOR: Field =
    0x179651857bf006ce08aafbbe80a41cfdcc17757734d65ffd38866f7cfd0d4022;
global SIGNER_CHANGE_REMOVE_VECTOR: Field =
    0x20d29f8b8378ae66adb671f54dcdd4ff1e0024647ef485a72197231c9315b89b;

unconstrained fn signers(context: &mut PrivateContext) -> RevocableSigners<&mut PrivateContext> {
    RevocableSigners::new(context, STORAGE_SLOT)
}

// The account is a light account so that it has keys: its signer notes are nullified with its own key.
unconstrained fn setup() -> (TestEnvironment, AztecAddress) {
    let mut env = TestEnvironment::new();
    let account = env.create_light_account();
    (env, account)
}

unconstrained fn add_signer(env: TestEnvironment, account: AztecAddress, key_commitment: Field) {
    let message = env.private_context_at(account, |context| signers(context).add(key_commitment));
    env.discover_note_at(account, message);
}

unconstrained fn remove_signer(env: TestEnvironment, account: AztecAddress, key_commitment: Field) {
    env.private_context_at(account, |context| signers(context).remove(key_commitment));
}

unconstrained fn note_hint(
    env: TestEnvironment,
    account: AztecAddress,
    owner: AztecAddress,
    storage_slot: Field,
) -> HintedNote<SignerNote> {
    env.utility_context_at(account, |_| view_note(Option::some(owner), storage_slot))
}

unconstrained fn signer_hint(
    env: TestEnvironment,
    account: AztecAddress,
    key_commitment: Field,
) -> HintedNote<SignerNote> {
    note_hint(
        env,
        account,
        account,
        signer_slot(STORAGE_SLOT, key_commitment),
    )
}

// A signer note written straight to a slot, the way `add` never does.
unconstrained fn plant_note(
    env: TestEnvironment,
    account: AztecAddress,
    owner: AztecAddress,
    storage_slot: Field,
    key_commitment: Field,
) -> HintedNote<SignerNote> {
    let message = env.private_context_at(account, |context| {
        create_note(context, owner, storage_slot, SignerNote { key_commitment })
    });
    env.discover_note_at(account, message);
    note_hint(env, account, owner, storage_slot)
}

unconstrained fn at_anchor(account: AztecAddress, block_number: u32) -> PrivateContextOptions {
    PrivateContextOptions::new().at_anchor_block_number(block_number).at_contract_address(account)
}

// K1 added, then removed. Returns the hint taken while K1 was active, the block that added it and the block that
// removed it. K1 is active at every anchor in [added_at, removed_at).
unconstrained fn setup_removed_signer() -> (TestEnvironment, AztecAddress, HintedNote<SignerNote>, u32, u32) {
    let (env, account) = setup();

    add_signer(env, account, K1);
    let added_at = env.last_block_number();
    let hint = signer_hint(env, account, K1);

    env.mine_block();

    remove_signer(env, account, K1);
    let removed_at = env.last_block_number();
    assert(added_at < removed_at - 1);

    (env, account, hint, added_at, removed_at)
}

// The nullifier `remove` puts in the tree for the hinted note.
unconstrained fn siloed_nullifier(
    context: &mut PrivateContext,
    hint: HintedNote<SignerNote>,
) -> Field {
    let inner_nullifier =
        hint.note.compute_nullifier(context, hint.owner, compute_note_hash_for_nullification(hint));
    compute_siloed_nullifier(hint.contract_address, inner_nullifier)
}

unconstrained fn assert_no_footprint(context: &mut PrivateContext) {
    let inputs = context.finish();
    assert_eq(inputs.nullifiers.length, 0);
    assert_eq(inputs.note_hashes.length, 0);
    assert_eq(inputs.private_logs.length, 0);
    assert_eq(inputs.note_hash_read_requests.length, 0);
    assert_eq(inputs.nullifier_read_requests.length, 0);
}

unconstrained fn assert_expiration_capped(context: &mut PrivateContext) {
    assert_eq(
        context.finish().expiration_timestamp,
        context.get_anchor_block_header().timestamp() + SIGNER_REVOCATION_DELAY,
    );
}

unconstrained fn assert_expiration_not_capped(context: &mut PrivateContext) {
    assert(
        context.finish().expiration_timestamp
            > context.get_anchor_block_header().timestamp() + SIGNER_REVOCATION_DELAY,
    );
}

//--------------------------- dishonest client ---------------------------

#[test(should_fail_with = "Cannot prove nullifier non-inclusion")]
unconstrained fn stale_hint_fails_once_removal_is_mined() {
    let (env, account, hint, _, removed_at) = setup_removed_signer();
    assert_eq(env.last_block_number(), removed_at);

    // The node has no non-inclusion witness to give.
    env.private_context_at(account, |context| signers(context).assert_active_with_hint(K1, hint));
}

#[test]
unconstrained fn stale_hint_passes_at_anchors_before_removal() {
    let (env, account, hint, added_at, removed_at) = setup_removed_signer();

    env.private_context_opts(at_anchor(account, added_at), |context| {
        signers(context).assert_active_with_hint(K1, hint)
    });
    env.private_context_opts(at_anchor(account, removed_at - 1), |context| {
        signers(context).assert_active_with_hint(K1, hint)
    });
}

// Control for the test below: the mocked answer reaches the check intact, and the check accepts it at its own anchor.
#[test]
unconstrained fn stale_low_nullifier_witness_passes_at_its_own_anchor() {
    let (env, account, hint, _, removed_at) = setup_removed_signer();
    let stale_witness = env.private_context_opts(at_anchor(account, removed_at - 1), |context| {
        get_low_nullifier_membership_witness(
            context.get_anchor_block_header(),
            siloed_nullifier(context, hint),
        )
    });

    let mock =
        OracleMock::mock("aztec_utl_getLowNullifierMembershipWitness").returns(stale_witness);
    env.private_context_opts(at_anchor(account, removed_at - 1), |context| {
        signers(context).assert_active_with_hint(K1, hint)
    });
    assert_eq(mock.times_called(), 1);
}

#[test(should_fail_with = "Could not prove low nullifier inclusion")]
unconstrained fn stale_low_nullifier_witness_fails_once_removal_is_mined() {
    let (env, account, hint, _, removed_at) = setup_removed_signer();
    let stale_witness = env.private_context_opts(at_anchor(account, removed_at - 1), |context| {
        get_low_nullifier_membership_witness(
            context.get_anchor_block_header(),
            siloed_nullifier(context, hint),
        )
    });

    // A dishonest client answers the non-nullification check with the witness from before the removal.
    let _ = OracleMock::mock("aztec_utl_getLowNullifierMembershipWitness").returns(stale_witness);
    env.private_context_at(account, |context| signers(context).assert_active_with_hint(K1, hint));
}

#[test(should_fail_with = "invalid low leaf for the given nullifier")]
unconstrained fn leaf_below_the_removal_fails_as_low_nullifier_witness() {
    let (env, account, hint, _, removed_at) = setup_removed_signer();
    let leaf_below = env.private_context_opts(at_anchor(account, removed_at), |context| {
        let nullifier = siloed_nullifier(context, hint);
        let (leaf, witness) =
            get_low_nullifier_membership_witness(context.get_anchor_block_header(), nullifier - 1);
        assert_eq(leaf.next_nullifier, nullifier);
        (leaf, witness)
    });

    // A dishonest client answers with a leaf that is in the anchor's tree: the one that now points at the removal.
    let _ = OracleMock::mock("aztec_utl_getLowNullifierMembershipWitness").returns(leaf_below);
    env.private_context_opts(at_anchor(account, removed_at), |context| {
        signers(context).assert_active_with_hint(K1, hint)
    });
}

#[test(should_fail_with = "Proving note inclusion failed")]
unconstrained fn invented_signer_note_fails_on_inclusion() {
    let (env, account) = setup();
    let hint = HintedNote {
        note: SignerNote { key_commitment: K1 },
        contract_address: account,
        owner: account,
        randomness: 1,
        storage_slot: signer_slot(STORAGE_SLOT, K1),
        metadata: NoteMetadata::from_raw_data(false, 1),
    };

    // A dishonest client answers the existence check instead of reporting the note missing.
    let _ = OracleMock::mock("aztec_utl_getNoteHashMembershipWitness").returns(
        MembershipWitness { leaf_index: 0, sibling_path: [0; NOTE_HASH_TREE_HEIGHT] },
    );
    env.private_context_at(account, |context| signers(context).assert_active_with_hint(K1, hint));
}

//--------------------------- active signers ---------------------------

#[test]
unconstrained fn added_signer_is_active() {
    let (env, account) = setup();
    add_signer(env, account, K1);

    env.private_context_at(account, |context| signers(context).assert_active(K1));
}

#[test]
unconstrained fn added_signer_is_authorized() {
    let (env, account) = setup();
    add_signer(env, account, K1);

    env.private_context_at(account, |context| signers(context).assert_authorized(K1, COMMITTED_KEY));
}

#[test]
unconstrained fn committed_key_is_authorized_without_any_note() {
    let (env, account) = setup();

    env.private_context_at(account, |context| {
        signers(context).assert_authorized(COMMITTED_KEY, COMMITTED_KEY)
    });
}

#[test]
unconstrained fn removal_leaves_the_committed_key_and_other_signers_usable() {
    let (env, account) = setup();
    add_signer(env, account, K1);
    add_signer(env, account, K2);
    remove_signer(env, account, K1);

    env.private_context_at(account, |context| {
        signers(context).assert_authorized(COMMITTED_KEY, COMMITTED_KEY);
        signers(context).assert_active(K2);
    });
}

//--------------------------- keys that are not active ---------------------------

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn removed_signer_is_not_active() {
    let (env, account, _, _, _) = setup_removed_signer();

    env.private_context_at(account, |context| signers(context).assert_active(K1));
}

#[test(should_fail_with = "Failed to get a note")]
unconstrained fn unknown_key_is_not_authorized() {
    let (env, account) = setup();

    env.private_context_at(account, |context| signers(context).assert_authorized(K1, COMMITTED_KEY));
}

#[test(should_fail_with = "not found in the note hash tree at block")]
unconstrained fn hint_fails_at_an_anchor_before_the_add() {
    let (env, account) = setup();
    add_signer(env, account, K1);
    let added_at = env.last_block_number();
    let hint = signer_hint(env, account, K1);

    env.private_context_opts(at_anchor(account, added_at - 1), |context| {
        signers(context).assert_active_with_hint(K1, hint)
    });
}

#[test(should_fail_with = "Note is not in stage SETTLED")]
unconstrained fn hint_for_a_note_of_the_same_transaction_fails() {
    let (env, account) = setup();

    env.private_context_at(account, |context| {
        let new_note = signers(context).add(K1).get_new_note();
        let hint = HintedNote {
            note: new_note.note,
            contract_address: account,
            owner: new_note.owner,
            randomness: new_note.randomness,
            storage_slot: new_note.storage_slot,
            metadata: NoteMetadata::from_raw_data(true, 0),
        };
        signers(context).assert_active_with_hint(K1, hint);
    });
}

#[test(should_fail_with = "Note is not in stage SETTLED")]
unconstrained fn signer_added_in_the_same_transaction_is_not_active() {
    let (env, account) = setup();

    env.private_context_at(account, |context| {
        let _ = signers(context).add(K1);
        signers(context).assert_active(K1);
    });
}

//--------------------------- the three assertions on the hint ---------------------------

#[test(should_fail_with = "signer note slot mismatch")]
unconstrained fn note_of_another_signer_fails_on_the_slot() {
    let (env, account) = setup();
    add_signer(env, account, K1);
    add_signer(env, account, K2);
    let hint = signer_hint(env, account, K2);

    env.private_context_at(account, |context| signers(context).assert_active_with_hint(K1, hint));
}

#[test(should_fail_with = "signer note slot mismatch")]
unconstrained fn same_note_in_another_slot_fails_on_the_slot() {
    let (env, account) = setup();
    let hint = plant_note(env, account, account, STORAGE_SLOT + 1, K1);

    env.private_context_at(account, |context| signers(context).assert_active_with_hint(K1, hint));
}

#[test(should_fail_with = "signer note owner mismatch")]
unconstrained fn note_owned_by_another_account_fails_on_the_owner() {
    let mut env = TestEnvironment::new();
    let account = env.create_light_account();
    let other = env.create_light_account();
    let hint = plant_note(env, account, other, signer_slot(STORAGE_SLOT, K1), K1);

    env.private_context_at(account, |context| signers(context).assert_active_with_hint(K1, hint));
}

#[test(should_fail_with = "signer note key mismatch")]
unconstrained fn note_for_another_key_fails_on_the_key() {
    let (env, account) = setup();
    let hint = plant_note(env, account, account, signer_slot(STORAGE_SLOT, K1), K2);

    env.private_context_at(account, |context| signers(context).assert_active_with_hint(K1, hint));
}

//--------------------------- expiration cap and footprint ---------------------------

#[test]
unconstrained fn committed_key_caps_expiration() {
    let (env, account) = setup();

    env.private_context_at(account, |context| {
        assert_expiration_not_capped(context);
        signers(context).assert_authorized(COMMITTED_KEY, COMMITTED_KEY);
        assert_expiration_capped(context);
    });
}

#[test]
unconstrained fn added_signer_caps_expiration() {
    let (env, account) = setup();
    add_signer(env, account, K1);

    env.private_context_at(account, |context| {
        assert_expiration_not_capped(context);
        signers(context).assert_authorized(K1, COMMITTED_KEY);
        assert_expiration_capped(context);
    });
}

#[test]
unconstrained fn expiration_follows_the_anchor_not_the_latest_block() {
    let (env, account) = setup();
    add_signer(env, account, K1);
    let anchor = env.last_block_number();
    let anchor_timestamp = env.last_block_timestamp();

    env.mine_block_at(anchor_timestamp + SIGNER_REVOCATION_DELAY + 1);

    let expiration = env.private_context_opts(at_anchor(account, anchor), |context| {
        signers(context).assert_authorized(K1, COMMITTED_KEY);
        context.finish().expiration_timestamp
    });
    assert_eq(expiration, anchor_timestamp + SIGNER_REVOCATION_DELAY);
    assert(expiration < env.last_block_timestamp());
}

#[test]
unconstrained fn committed_key_leaves_no_footprint() {
    let (env, account) = setup();

    env.private_context_at(account, |context| {
        signers(context).assert_authorized(COMMITTED_KEY, COMMITTED_KEY);
        assert_no_footprint(context);
        assert_eq(context.finish().key_validation_requests_and_separators.length, 0);
    });
}

#[test]
unconstrained fn added_signer_leaves_no_footprint() {
    let (env, account) = setup();
    add_signer(env, account, K1);

    env.private_context_at(account, |context| {
        signers(context).assert_authorized(K1, COMMITTED_KEY);
        assert_no_footprint(context);
        // The kernel is asked to check the account's nullifier key. Nothing else leaves the function.
        assert_eq(context.finish().key_validation_requests_and_separators.length, 1);
    });
}

//--------------------------- adding ---------------------------

#[test(should_fail_with = "Duplicate")]
unconstrained fn adding_a_signer_twice_in_one_transaction_fails() {
    let (env, account) = setup();

    env.private_context_at(account, |context| {
        let _ = signers(context).add(K1);
        let _ = signers(context).add(K1);
    });
}

#[test(should_fail_with = "already present")]
unconstrained fn adding_a_signer_twice_fails() {
    let (env, account) = setup();
    add_signer(env, account, K1);

    add_signer(env, account, K1);
}

#[test(should_fail_with = "already present")]
unconstrained fn removed_signer_cannot_be_added_again() {
    let (env, account, _, _, _) = setup_removed_signer();

    add_signer(env, account, K1);
}

#[test(should_fail_with = "Storage slot 0 not allowed")]
unconstrained fn storage_slot_zero_is_rejected() {
    let (env, account) = setup();

    env.private_context_at(account, |context| {
        let _: RevocableSigners<&mut PrivateContext> = RevocableSigners::new(context, 0);
    });
}

//--------------------------- signer change hash ---------------------------

#[test]
fn signer_change_hash_vectors() {
    assert_eq(compute_signer_change_hash(SIGNER_OP_ADD, 0x1234), SIGNER_CHANGE_ADD_VECTOR);
    assert_eq(compute_signer_change_hash(SIGNER_OP_REMOVE, 0x1234), SIGNER_CHANGE_REMOVE_VECTOR);
}

#[test]
fn signer_change_hash_differs_by_operation() {
    assert(
        compute_signer_change_hash(SIGNER_OP_ADD, K1)
            != compute_signer_change_hash(SIGNER_OP_REMOVE, K1),
    );
}

#[test]
fn signer_change_hash_differs_by_key() {
    assert(
        compute_signer_change_hash(SIGNER_OP_ADD, K1)
            != compute_signer_change_hash(SIGNER_OP_ADD, K2),
    );
}

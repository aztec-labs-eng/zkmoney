use crate::{
    edit::{decode_edit_message, Edit, encode_edit_message, MAX_REVISION, VALUE_LEN},
    entries::{build_flush_batch, Entry, MAX_FLUSH, PAGE_LEN, read_entry, stage_edit},
    store::find_newest_edit,
    sync::handle_edit_message,
};
use crate::Journal;
use aztec::{
    messages::{encoding::decode_message, processing::ResolvedTx},
    protocol::address::AztecAddress,
    test::helpers::test_environment::TestEnvironment,
};

global CONTACT: u16 = 1;
global LABEL: u16 = 2;
global ID: Field = 7;
global OTHER_ID: Field = 8;
global SYNCED_BLOCK: u32 = 10;
global TX_HASH: Field = 100;
global MAX_KIND: u16 = 0xffff;
global MAX_ANCHOR_BLOCK: u32 = 0xffffffff;

#[test]
unconstrained fn a_flushed_edit_is_no_longer_unsynced() {
    let (env, address, owner) = setup();
    let journal = Journal::at(address);

    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(11)));
    assert_eq(env.execute_utility([owner], journal.count_unsynced(owner)), 1);
    assert_eq(
        env.execute_utility([owner], journal.get(owner, CONTACT, ID)),
        Option::some(make_value(11)),
    );

    env.call_private(owner, journal.flush(owner));
    assert_eq(env.execute_utility([owner], journal.count_unsynced(owner)), 0);

    env.call_private(owner, journal.flush(owner));
    assert_eq(
        env.execute_utility([owner], journal.get(owner, CONTACT, ID)),
        Option::some(make_value(11)),
    );
}

#[test]
unconstrained fn a_flush_leaves_the_edits_past_max_flush_staged() {
    let (env, address, owner) = setup();
    let journal = Journal::at(address);

    for i in 0..MAX_FLUSH + 1 {
        env.execute_utility([owner], journal.set(owner, CONTACT, i as Field, make_value(11)));
    }
    assert_eq(env.execute_utility([owner], journal.count_unsynced(owner)), MAX_FLUSH + 1);

    env.call_private(owner, journal.flush(owner));
    assert_eq(env.execute_utility([owner], journal.count_unsynced(owner)), 1);

    env.call_private(owner, journal.flush(owner));
    assert_eq(env.execute_utility([owner], journal.count_unsynced(owner)), 0);
}

#[test]
unconstrained fn the_newest_edit_is_the_entry() {
    let (env, address, owner) = setup();
    let journal = Journal::at(address);

    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(11)));
    env.call_private(owner, journal.flush(owner));
    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(12)));
    env.call_private(owner, journal.flush(owner));

    assert_eq(
        env.execute_utility([owner], journal.get(owner, CONTACT, ID)),
        Option::some(make_value(12)),
    );

    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(11)));
    assert_eq(env.execute_utility([owner], journal.count_unsynced(owner)), 1);
    assert_eq(
        env.execute_utility([owner], journal.get(owner, CONTACT, ID)),
        Option::some(make_value(11)),
    );
}

#[test]
unconstrained fn a_later_staged_edit_replaces_the_staged_one() {
    let (env, address, owner) = setup();
    let journal = Journal::at(address);

    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(11)));
    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(12)));
    assert_eq(env.execute_utility([owner], journal.count_unsynced(owner)), 1);
    env.call_private(owner, journal.flush(owner));

    assert_eq(
        env.execute_utility([owner], journal.get(owner, CONTACT, ID)),
        Option::some(make_value(12)),
    );
}

#[test]
unconstrained fn a_delete_removes_the_entry_until_it_is_set_again() {
    let (env, address, owner) = setup();
    let journal = Journal::at(address);

    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(11)));
    env.call_private(owner, journal.flush(owner));

    env.execute_utility([owner], journal.delete(owner, CONTACT, ID));
    assert_eq(env.execute_utility([owner], journal.get(owner, CONTACT, ID)), Option::none());
    assert_eq(env.execute_utility([owner], journal.get_page(owner, CONTACT, 0)).total_count, 0);

    env.call_private(owner, journal.flush(owner));
    assert_eq(env.execute_utility([owner], journal.get(owner, CONTACT, ID)), Option::none());
    assert_eq(env.execute_utility([owner], journal.get_page(owner, CONTACT, 0)).total_count, 0);

    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(13)));
    env.call_private(owner, journal.flush(owner));
    assert_eq(
        env.execute_utility([owner], journal.get(owner, CONTACT, ID)),
        Option::some(make_value(13)),
    );
}

#[test]
unconstrained fn get_page_lists_one_kind_staged_and_flushed() {
    let (env, address, owner) = setup();
    let journal = Journal::at(address);

    env.execute_utility([owner], journal.set(owner, CONTACT, OTHER_ID, make_value(12)));
    env.execute_utility([owner], journal.set(owner, LABEL, ID, make_value(99)));
    env.call_private(owner, journal.flush(owner));
    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(11)));

    let contacts = env.execute_utility([owner], journal.get_page(owner, CONTACT, 0));
    assert_eq(contacts.total_count, 2);
    assert(contacts.items.any(|entry| entry == Entry { id: ID, value: make_value(11) }));
    assert(contacts.items.any(|entry| entry == Entry { id: OTHER_ID, value: make_value(12) }));
}

#[test]
unconstrained fn get_page_continues_at_an_offset_and_skips_deleted_entries() {
    let (env, address, owner) = setup();
    let journal = Journal::at(address);

    for i in 0..PAGE_LEN + 3 {
        let id = i as Field;
        env.execute_utility([owner], journal.set(owner, CONTACT, id, make_value(id)));
    }
    env.call_private(owner, journal.flush(owner));
    env.execute_utility([owner], journal.delete(owner, CONTACT, 0));

    let first = env.execute_utility([owner], journal.get_page(owner, CONTACT, 0));
    assert_eq(first.total_count, PAGE_LEN + 2);
    assert_eq(first.items.len(), PAGE_LEN);

    let second = env.execute_utility([owner], journal.get_page(owner, CONTACT, PAGE_LEN));
    assert_eq(second.items.len(), 2);
    for i in 0..second.items.len() {
        let id = second.items.get(i).id;
        assert(id != 0);
        assert(!first.items.any(|entry| entry.id == id));
    }

    let past_the_end =
        env.execute_utility([owner], journal.get_page(owner, CONTACT, first.total_count + 1));
    assert_eq(past_the_end.total_count, first.total_count);
    assert_eq(past_the_end.items.len(), 0);
}

#[test]
unconstrained fn an_account_reads_only_its_own_entries() {
    let (mut env, address, owner) = setup();
    let journal = Journal::at(address);
    let other = env.create_light_account();

    env.execute_utility([owner], journal.set(owner, CONTACT, ID, make_value(11)));
    env.call_private(owner, journal.flush(owner));

    assert_eq(env.execute_utility([other], journal.get(other, CONTACT, ID)), Option::none());
    assert_eq(env.execute_utility([other], journal.get_page(other, CONTACT, 0)).total_count, 0);
    assert_eq(env.execute_utility([other], journal.count_unsynced(other)), 0);
}

#[test]
unconstrained fn the_higher_anchor_block_wins_in_either_sync_order() {
    let (mut env, address, owner) = setup();
    let other = env.create_light_account();

    env.utility_context_at(address, |_| {
        let mut earlier = make_edit(1, Option::some(make_value(11)));
        earlier.revision = MAX_REVISION;
        let later = make_edit(2, Option::some(make_value(12)));

        deliver(address, owner, earlier);
        deliver(address, owner, later);
        deliver(address, other, later);
        deliver(address, other, earlier);

        assert_eq(read_entry(address, owner, CONTACT, ID), Option::some(make_value(12)));
        assert_eq(read_entry(address, other, CONTACT, ID), Option::some(make_value(12)));
    });
}

#[test]
unconstrained fn the_higher_revision_wins_for_one_anchor_block() {
    let (env, address, owner) = setup();

    env.utility_context_at(address, |_| {
        let mut revised = make_edit(1, Option::some(make_value(12)));
        revised.revision = 1;
        deliver(address, owner, revised);
        deliver(address, owner, make_edit(1, Option::some(make_value(11))));
        assert_eq(read_entry(address, owner, CONTACT, ID), Option::some(make_value(12)));
    });
}

#[test]
unconstrained fn an_edit_that_replaces_one_staged_at_its_block_takes_the_next_revision() {
    let (env, address, owner) = setup();

    env.utility_context_at(address, |_| {
        stage_edit(address, owner, CONTACT, ID, Option::some(make_value(11)), 5);
        stage_edit(address, owner, CONTACT, ID, Option::some(make_value(12)), 5);
        let staged = find_newest_edit(address, owner, CONTACT, ID).unwrap().edit;
        assert_eq(staged.anchor_block, 5);
        assert_eq(staged.revision, 1);

        stage_edit(address, owner, CONTACT, ID, Option::some(make_value(13)), 6);
        let staged = find_newest_edit(address, owner, CONTACT, ID).unwrap().edit;
        assert_eq(staged.anchor_block, 6);
        assert_eq(staged.revision, 0);
    });
}

#[test]
unconstrained fn two_edits_of_one_rank_have_the_same_winner_in_either_order() {
    let (mut env, address, owner) = setup();
    let other = env.create_light_account();

    env.utility_context_at(address, |_| {
        deliver(address, owner, make_edit(1, Option::some(make_value(11))));
        deliver(address, owner, make_edit(1, Option::some(make_value(12))));
        deliver(address, other, make_edit(1, Option::some(make_value(12))));
        deliver(address, other, make_edit(1, Option::some(make_value(11))));

        let winner = read_entry(address, owner, CONTACT, ID);
        assert(winner.is_some());
        assert_eq(read_entry(address, other, CONTACT, ID), winner);
    });
}

#[test]
unconstrained fn an_edit_with_the_largest_fields_survives_its_message() {
    for value in [Option::some(make_value(11)), Option::none()] {
        let edit = Edit {
            kind: MAX_KIND,
            id: ID,
            anchor_block: MAX_ANCHOR_BLOCK,
            revision: MAX_REVISION,
            value,
        };
        let (_, msg_metadata, msg_content) =
            decode_message(BoundedVec::from_array(encode_edit_message(edit))).unwrap();
        assert_eq(decode_edit_message(msg_metadata, msg_content), Option::some(edit));
    }
}

#[test]
unconstrained fn a_message_of_another_length_is_dropped() {
    let (env, address, owner) = setup();

    env.utility_context_at(address, |_| {
        let (msg_type_id, msg_metadata, _) = decode_message(BoundedVec::from_array(
            encode_edit_message(make_edit(1, Option::some(make_value(11)))),
        ))
            .unwrap();
        handle_edit_message(
            address,
            msg_type_id,
            msg_metadata,
            BoundedVec::from_array([ID]),
            make_tx(),
            owner,
        );
        assert_eq(read_entry(address, owner, CONTACT, ID), Option::none());
    });
}

#[test]
unconstrained fn a_message_of_another_type_is_dropped() {
    let (env, address, owner) = setup();

    env.utility_context_at(address, |_| {
        let (msg_type_id, msg_metadata, msg_content) = decode_message(BoundedVec::from_array(
            encode_edit_message(make_edit(1, Option::some(make_value(11)))),
        ))
            .unwrap();
        handle_edit_message(
            address,
            msg_type_id + 1,
            msg_metadata,
            msg_content,
            make_tx(),
            owner,
        );
        assert_eq(read_entry(address, owner, CONTACT, ID), Option::none());
    });
}

#[test]
unconstrained fn a_staged_edit_gives_way_to_an_edit_staged_later_that_is_synced() {
    let (env, address, owner) = setup();

    env.utility_context_at(address, |_| {
        stage_edit(address, owner, CONTACT, ID, Option::some(make_value(11)), 5);
        deliver(address, owner, make_edit(9, Option::some(make_value(12))));

        assert_eq(read_entry(address, owner, CONTACT, ID), Option::some(make_value(12)));
        assert_eq(build_flush_batch(address, owner).len(), 0);
    });
}

#[test]
unconstrained fn a_staged_edit_outlives_an_edit_staged_earlier_that_is_synced() {
    let (env, address, owner) = setup();

    env.utility_context_at(address, |_| {
        stage_edit(address, owner, CONTACT, ID, Option::some(make_value(11)), 5);
        deliver(address, owner, make_edit(3, Option::some(make_value(12))));

        assert_eq(read_entry(address, owner, CONTACT, ID), Option::some(make_value(11)));
        assert_eq(build_flush_batch(address, owner).len(), 1);
    });
}

#[test]
unconstrained fn an_edit_staged_at_an_earlier_block_than_a_synced_edit_still_wins() {
    let (env, address, owner) = setup();

    env.utility_context_at(address, |_| {
        deliver(address, owner, make_edit(9, Option::some(make_value(12))));
        stage_edit(address, owner, CONTACT, ID, Option::some(make_value(11)), 5);

        assert_eq(read_entry(address, owner, CONTACT, ID), Option::some(make_value(11)));
        assert_eq(build_flush_batch(address, owner).len(), 1);
    });
}

unconstrained fn setup() -> (TestEnvironment, AztecAddress, AztecAddress) {
    let mut env = TestEnvironment::new();
    let owner = env.create_light_account();
    let address = env.deploy("Journal").without_initializer();
    (env, address, owner)
}

fn make_value(first: Field) -> [Field; VALUE_LEN] {
    let mut value = [0; VALUE_LEN];
    for i in 0..VALUE_LEN {
        value[i] = first + i as Field;
    }
    value
}

fn make_edit(anchor_block: u32, value: Option<[Field; VALUE_LEN]>) -> Edit {
    Edit { kind: CONTACT, id: ID, anchor_block, revision: 0, value }
}

/// Hands the sync handler `edit` as a synced log.
unconstrained fn deliver(address: AztecAddress, owner: AztecAddress, edit: Edit) {
    let (msg_type_id, msg_metadata, msg_content) =
        decode_message(BoundedVec::from_array(encode_edit_message(edit))).unwrap();
    handle_edit_message(
        address,
        msg_type_id,
        msg_metadata,
        msg_content,
        make_tx(),
        owner,
    );
}

fn make_tx() -> ResolvedTx {
    ResolvedTx {
        tx_hash: TX_HASH,
        unique_note_hashes_in_tx: BoundedVec::new(),
        first_nullifier_in_tx: 0,
        block_number: SYNCED_BLOCK,
        block_hash: SYNCED_BLOCK as Field,
    }
}

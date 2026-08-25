use aztec::macros::aztec;

/// Shared-pot paylink escrow. A fixed member set contributes arbitrary amounts, any number
/// of times; the pot pays out ONCE, when `threshold` members have signed identical payout
/// amounts that sum to the exact pot total. Payout shares are minted as notes and pulled by
/// each member in their own tx (a 10-way fan-out of token transfers does not fit one call).
/// After `expires_at`, members reclaim their own contributions instead.
#[aztec]
pub contract PaylinkSplit {
    use aztec::{
        macros::{functions::{authorize_once, external}, storage::storage},
        messages::delivery::MessageDelivery,
        note::{
            ConfirmedNote,
            lifecycle::destroy_note,
            note_getter::get_note as get_raw_note,
            note_getter_options::NoteGetterOptions,
            note_interface::NoteProperties,
            note_viewer_options::NoteViewerOptions,
        },
        protocol::{address::AztecAddress, traits::ToField},
        state_vars::{Owned, PrivateSet, SinglePrivateImmutable, SinglePrivateMutable, StateVariable},
        utils::comparison::Comparator,
    };

    use aztec::macros::functions::initialization_utils::{
        assert_is_initialized_private, assert_is_initialized_utility,
        mark_as_initialized_from_private_initializer,
    };

    use aztec::public_checks::privately_check_timestamp;
    use oxide_token_contract::OxideToken;
    use paylink_note::transfer;
    use poseidon::poseidon2::Poseidon2;
    use split_link_note::{
        APPROVAL_NULLIFIER_SEP, ApprovalNote, checked_member_index, compute_members_hash,
        compute_proposal_hash, ContributionNote, MAX_MEMBERS, pack_config_data, PayoutNote,
        PotNote, SETTLE_NULLIFIER_SEP, SplitConfigNote, unpack_config_data,
    };

    /// Contribution notes popped per refund tx; a member with more calls refund again.
    global REFUND_BATCH: u32 = 8;

    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<SplitConfigNote, Context>,
        pot: SinglePrivateMutable<PotNote, Context>,
        contributions: Owned<PrivateSet<ContributionNote, Context>, Context>,
        approvals: Owned<PrivateSet<ApprovalNote, Context>, Context>,
        payouts: Owned<PrivateSet<PayoutNote, Context>, Context>,
    }

    // =============================================
    // SETUP
    // =============================================

    /// Initializerless init (initHash = 0): the escrow address is a pure function of the link's
    /// key material, so the member set binds via the config note, not the address. The creator's
    /// own seed contribution is a separate follow-up `fund` tx.
    #[external("private")]
    fn setup(
        members: [AztecAddress; MAX_MEMBERS],
        member_count: u32,
        threshold: u32,
        expires_at: u64,
        token_address: AztecAddress,
    ) {
        assert((member_count >= 2) & (member_count <= MAX_MEMBERS), "bad member count");
        assert((threshold >= 1) & (threshold <= member_count), "bad threshold");
        assert(!token_address.is_zero(), "token required");
        assert(expires_at > 0, "expiry required");
        for i in 0..MAX_MEMBERS {
            if i < member_count {
                assert(!members[i].is_zero(), "zero member");
            } else {
                assert(members[i].is_zero(), "padding must be zero");
            }
            for j in 0..MAX_MEMBERS {
                if (j > i) & (j < member_count) {
                    assert(members[i] != members[j], "duplicate member");
                }
            }
        }

        let config = SplitConfigNote {
            members_hash: compute_members_hash(members),
            data: pack_config_data(threshold, member_count, expires_at),
            token_address,
        };
        // Escrow-tagged constrained delivery, so anyone holding the link discovers the notes
        // without registering any member as a PXE sender. Same for every note this contract emits.
        self.storage.config.initialize(config).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );
        self.storage.pot.initialize(PotNote { total: 0 }, self.address).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        mark_as_initialized_from_private_initializer(self.context, false);
    }

    // =============================================
    // FUND
    // =============================================

    /// Any member adds any amount, any number of times. The pot-note replace is the
    /// serialization point: two concurrent contributions race on its nullifier and the loser
    /// retries. Pure private — no public checks, so contributions stay cheap.
    #[authorize_once("funder", "authwit_nonce")]
    #[external("private")]
    fn fund(
        members: [AztecAddress; MAX_MEMBERS],
        funder: AztecAddress,
        amount: u128,
        authwit_nonce: Field,
        transfer_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        assert(amount > 0, "amount required");
        let config = self.storage.config.get_note();
        let (_, member_count, _) = unpack_config_data(config.data);
        let idx = checked_member_index(config, members, funder, member_count);

        self.storage.pot.replace(|p| PotNote { total: p.total + amount }, self.address).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );
        self.storage
            .contributions
            .at(self.address)
            .insert(ContributionNote { member_index: idx as Field, amount })
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));

        // `transfer_nonce` is separate from `authwit_nonce` because the latter must be zero when a
        // member calls fund from their own account, while the pull's authwit hash must still vary —
        // the same (funder, amount) repeated with a fixed nonce would re-emit the consumed-authwit
        // nullifier and collide.
        OxideToken::at(config.token_address)
            .transfer(
                funder,
                self.address,
                amount,
                [0; OxideToken::TRANSFER_META_LEN],
                transfer_nonce,
            )
            .call(self.context);
    }

    // =============================================
    // APPROVE / DISTRIBUTE
    // =============================================

    /// Signs one payout proposal. The nullifier is per (member, proposal), so a member can sign
    /// a different proposal after the pot moves, but can never double-count the same one.
    #[authorize_once("approver", "authwit_nonce")]
    #[external("private")]
    fn approve(
        members: [AztecAddress; MAX_MEMBERS],
        approver: AztecAddress,
        amounts: [u128; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let (_, member_count, _) = unpack_config_data(config.data);
        let idx = checked_member_index(config, members, approver, member_count);
        for i in 0..MAX_MEMBERS {
            if i >= member_count {
                assert(amounts[i] == 0, "padding amount");
            }
        }

        let proposal_hash = compute_proposal_hash(amounts);
        let nullifier = Poseidon2::hash(
            [APPROVAL_NULLIFIER_SEP, self.address.to_field(), idx as Field, proposal_hash],
            4,
        );
        self.context.push_nullifier_unsafe(nullifier);

        self.storage
            .approvals
            .at(self.address)
            .insert(ApprovalNote { member_index: idx as Field, proposal_hash })
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
    }

    /// Executes the payout: pops `threshold` matching approvals from distinct members, consumes
    /// the pot note terminally (the guard against a second payout and against post-payout
    /// refunds), and mints one PayoutNote per member for them to pull via `claim_payout`.
    /// The executor's own signature must already be in the set — the last signer sends `approve`
    /// first and `distribute` once it has mined.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn distribute(
        members: [AztecAddress; MAX_MEMBERS],
        executor: AztecAddress,
        amounts: [u128; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let (threshold, member_count, expires_at) = unpack_config_data(config.data);
        let _ = checked_member_index(config, members, executor, member_count);
        for i in 0..MAX_MEMBERS {
            if i >= member_count {
                assert(amounts[i] == 0, "padding amount");
            }
        }

        let proposal_hash = compute_proposal_hash(amounts);
        let options = NoteGetterOptions::new()
            .select(ApprovalNote::properties().proposal_hash, Comparator.EQ, proposal_hash)
            .set_limit(MAX_MEMBERS);
        let signatures = self.storage.approvals.at(self.address).pop_notes(options);
        assert(signatures.len() >= threshold, "not enough signatures");
        for i in 0..MAX_MEMBERS {
            if i < signatures.len() {
                let a = signatures.get_unchecked(i);
                assert((a.member_index as u32) < member_count, "bad signer index");
                for j in 0..MAX_MEMBERS {
                    if (j > i) & (j < signatures.len()) {
                        assert(
                            a.member_index != signatures.get_unchecked(j).member_index,
                            "duplicate signer",
                        );
                    }
                }
            }
        }

        // Terminal pot pop: read + nullify with no replacement.
        let confirmed_pot: ConfirmedNote<PotNote> = get_raw_note(
            self.context,
            Option::none(),
            self.storage.pot.get_storage_slot(),
        );
        destroy_note(self.context, confirmed_pot);
        let total = confirmed_pot.note.total;
        assert(total > 0, "empty pot");

        let mut payout_sum: u128 = 0;
        for i in 0..MAX_MEMBERS {
            payout_sum += amounts[i];
        }
        assert(payout_sum == total, "amounts must sum to the pot");

        privately_check_timestamp(Comparator.LTE, expires_at, self.context);

        for i in 0..MAX_MEMBERS {
            if (i < member_count) & (amounts[i] > 0) {
                self.storage
                    .payouts
                    .at(self.address)
                    .insert(PayoutNote { member_index: i as Field, amount: amounts[i] })
                    .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
            }
        }

        // Off-chain settle probe, same trick as the other paylink flavors' claim status.
        let settle = Poseidon2::hash([SETTLE_NULLIFIER_SEP, self.address.to_field()], 2);
        self.context.push_nullifier_unsafe(settle);
    }

    /// Pulls the caller's decided share. No expiry gate — a payout decided in time stays
    /// claimable forever.
    #[authorize_once("member", "authwit_nonce")]
    #[external("private")]
    fn claim_payout(
        members: [AztecAddress; MAX_MEMBERS],
        member: AztecAddress,
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let (_, member_count, _) = unpack_config_data(config.data);
        let idx = checked_member_index(config, members, member, member_count);

        let options = NoteGetterOptions::new()
            .select(PayoutNote::properties().member_index, Comparator.EQ, idx as Field)
            .set_limit(1);
        let payouts = self.storage.payouts.at(self.address).pop_notes(options);
        assert(payouts.len() == 1, "no payout for member");
        let amount = payouts.get_unchecked(0).amount;

        transfer(self.address, member, amount, config.token_address, self.context);
    }

    // =============================================
    // REFUND
    // =============================================

    /// Post-expiry only: reclaims the caller's own contributions. Decrementing the pot note
    /// keeps it honest as the running total and excludes refunds after a payout (the pot note
    /// is gone). Pops at most REFUND_BATCH contribution notes — call again for the rest.
    #[authorize_once("member", "authwit_nonce")]
    #[external("private")]
    fn refund(
        members: [AztecAddress; MAX_MEMBERS],
        member: AztecAddress,
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let (_, member_count, expires_at) = unpack_config_data(config.data);
        let idx = checked_member_index(config, members, member, member_count);

        privately_check_timestamp(Comparator.GT, expires_at, self.context);

        let options = NoteGetterOptions::new()
            .select(ContributionNote::properties().member_index, Comparator.EQ, idx as Field)
            .set_limit(REFUND_BATCH);
        let mine = self.storage.contributions.at(self.address).pop_notes(options);
        let mut refunded: u128 = 0;
        for i in 0..REFUND_BATCH {
            if i < mine.len() {
                refunded += mine.get_unchecked(i).amount;
            }
        }
        assert(refunded > 0, "nothing to refund");

        self.storage.pot.replace(|p| PotNote { total: p.total - refunded }, self.address).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(self.address, member, refunded, config.token_address, self.context);
    }

    // =============================================
    // UTILITY VIEWS
    // =============================================

    #[external("utility")]
    unconstrained fn sync_config() -> pub SplitConfigNote {
        assert_is_initialized_utility(self.context);
        self.storage.config.view_note()
    }

    /// Fails once the pot note is consumed by `distribute` — probe the settle nullifier first.
    #[external("utility")]
    unconstrained fn pot_total() -> pub u128 {
        assert_is_initialized_utility(self.context);
        self.storage.pot.view_note().total
    }

    #[external("utility")]
    unconstrained fn view_contributions(
        page_index: u32,
    ) -> pub ([Field; MAX_MEMBERS], [u128; MAX_MEMBERS], bool) {
        assert_is_initialized_utility(self.context);
        let options =
            NoteViewerOptions::new().set_limit(MAX_MEMBERS).set_offset(page_index * MAX_MEMBERS);
        let notes = self.storage.contributions.at(self.context.this_address()).view_notes(options);
        let mut indices: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
        let mut amounts: [u128; MAX_MEMBERS] = [0; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if i < notes.len() {
                indices[i] = notes.get_unchecked(i).member_index;
                amounts[i] = notes.get_unchecked(i).amount;
            }
        }
        (indices, amounts, notes.len() == options.limit)
    }

    #[external("utility")]
    unconstrained fn view_approvals(
        page_index: u32,
    ) -> pub ([Field; MAX_MEMBERS], [Field; MAX_MEMBERS], bool) {
        assert_is_initialized_utility(self.context);
        let options =
            NoteViewerOptions::new().set_limit(MAX_MEMBERS).set_offset(page_index * MAX_MEMBERS);
        let notes = self.storage.approvals.at(self.context.this_address()).view_notes(options);
        let mut indices: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
        let mut hashes: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if i < notes.len() {
                indices[i] = notes.get_unchecked(i).member_index;
                hashes[i] = notes.get_unchecked(i).proposal_hash;
            }
        }
        (indices, hashes, notes.len() == options.limit)
    }

    #[external("utility")]
    unconstrained fn view_payouts() -> pub ([Field; MAX_MEMBERS], [u128; MAX_MEMBERS], bool) {
        assert_is_initialized_utility(self.context);
        let options = NoteViewerOptions::new().set_limit(MAX_MEMBERS);
        let notes = self.storage.payouts.at(self.context.this_address()).view_notes(options);
        let mut indices: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
        let mut amounts: [u128; MAX_MEMBERS] = [0; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if i < notes.len() {
                indices[i] = notes.get_unchecked(i).member_index;
                amounts[i] = notes.get_unchecked(i).amount;
            }
        }
        (indices, amounts, notes.len() == options.limit)
    }
}

use aztec::macros::aztec;

/// Shared-pot escrow. A fixed roster funds it; each member's slot is their claim. Every spend,
/// payout or savings move is one proposal the pot's approvers sign off-chain (threshold of the
/// roster, or the creator alone), carrying a salt and a deadline, and it runs at most once. Close
/// sets every slot to its member's payout; anyone holding the link then pushes slots to their own
/// members. Nobody claims.
///
/// Fully counterfactual: the config (roster and signing pubkeys, mode, threshold, refund date,
/// token, savings token) is the instance's immutables, so the address commits to it and nothing is
/// set up on chain. Every call is handed the config and proves it against the address.
#[aztec]
pub contract PaylinkSplit {
    use aztec::{
        keys::getters::get_public_keys,
        macros::{functions::{authorize_once, external, internal, only_self}, storage::storage},
        messages::delivery::MessageDelivery,
        note::{note_getter::view_notes, note_viewer_options::NoteViewerOptions},
        nullifier::utils::compute_nullifier_existence_request,
        oracle::get_contract_instance::get_contract_instance,
        protocol::address::{AztecAddress, EthAddress},
        state_vars::{Map, Owned, PrivateSet, SinglePrivateMutable, StateVariable},
    };

    use aztec::context::PrivateContext;
    use oxide_token_contract::OxideToken;
    use paylink_note::{is_past, transfer};
    use poseidon::poseidon2::Poseidon2;
    use split_link_note::{
        ACTION_CANCEL, ACTION_CLOSE, ACTION_PAY, ACTION_SAVINGS_IN, ACTION_SWEEP,
        assert_approved, assert_close_action, assert_savings_route, check_roster,
        checked_config_data, checked_legs, checked_member_index, compute_members_hash,
        compute_pot_approval_message, compute_pot_immutables_hash, compute_pot_proposal_hash,
        ContributionNote, debited_slot, frame_slice, funded_slot, legs_to_roster, MAX_MEMBERS,
        next_state, POT_LEGS, pot_proposal_nullifier, pot_terminal_nullifier, PotNote, PotStateNote,
        push_count, SAVINGS_FIELDS, savings_fields, settle_slot, SLOT_FRAME, SLOT_PUSH,
        slot_padding_zero, slot_touched,
    };

    global WITHDRAW_META_LEN: u32 = OxideToken::WITHDRAW_META_LEN;

    #[storage]
    struct Storage<Context> {
        /// One claim per roster slot, so members' contributions never contend for one note.
        pots: Map<Field, SinglePrivateMutable<PotNote, Context>, Context>,
        state: SinglePrivateMutable<PotStateNote, Context>,
        contributions: Owned<PrivateSet<ContributionNote, Context>, Context>,
    }

    // =============================================
    // CONFIG
    // =============================================

    /// The pot's config as the address commits to it. Roster slot 0 is the creator. Returns the
    /// members hash and (mode, threshold, member_count, expires_at).
    #[contract_library_method]
    fn bound_config(
        context: &mut PrivateContext,
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        savings_token: AztecAddress,
    ) -> (Field, u32, u32, u32, u64) {
        let members_hash = compute_members_hash(members, signer_pk_x, signer_pk_y);
        let instance = get_contract_instance(context.this_address());
        assert(
            compute_pot_immutables_hash(members_hash, config_data, token_address, savings_token)
                == instance.immutables_hash,
            "config does not match this pot",
        );
        assert(!token_address.is_zero(), "token required");
        let (mode, threshold, member_count, expires_at) = checked_config_data(config_data);
        check_roster(members, signer_pk_x, signer_pk_y, member_count);
        (members_hash, mode, threshold, member_count, expires_at)
    }

    /// The escrow's app nullifier hiding key: keys the pot's nullifiers so only link holders can
    /// compute them.
    #[contract_library_method]
    fn pot_nhk_app(context: &mut PrivateContext) -> Field {
        let npk_m_hash = get_public_keys(context.this_address()).npk_m_hash;
        context.request_nhk_app(npk_m_hash)
    }

    /// Checks the approvals over `proposal_hash`, bounds inclusion by `valid_until`, and spends the
    /// proposal (and the one it supersedes) so each runs at most once.
    #[contract_library_method]
    fn authorize_proposal(
        context: &mut PrivateContext,
        mode: u32,
        threshold: u32,
        member_count: u32,
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        signatures: [[Field; 4]; MAX_MEMBERS],
        proposal_hash: Field,
        valid_until: u64,
        supersedes: Field,
    ) {
        assert(valid_until != 0, "deadline required");
        context.set_expiration_timestamp(valid_until);
        let msg = compute_pot_approval_message(
            context.this_address(),
            context.chain_id(),
            context.version(),
            proposal_hash,
        );
        assert_approved(mode, threshold, member_count, signer_pk_x, signer_pk_y, signatures, msg);
        let nhk_app = pot_nhk_app(context);
        context.push_nullifier_unsafe(pot_proposal_nullifier(proposal_hash, nhk_app));
        if supersedes != 0 {
            context.push_nullifier_unsafe(pot_proposal_nullifier(supersedes, nhk_app));
        }
    }

    #[contract_library_method]
    fn pay_legs(
        context: &mut PrivateContext,
        recipients: [AztecAddress; POT_LEGS],
        amounts: [u128; POT_LEGS],
        token_address: AztecAddress,
    ) {
        let pot = context.this_address();
        for i in 0..POT_LEGS {
            if amounts[i] != 0 {
                transfer(
                    pot,
                    recipients[i],
                    amounts[i],
                    token_address,
                    [0; OxideToken::TRANSFER_META_LEN],
                    context,
                );
            }
        }
    }

    // =============================================
    // FUND
    // =============================================

    /// Any member adds any amount, any number of times, until the pot closes. Replaces only the
    /// funder's own slot, so members never race each other.
    #[authorize_once("funder", "authwit_nonce")]
    #[external("private")]
    fn fund(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        savings_token: AztecAddress,
        funder: AztecAddress,
        amount: u128,
        authwit_nonce: Field,
        transfer_nonce: Field,
    ) {
        assert(amount > 0, "amount required");
        let (members_hash, _, _, member_count, _) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            savings_token,
        );
        let idx = checked_member_index(
            members_hash,
            members,
            signer_pk_x,
            signer_pk_y,
            funder,
            member_count,
        );

        self.storage
            .pots
            .at(idx as Field)
            .initialize_or_replace(|p: Option<PotNote>| funded_slot(p, amount), self.address)
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        self.storage
            .contributions
            .at(self.address)
            .insert(ContributionNote { member_index: idx as Field, amount })
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));

        // `transfer_nonce` is separate from `authwit_nonce` because the latter must be zero when a
        // member funds from their own account, while the pull's authwit hash must still vary.
        OxideToken::at(token_address)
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
    // APPROVED ACTIONS
    // =============================================

    /// Pays up to two recipients from the pot, debiting the signed slots.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn pay(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        savings_token: AztecAddress,
        executor: AztecAddress,
        recipients: [AztecAddress; POT_LEGS],
        leg_amounts: [u128; POT_LEGS],
        debits: [u128; MAX_MEMBERS],
        memo_hash: Field,
        supersedes: Field,
        salt: Field,
        valid_until: u64,
        signatures: [[Field; 4]; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        let (members_hash, mode, threshold, member_count, _) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            savings_token,
        );
        let _ = checked_member_index(
            members_hash,
            members,
            signer_pk_x,
            signer_pk_y,
            executor,
            member_count,
        );
        let (count, _) = checked_legs(recipients, leg_amounts, self.address);
        assert(count >= 1, "empty proposal");
        slot_padding_zero(debits, member_count);

        let proposal_hash = compute_pot_proposal_hash(
            ACTION_PAY,
            salt,
            valid_until,
            memo_hash,
            supersedes,
            recipients,
            leg_amounts,
            [0; MAX_MEMBERS],
            debits,
            [0; SAVINGS_FIELDS],
        );
        authorize_proposal(
            self.context,
            mode,
            threshold,
            member_count,
            signer_pk_x,
            signer_pk_y,
            signatures,
            proposal_hash,
            valid_until,
            supersedes,
        );
        self.internal.advance_state(0);

        for i in 0..MAX_MEMBERS {
            if debits[i] != 0 {
                let debit = debits[i];
                self.storage
                    .pots
                    .at(i as Field)
                    .replace(|p: PotNote| debited_slot(p, debit), self.address)
                    .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
            }
        }
        pay_legs(self.context, recipients, leg_amounts, token_address);
    }

    /// Ends the pot. CLOSE sets each slot to its signed share; REFUND adds the signed extra to what
    /// each slot holds, so a late `fund` comes back too. Either way every roster slot is closed, and
    /// `pushes` (not signed: the money only goes to each slot's member) pays chosen slots out now.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn close(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        savings_token: AztecAddress,
        executor: AztecAddress,
        action: Field,
        recipients: [AztecAddress; POT_LEGS],
        leg_amounts: [u128; POT_LEGS],
        shares: [u128; MAX_MEMBERS],
        memo_hash: Field,
        supersedes: Field,
        salt: Field,
        valid_until: u64,
        pushes: [bool; MAX_MEMBERS],
        signatures: [[Field; 4]; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        let (members_hash, mode, threshold, member_count, _) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            savings_token,
        );
        let _ = checked_member_index(
            members_hash,
            members,
            signer_pk_x,
            signer_pk_y,
            executor,
            member_count,
        );
        assert_close_action(action);
        let (count, _) = checked_legs(recipients, leg_amounts, self.address);
        assert((action == ACTION_CLOSE) | (count == 0), "refund pays members only");
        slot_padding_zero(shares, member_count);
        let _ = push_count(pushes, member_count);

        let proposal_hash = compute_pot_proposal_hash(
            action,
            salt,
            valid_until,
            memo_hash,
            supersedes,
            recipients,
            leg_amounts,
            shares,
            [0; MAX_MEMBERS],
            [0; SAVINGS_FIELDS],
        );
        authorize_proposal(
            self.context,
            mode,
            threshold,
            member_count,
            signer_pk_x,
            signer_pk_y,
            signatures,
            proposal_hash,
            valid_until,
            supersedes,
        );
        self.internal.advance_state(action);

        self.internal.settle_frames(action, members, shares, pushes, false, member_count, token_address);
        pay_legs(self.context, recipients, leg_amounts, token_address);
        let nhk_app = pot_nhk_app(self.context);
        self.context.push_nullifier_unsafe(pot_terminal_nullifier(action, nhk_app));
    }

    /// After close, hands out money that arrived since (deposits by address, late savings returns):
    /// shares go onto the closed slots, legs pay roster members directly. `ended` names the terminal
    /// nullifier to prove.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn sweep(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        savings_token: AztecAddress,
        executor: AztecAddress,
        ended: Field,
        recipients: [AztecAddress; POT_LEGS],
        leg_amounts: [u128; POT_LEGS],
        shares: [u128; MAX_MEMBERS],
        memo_hash: Field,
        supersedes: Field,
        salt: Field,
        valid_until: u64,
        pushes: [bool; MAX_MEMBERS],
        signatures: [[Field; 4]; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        let (members_hash, mode, threshold, member_count, _) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            savings_token,
        );
        let _ = checked_member_index(
            members_hash,
            members,
            signer_pk_x,
            signer_pk_y,
            executor,
            member_count,
        );
        let (count, _) = checked_legs(recipients, leg_amounts, self.address);
        legs_to_roster(recipients, members, member_count);
        slot_padding_zero(shares, member_count);
        let _ = push_count(pushes, member_count);
        let mut any_share = false;
        for i in 0..MAX_MEMBERS {
            any_share |= shares[i] != 0;
        }
        assert((count >= 1) | any_share, "empty proposal");

        let proposal_hash = compute_pot_proposal_hash(
            ACTION_SWEEP,
            salt,
            valid_until,
            memo_hash,
            supersedes,
            recipients,
            leg_amounts,
            shares,
            [0; MAX_MEMBERS],
            [0; SAVINGS_FIELDS],
        );
        authorize_proposal(
            self.context,
            mode,
            threshold,
            member_count,
            signer_pk_x,
            signer_pk_y,
            signatures,
            proposal_hash,
            valid_until,
            supersedes,
        );
        self.internal.assert_ended(ended);

        self.internal.settle_frames(
            ACTION_SWEEP,
            members,
            shares,
            pushes,
            false,
            member_count,
            token_address,
        );
        pay_legs(self.context, recipients, leg_amounts, token_address);
    }

    /// Moves savings: SAVINGS_IN burns pot-token cash to the savings route, SAVINGS_OUT burns the
    /// savings token back. Only SAVINGS_OUT runs after close (`closed` names the terminal nullifier),
    /// so the position is never stranded. The pot is `from`, so no authwit.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn move_savings(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        savings_token: AztecAddress,
        executor: AztecAddress,
        action: Field,
        closed: Field,
        l1_executor: EthAddress,
        user_payload_hash: Field,
        amount: u128,
        meta: [Field; WITHDRAW_META_LEN],
        memo_hash: Field,
        supersedes: Field,
        salt: Field,
        valid_until: u64,
        signatures: [[Field; 4]; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        let (members_hash, mode, threshold, member_count, _) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            savings_token,
        );
        let _ = checked_member_index(
            members_hash,
            members,
            signer_pk_x,
            signer_pk_y,
            executor,
            member_count,
        );
        assert_savings_route(action, closed);
        assert(!savings_token.is_zero(), "no savings");
        // The token does not bound the executor field; an over-wide value burns to an address L1
        // can never reconstruct.
        l1_executor.validate();
        assert(!l1_executor.is_zero(), "executor required");
        assert(amount > 0, "amount required");

        let meta_hash = Poseidon2::hash(meta, WITHDRAW_META_LEN);
        let proposal_hash = compute_pot_proposal_hash(
            action,
            salt,
            valid_until,
            memo_hash,
            supersedes,
            [AztecAddress::zero(); POT_LEGS],
            [0; POT_LEGS],
            [0; MAX_MEMBERS],
            [0; MAX_MEMBERS],
            savings_fields(l1_executor, user_payload_hash, amount, meta_hash),
        );
        authorize_proposal(
            self.context,
            mode,
            threshold,
            member_count,
            signer_pk_x,
            signer_pk_y,
            signatures,
            proposal_hash,
            valid_until,
            supersedes,
        );
        if closed == 0 {
            self.internal.advance_state(0);
        } else {
            self.internal.assert_ended(closed);
        }

        let token = if action == ACTION_SAVINGS_IN {
            token_address
        } else {
            savings_token
        };
        OxideToken::at(token)
            .withdraw(self.address, l1_executor, user_payload_hash, amount, 0, meta, 0)
            .call(self.context);
    }

    /// Spends an approved proposal without running it. Works open or closed.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn cancel(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        savings_token: AztecAddress,
        executor: AztecAddress,
        supersedes: Field,
        salt: Field,
        valid_until: u64,
        signatures: [[Field; 4]; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        let (members_hash, mode, threshold, member_count, _) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            savings_token,
        );
        let _ = checked_member_index(
            members_hash,
            members,
            signer_pk_x,
            signer_pk_y,
            executor,
            member_count,
        );
        assert(supersedes != 0, "nothing to cancel");
        let proposal_hash = compute_pot_proposal_hash(
            ACTION_CANCEL,
            salt,
            valid_until,
            0,
            supersedes,
            [AztecAddress::zero(); POT_LEGS],
            [0; POT_LEGS],
            [0; MAX_MEMBERS],
            [0; MAX_MEMBERS],
            [0; SAVINGS_FIELDS],
        );
        authorize_proposal(
            self.context,
            mode,
            threshold,
            member_count,
            signer_pk_x,
            signer_pk_y,
            signatures,
            proposal_hash,
            valid_until,
            supersedes,
        );
    }

    // =============================================
    // PUSH
    // =============================================

    /// Pays the chosen slots out to their own members, up to the per-tx cap each. Anyone holding the
    /// link may call it; the money only ever goes to the slot's roster address. Open once the pot has
    /// closed or its refund date has passed. Pushing an empty slot pays nothing.
    #[external("private")]
    fn push(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        savings_token: AztecAddress,
        pushes: [bool; MAX_MEMBERS],
    ) {
        let (_, _, _, member_count, expires_at) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            savings_token,
        );
        assert(push_count(pushes, member_count) >= 1, "nothing to push");
        let refund_date_passed = (expires_at != 0) & is_past(expires_at, self.context);
        self.internal.settle_frames(
            SLOT_PUSH,
            members,
            [0; MAX_MEMBERS],
            pushes,
            refund_date_passed,
            member_count,
            token_address,
        );
    }

    // =============================================
    // INTERNAL
    // =============================================

    /// Rewrites one frame of slots and pushes the chosen ones. A frame is its own call, so its slot
    /// rewrites and token calls do not count against the caller's per-call limits.
    #[only_self]
    #[external("private")]
    fn settle_slots(
        start: u32,
        kind: Field,
        members: [AztecAddress; SLOT_FRAME],
        amounts: [u128; SLOT_FRAME],
        pushes: [bool; SLOT_FRAME],
        refund_date_passed: bool,
        member_count: u32,
        token_address: AztecAddress,
    ) {
        for j in 0..SLOT_FRAME {
            if slot_touched(kind, start + j, member_count, amounts[j], pushes[j]) {
                let amount = amounts[j];
                let push = pushes[j];
                let mut paid: u128 = 0;
                let paid_ref = &mut paid;
                self.storage
                    .pots
                    .at((start + j) as Field)
                    .initialize_or_replace(
                        |p: Option<PotNote>| {
                            let (note, out) = settle_slot(p, kind, amount, push, refund_date_passed);
                            *paid_ref = out;
                            note
                        },
                        self.address,
                    )
                    .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
                if paid != 0 {
                    transfer(
                        self.address,
                        members[j],
                        paid,
                        token_address,
                        [0; OxideToken::TRANSFER_META_LEN],
                        self.context,
                    );
                }
            }
        }
    }

    /// Calls `settle_slots` for each frame with something to do.
    #[internal("private")]
    fn settle_frames(
        kind: Field,
        members: [AztecAddress; MAX_MEMBERS],
        amounts: [u128; MAX_MEMBERS],
        pushes: [bool; MAX_MEMBERS],
        refund_date_passed: bool,
        member_count: u32,
        token_address: AztecAddress,
    ) {
        for f in 0..(MAX_MEMBERS / SLOT_FRAME) {
            let start = f * SLOT_FRAME;
            let mut busy = false;
            for j in 0..SLOT_FRAME {
                busy |= slot_touched(kind, start + j, member_count, amounts[start + j], pushes[start + j]);
            }
            if busy {
                let _ = self.call_self.settle_slots(
                    start,
                    kind,
                    frame_slice(members, start),
                    frame_slice(amounts, start),
                    frame_slice(pushes, start),
                    refund_date_passed,
                    member_count,
                    token_address,
                );
            }
        }
    }

    #[internal("private")]
    fn advance_state(end: Field) {
        self
            .storage
            .state
            .initialize_or_replace(|prev: Option<PotStateNote>| next_state(prev, end), self.address)
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
    }

    /// The pot has ended as `kind`. `for_pending` alone cannot see a settled nullifier, so the
    /// request covers pending and settled.
    #[internal("private")]
    fn assert_ended(kind: Field) {
        assert_close_action(kind);
        let nhk_app = pot_nhk_app(self.context);
        self.context.assert_nullifier_exists(
            compute_nullifier_existence_request(pot_terminal_nullifier(kind, nhk_app), self.address),
        );
    }

    // =============================================
    // UTILITY VIEWS
    // =============================================

    /// (initialized, ended, approved actions run before close). `ended` is 0, ACTION_CLOSE or
    /// ACTION_REFUND.
    #[external("utility")]
    unconstrained fn view_state() -> pub (bool, Field, u32) {
        let notes = view_notes(
            self.storage.state.get_storage_slot(),
            NoteViewerOptions::<PotStateNote, _>::new().set_limit(1),
        );
        if notes.len() == 0 {
            (false, 0, 0)
        } else {
            let state = notes.get(0);
            (true, state.ended, state.actions)
        }
    }

    /// Each slot's (initialized, total, closed). After close, a non-zero total is a payout not yet
    /// pushed.
    #[external("utility")]
    unconstrained fn view_slots() -> pub ([bool; MAX_MEMBERS], [u128; MAX_MEMBERS], [bool; MAX_MEMBERS]) {
        let mut live = [false; MAX_MEMBERS];
        let mut totals = [0; MAX_MEMBERS];
        let mut closed = [false; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            let notes = view_notes(
                self.storage.pots.at(i as Field).get_storage_slot(),
                NoteViewerOptions::<PotNote, _>::new().set_limit(1),
            );
            if notes.len() != 0 {
                live[i] = true;
                totals[i] = notes.get(0).total;
                closed[i] = notes.get(0).closed;
            }
        }
        (live, totals, closed)
    }

    #[external("utility")]
    unconstrained fn view_contributions(
        page_index: u32,
    ) -> pub ([Field; MAX_MEMBERS], [u128; MAX_MEMBERS], bool) {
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
}

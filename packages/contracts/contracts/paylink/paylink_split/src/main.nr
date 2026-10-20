use aztec::macros::aztec;

/// Shared-pot escrow. A fixed roster funds it; each member's slot is their claim. Every spend or
/// payout is one proposal the pot's approvers sign off-chain (threshold of the roster, or the creator
/// alone), carrying a salt and a deadline, and it runs at most once. Close sets every slot to its
/// member's payout; anyone holding the link then pushes slots to their own members. Nobody claims.
///
/// A pot that saves holds zk-sUSDS. Money arrives as portal deposits to the pot under a per-member
/// salt and is credited to that member's slot; money leaves as burns to L1, each to an approved
/// destination or one its slot owner signed. A DAI pot (`arrival_portal` zero) pays by transfer.
///
/// Fully counterfactual: the config (roster and signing pubkeys, mode, threshold, refund date,
/// token, arrival portal) is the instance's immutables, so the address commits to it and nothing is
/// set up on chain. Every call is handed the config and proves it against the address.
#[aztec]
pub contract PaylinkSplit {
    use aztec::{
        keys::getters::get_public_keys,
        macros::{functions::{authorize_once, external, internal, only_self}, storage::storage},
        messages::delivery::MessageDelivery,
        note::{note_getter::view_notes, note_viewer_options::NoteViewerOptions},
        oracle::{
            get_contract_instance::get_contract_instance,
            get_l1_to_l2_membership_witness::get_l1_to_l2_membership_witness,
        },
        protocol::{address::{AztecAddress, EthAddress}, merkle_tree::root::root_from_sibling_path},
        state_vars::{Map, Owned, PrivateSet, SinglePrivateMutable, StateVariable},
    };

    use aztec::context::PrivateContext;
    use oxide_token_contract::OxideToken;
    use paylink_note::{is_past, transfer};
    use split_link_note::{
        ACTION_CANCEL, ACTION_CLOSE, ACTION_PAY, ACTION_SWEEP, arrival_message_hash,
        arrival_nullifier, assert_approved, assert_burn_executor, assert_close_action,
        assert_debits_match_out, assert_out, assert_slots_total, check_roster, checked_config_data,
        checked_legs, checked_member_index, compute_members_hash, compute_pot_approval_message,
        compute_pot_immutables_hash, compute_pot_proposal_hash, ContributionNote, CREDIT_BATCH,
        credit_groups, debited_slot, ended_state, frame_slice, funded_slot, legs_to_roster,
        MAX_MEMBERS, next_state, OUT_FIELDS, out_fields, payout_ticket_message, POT_LEGS,
        pot_proposal_nullifier, pot_signature_valid, pot_terminal_nullifier, PotNote, PotStateNote,
        push_count, push_out_slot, seen_state, settle_slot, SLOT_CREDIT, SLOT_FRAME,
        slot_padding_zero, SLOT_PUSH, slot_touched, swept_state,
    };
    use std::embedded_curve_ops::EmbeddedCurvePoint;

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
        arrival_portal: EthAddress,
    ) -> (Field, u32, u32, u32, u64) {
        let members_hash = compute_members_hash(members, signer_pk_x, signer_pk_y);
        let instance = get_contract_instance(context.this_address());
        assert(
            compute_pot_immutables_hash(members_hash, config_data, token_address, arrival_portal)
                == instance.immutables_hash,
            "config does not match this pot",
        );
        assert(!token_address.is_zero(), "token required");
        let (mode, threshold, member_count, expires_at) = checked_config_data(config_data);
        check_roster(members, signer_pk_x, signer_pk_y, member_count);
        (members_hash, mode, threshold, member_count, expires_at)
    }

    /// The escrow's app nullifier hiding key: keys the pot's nullifiers and arrival salts so only link
    /// holders can compute them.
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
        assert_approved(
            mode,
            threshold,
            member_count,
            signer_pk_x,
            signer_pk_y,
            signatures,
            msg,
        );
        let nhk_app = pot_nhk_app(context);
        context.push_nullifier_unsafe(pot_proposal_nullifier(proposal_hash, nhk_app));
        if supersedes != 0 {
            context.push_nullifier_unsafe(pot_proposal_nullifier(supersedes, nhk_app));
        }
    }

    /// Proves the deposit message is in the L1 -> L2 tree at the anchor block, consumed or not.
    #[contract_library_method]
    fn assert_arrival_in_state(
        context: &mut PrivateContext,
        message_hash: Field,
        leaf_index: Field,
    ) {
        // Safety: the witness is only a hint for the constrained root check below.
        let (_, sibling_path) =
            unsafe { get_l1_to_l2_membership_witness(message_hash, Option::none()) };
        let root = root_from_sibling_path(message_hash, leaf_index, sibling_path);
        assert_eq(
            root,
            context.get_anchor_block_header().state.l1_to_l2_message_tree.root,
            "arrival not in state",
        );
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
    // FUND AND CREDIT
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
        arrival_portal: EthAddress,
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
            arrival_portal,
        );
        let idx = checked_member_index(
            members_hash,
            members,
            signer_pk_x,
            signer_pk_y,
            funder,
            member_count,
        );

        self
            .storage
            .pots
            .at(idx as Field)
            .initialize_or_replace(|p: Option<PotNote>| funded_slot(p, amount), self.address)
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        self
            .storage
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

    /// Credits portal deposits to the pot, each to the member whose arrival salt it carries. Each
    /// deposit is credited once, ever, open or closed; a closed slot stays closed, so a late arrival
    /// goes back to its adder on the next push. No caller: the money only ever reaches the salt's
    /// slot. Unused entries are all zero.
    #[external("private")]
    fn credit(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        arrival_portal: EthAddress,
        member_index: [u32; CREDIT_BATCH],
        leaf_index: [Field; CREDIT_BATCH],
        amount: [u128; CREDIT_BATCH],
    ) {
        let (_, _, _, member_count, _) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            arrival_portal,
        );
        assert(!arrival_portal.is_zero(), "pot does not save");
        let groups = credit_groups(member_index, amount, member_count);
        let nhk_app = pot_nhk_app(self.context);
        let chain_id = self.context.chain_id();
        let version = self.context.version();

        for k in 0..CREDIT_BATCH {
            if amount[k] != 0 {
                let message_hash = arrival_message_hash(
                    arrival_portal,
                    chain_id,
                    token_address,
                    version,
                    nhk_app,
                    member_index[k],
                    self.address,
                    amount[k],
                    leaf_index[k],
                );
                assert_arrival_in_state(self.context, message_hash, leaf_index[k]);
                self.context.push_nullifier_unsafe(arrival_nullifier(message_hash, nhk_app));
                self
                    .storage
                    .contributions
                    .at(self.address)
                    .insert(
                        ContributionNote {
                            member_index: member_index[k] as Field,
                            amount: amount[k],
                        },
                    )
                    .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
            }
            if groups[k] != 0 {
                let add = groups[k];
                self
                    .storage
                    .pots
                    .at(member_index[k] as Field)
                    .initialize_or_replace(
                        |p: Option<PotNote>| {
                            let (note, _) = settle_slot(p, SLOT_CREDIT, add, false, false);
                            note
                        },
                        self.address,
                    )
                    .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
            }
        }
    }

    // =============================================
    // APPROVED ACTIONS
    // =============================================

    /// Pays from the pot, debiting the signed slots. A DAI pot pays up to two legs; a pot that saves
    /// burns exactly the debits through its one out leg.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn pay(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        arrival_portal: EthAddress,
        executor: AztecAddress,
        recipients: [AztecAddress; POT_LEGS],
        leg_amounts: [u128; POT_LEGS],
        debits: [u128; MAX_MEMBERS],
        l1_executor: EthAddress,
        user_payload_hash: Field,
        out_amount: u128,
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
            arrival_portal,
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
        let has_out = assert_out(l1_executor, out_amount, arrival_portal, count);
        assert((count >= 1) | has_out, "empty proposal");
        slot_padding_zero(debits, member_count);
        if has_out {
            assert_debits_match_out(debits, out_amount);
        }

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
            out_fields(l1_executor, user_payload_hash, out_amount, meta),
            0,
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
        self
            .storage
            .state
            .initialize_or_replace(|prev: Option<PotStateNote>| next_state(prev, 0), self.address)
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));

        for i in 0..MAX_MEMBERS {
            if debits[i] != 0 {
                let debit = debits[i];
                self
                    .storage
                    .pots
                    .at(i as Field)
                    .replace(|p: PotNote| debited_slot(p, debit), self.address)
                    .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
            }
        }
        pay_legs(self.context, recipients, leg_amounts, token_address);
        if has_out {
            self.internal.burn(token_address, l1_executor, user_payload_hash, out_amount, meta);
        }
    }

    /// Ends the pot. CLOSE sets each slot to its signed share; REFUND adds the signed extra to what
    /// each slot holds. Either way every roster slot is closed, and the run reverts unless the slot
    /// sum and approved-action count are still the ones the signers saw. CLOSE may pay legs (DAI pot)
    /// or one out leg (a pot that saves). Unsigned, because the money only goes to slot owners: `pushes` pays chosen
    /// slots by transfer, and `inline_slot` (MAX_MEMBERS for none) pushes one slot out on its owner's
    /// payout ticket, which then uses the burn fields and needs `out_amount` zero.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn close(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        arrival_portal: EthAddress,
        executor: AztecAddress,
        action: Field,
        recipients: [AztecAddress; POT_LEGS],
        leg_amounts: [u128; POT_LEGS],
        shares: [u128; MAX_MEMBERS],
        slots_total: u128,
        actions: u32,
        l1_executor: EthAddress,
        user_payload_hash: Field,
        out_amount: u128,
        meta: [Field; WITHDRAW_META_LEN],
        memo_hash: Field,
        supersedes: Field,
        salt: Field,
        valid_until: u64,
        pushes: [bool; MAX_MEMBERS],
        inline_slot: u32,
        min_out: u128,
        ticket_valid_until: u64,
        ticket_sig: [Field; 4],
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
            arrival_portal,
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
        let has_out = assert_out(l1_executor, out_amount, arrival_portal, count);
        assert((action == ACTION_CLOSE) | !has_out, "refund has no out leg");
        let inline = inline_slot != MAX_MEMBERS;
        assert(!inline | !has_out, "one burn per close");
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
            out_fields(l1_executor, user_payload_hash, out_amount, meta),
            seen_state(slots_total, actions),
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
        self.internal.end_state(action, actions);

        let seen = self.internal.settle_frames(
            action,
            members,
            shares,
            pushes,
            false,
            member_count,
            token_address,
        );
        assert_slots_total(seen, slots_total);
        pay_legs(self.context, recipients, leg_amounts, token_address);
        if has_out {
            self.internal.burn(token_address, l1_executor, user_payload_hash, out_amount, meta);
        }
        if inline {
            assert(!arrival_portal.is_zero(), "pot does not save");
            self.internal.push_out_one(
                signer_pk_x,
                signer_pk_y,
                member_count,
                token_address,
                inline_slot,
                l1_executor,
                user_payload_hash,
                min_out,
                ticket_valid_until,
                meta,
                ticket_sig,
                false,
            );
        }
        let nhk_app = pot_nhk_app(self.context);
        self.context.push_nullifier_unsafe(pot_terminal_nullifier(action, nhk_app));
    }

    /// After close, hands out money that arrived since: shares go onto the closed slots, and a DAI
    /// pot may pay legs to roster members directly. Runs only against the slot sum and action count
    /// its signers saw, and counts as an action, so two sweeps of the same money never both run.
    /// `ended` is how the pot ended.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn sweep(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        arrival_portal: EthAddress,
        executor: AztecAddress,
        ended: Field,
        recipients: [AztecAddress; POT_LEGS],
        leg_amounts: [u128; POT_LEGS],
        shares: [u128; MAX_MEMBERS],
        slots_total: u128,
        actions: u32,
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
            arrival_portal,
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
        let _ = assert_out(EthAddress::zero(), 0, arrival_portal, count);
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
            [0; OUT_FIELDS],
            seen_state(slots_total, actions),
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
        self
            .storage
            .state
            .initialize_or_replace(
                |prev: Option<PotStateNote>| swept_state(prev, ended, actions),
                self.address,
            )
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));

        let seen = self.internal.settle_frames(
            ACTION_SWEEP,
            members,
            shares,
            pushes,
            false,
            member_count,
            token_address,
        );
        assert_slots_total(seen, slots_total);
        pay_legs(self.context, recipients, leg_amounts, token_address);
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
        arrival_portal: EthAddress,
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
            arrival_portal,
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
            [0; OUT_FIELDS],
            0,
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

    /// Pays the chosen slots out by transfer to their own members, up to the per-tx cap each. Anyone
    /// holding the link may call it; the money only ever goes to the slot's roster address. Open once
    /// the pot has closed or its refund date has passed. Pushing an empty slot pays nothing. A pot
    /// that saves uses it only for dust. `_nonce` is unused; it keeps a sponsored caller's repeat
    /// pushes distinct intents.
    #[external("private")]
    fn push(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        arrival_portal: EthAddress,
        pushes: [bool; MAX_MEMBERS],
        _nonce: Field,
    ) {
        let (_, _, _, member_count, expires_at) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            arrival_portal,
        );
        assert(push_count(pushes, member_count) >= 1, "nothing to push");
        let refund_date_passed = (expires_at != 0) & is_past(expires_at, self.context);
        let _ = self.internal.settle_frames(
            SLOT_PUSH,
            members,
            [0; MAX_MEMBERS],
            pushes,
            refund_date_passed,
            member_count,
            token_address,
        );
    }

    /// Burns one slot of a pot that saves to the L1 destination its owner signed in a payout ticket,
    /// up to SHARE_CAP and never under the ticket's `min_out`. Anyone holding the link may call it.
    /// Open once the slot is closed or the refund date has passed. An empty slot burns nothing.
    /// `_nonce` is unused, as in `push`.
    #[external("private")]
    fn push_out(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        config_data: Field,
        token_address: AztecAddress,
        arrival_portal: EthAddress,
        slot: u32,
        l1_executor: EthAddress,
        user_payload_hash: Field,
        min_out: u128,
        valid_until: u64,
        meta: [Field; WITHDRAW_META_LEN],
        ticket_sig: [Field; 4],
        _nonce: Field,
    ) {
        let (_, _, _, member_count, expires_at) = bound_config(
            self.context,
            members,
            signer_pk_x,
            signer_pk_y,
            config_data,
            token_address,
            arrival_portal,
        );
        assert(!arrival_portal.is_zero(), "pot does not save");
        let refund_date_passed = (expires_at != 0) & is_past(expires_at, self.context);
        self.internal.push_out_one(
            signer_pk_x,
            signer_pk_y,
            member_count,
            token_address,
            slot,
            l1_executor,
            user_payload_hash,
            min_out,
            valid_until,
            meta,
            ticket_sig,
            refund_date_passed,
        );
    }

    // =============================================
    // INTERNAL
    // =============================================

    /// Rewrites one frame of slots and pushes the chosen ones. A frame is its own call, so its slot
    /// rewrites and token calls do not count against the caller's per-call limits. Returns the sum of
    /// the slots it rewrote, as they were before.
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
    ) -> u128 {
        let mut seen: u128 = 0;
        for j in 0..SLOT_FRAME {
            if slot_touched(kind, start + j, member_count, amounts[j], pushes[j]) {
                let amount = amounts[j];
                let push = pushes[j];
                let mut paid: u128 = 0;
                let mut before: u128 = 0;
                let paid_ref = &mut paid;
                let before_ref = &mut before;
                self
                    .storage
                    .pots
                    .at((start + j) as Field)
                    .initialize_or_replace(
                        |p: Option<PotNote>| {
                            *before_ref = p.map_or(0, |n: PotNote| n.total);
                            let (note, out) =
                                settle_slot(p, kind, amount, push, refund_date_passed);
                            *paid_ref = out;
                            note
                        },
                        self.address,
                    )
                    .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
                seen += before;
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
        seen
    }

    /// Calls `settle_slots` for each frame with something to do; returns the slot sum they saw.
    #[internal("private")]
    fn settle_frames(
        kind: Field,
        members: [AztecAddress; MAX_MEMBERS],
        amounts: [u128; MAX_MEMBERS],
        pushes: [bool; MAX_MEMBERS],
        refund_date_passed: bool,
        member_count: u32,
        token_address: AztecAddress,
    ) -> u128 {
        let mut seen: u128 = 0;
        for f in 0..(MAX_MEMBERS / SLOT_FRAME) {
            let start = f * SLOT_FRAME;
            let mut busy = false;
            for j in 0..SLOT_FRAME {
                busy |= slot_touched(
                    kind,
                    start + j,
                    member_count,
                    amounts[start + j],
                    pushes[start + j],
                );
            }
            if busy {
                seen += self.call_self.settle_slots(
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
        seen
    }

    /// Checks the slot owner's payout ticket, then burns the slot to it.
    #[internal("private")]
    fn push_out_one(
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        member_count: u32,
        token_address: AztecAddress,
        slot: u32,
        l1_executor: EthAddress,
        user_payload_hash: Field,
        min_out: u128,
        valid_until: u64,
        meta: [Field; WITHDRAW_META_LEN],
        ticket_sig: [Field; 4],
        refund_date_passed: bool,
    ) {
        assert(slot < member_count, "slot outside roster");
        assert_burn_executor(l1_executor);
        assert(valid_until != 0, "ticket expiry required");
        let msg = payout_ticket_message(
            self.address,
            self.context.chain_id(),
            self.context.version(),
            slot,
            l1_executor,
            user_payload_hash,
            min_out,
            valid_until,
        );
        let owner_pk = EmbeddedCurvePoint::new(signer_pk_x[slot], signer_pk_y[slot]);
        assert(pot_signature_valid(owner_pk, ticket_sig, msg), "invalid ticket");
        self.context.set_expiration_timestamp(valid_until);

        let mut paid: u128 = 0;
        let paid_ref = &mut paid;
        self
            .storage
            .pots
            .at(slot as Field)
            .initialize_or_replace(
                |p: Option<PotNote>| {
                    let (note, out) = push_out_slot(p, min_out, refund_date_passed);
                    *paid_ref = out;
                    note
                },
                self.address,
            )
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
        if paid != 0 {
            self.internal.burn(token_address, l1_executor, user_payload_hash, paid, meta);
        }
    }

    /// Burns pot tokens to L1. The pot is `from`, so no authwit; `prover_tip` is 0.
    #[internal("private")]
    fn burn(
        token_address: AztecAddress,
        l1_executor: EthAddress,
        user_payload_hash: Field,
        amount: u128,
        meta: [Field; WITHDRAW_META_LEN],
    ) {
        OxideToken::at(token_address)
            .withdraw(self.address, l1_executor, user_payload_hash, amount, 0, meta, 0)
            .call(self.context);
    }

    #[internal("private")]
    fn end_state(end: Field, actions: u32) {
        self
            .storage
            .state
            .initialize_or_replace(
                |prev: Option<PotStateNote>| ended_state(prev, end, actions),
                self.address,
            )
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
    }

    // =============================================
    // UTILITY VIEWS
    // =============================================

    /// (initialized, ended, approved actions run). `ended` is 0, ACTION_CLOSE or ACTION_REFUND.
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

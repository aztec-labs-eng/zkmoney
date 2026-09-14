use aztec::macros::aztec;

/// Shared-pot paylink escrow. A fixed member set contributes arbitrary amounts, any number
/// of times; the pot pays out ONCE, when the payout is authorized off-chain — `threshold`
/// members' Schnorr signatures over identical payout amounts (multisig mode), or the creator's
/// alone (creator-only mode) — and the amounts sum to the exact pot total. Up to
/// `DIRECT_PAYOUT_MAX` shares are transferred straight to their members in the payout tx; a
/// wider fan-out mints one note per share for each member to pull in their own tx. After
/// `expires_at`, members reclaim their own contributions instead.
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
        state_vars::{
            Map, Owned, PrivateSet, SinglePrivateImmutable, SinglePrivateMutable, StateVariable,
        },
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
        checked_member_index, compute_members_hash, compute_pot_approval_message,
        compute_proposal_hash, ContributionNote, is_valid_signer_pubkey, MAX_MEMBERS,
        MODE_CREATOR_ONLY, MODE_MULTISIG, pack_config_data, PayoutNote, pot_signature_valid,
        PotNote, SETTLE_NULLIFIER_SEP, sig_limbs_present, SplitConfigNote, unpack_config_data,
    };
    use std::embedded_curve_ops::EmbeddedCurvePoint;

    /// Contribution notes popped per refund tx; a member with more calls refund again.
    global REFUND_BATCH: u32 = 8;
    /// Shares paid by direct transfer inside `distribute`: one nested token call each, under the
    /// per-call stack of 8 and with room in the tx stack for the sponsor and account calls.
    global DIRECT_PAYOUT_MAX: u32 = 8;

    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<SplitConfigNote, Context>,
        /// One running total per roster slot, so members' contributions never contend for one
        /// note: a member only ever replaces their own. A slot exists from the member's first
        /// contribution; `distribute` pops the slots the executor names.
        pots: Map<Field, SinglePrivateMutable<PotNote, Context>, Context>,
        contributions: Owned<PrivateSet<ContributionNote, Context>, Context>,
        payouts: Owned<PrivateSet<PayoutNote, Context>, Context>,
    }

    // =============================================
    // SETUP
    // =============================================

    /// Initializerless init (initHash = 0): the escrow address is a pure function of the link's
    /// key material, so the member set binds via the config note, not the address. Roster slot 0
    /// is the creator. Each member's Grumpkin pot-signing pubkey is committed alongside their
    /// address. The creator's own seed contribution is a separate follow-up `fund` tx.
    #[external("private")]
    fn setup(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        member_count: u32,
        mode: u32,
        threshold: u32,
        expires_at: u64,
        token_address: AztecAddress,
    ) {
        assert((member_count >= 2) & (member_count <= MAX_MEMBERS), "bad member count");
        assert((mode == MODE_MULTISIG) | (mode == MODE_CREATOR_ONLY), "bad mode");
        assert((threshold >= 1) & (threshold <= member_count), "bad threshold");
        assert((mode == MODE_MULTISIG) | (threshold == 1), "creator-only threshold must be 1");
        assert(!token_address.is_zero(), "token required");
        assert(expires_at > 0, "expiry required");
        for i in 0..MAX_MEMBERS {
            if i < member_count {
                assert(!members[i].is_zero(), "zero member");
                assert(is_valid_signer_pubkey(signer_pk_x[i], signer_pk_y[i]), "bad signer pubkey");
            } else {
                assert(members[i].is_zero(), "padding must be zero");
                assert((signer_pk_x[i] == 0) & (signer_pk_y[i] == 0), "padding pubkey must be zero");
            }
            for j in 0..MAX_MEMBERS {
                if (j > i) & (j < member_count) {
                    assert(members[i] != members[j], "duplicate member");
                    assert(
                        (signer_pk_x[i] != signer_pk_x[j]) | (signer_pk_y[i] != signer_pk_y[j]),
                        "duplicate signer pubkey",
                    );
                }
            }
        }

        let config = SplitConfigNote {
            members_hash: compute_members_hash(members, signer_pk_x, signer_pk_y),
            data: pack_config_data(mode, threshold, member_count, expires_at),
            token_address,
        };
        // Escrow-tagged constrained delivery, so anyone holding the link discovers the notes
        // without registering any member as a PXE sender. Same for every note this contract emits.
        self.storage.config.initialize(config).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        mark_as_initialized_from_private_initializer(self.context, false);
    }

    // =============================================
    // FUND
    // =============================================

    /// Any member adds any amount, any number of times. Replaces only the funder's own pot
    /// slot, so two members contributing at once never race each other; a member racing
    /// themselves retries. Pure private — no public checks, so contributions stay cheap.
    #[authorize_once("funder", "authwit_nonce")]
    #[external("private")]
    fn fund(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        funder: AztecAddress,
        amount: u128,
        authwit_nonce: Field,
        transfer_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        assert(amount > 0, "amount required");
        let config = self.storage.config.get_note();
        let (_, _, member_count, _) = unpack_config_data(config.data);
        let idx =
            checked_member_index(config, members, signer_pk_x, signer_pk_y, funder, member_count);

        self.storage
            .pots
            .at(idx as Field)
            .initialize_or_replace(
                |p: Option<PotNote>| PotNote { total: p.unwrap_or(PotNote { total: 0 }).total + amount },
                self.address,
            )
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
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
    // DISTRIBUTE
    // =============================================

    /// Executes the payout. `signatures[i]` is member i's Schnorr signature (limb-encoded, all
    /// zero when absent) over `compute_pot_approval_message(self, chain_id, version,
    /// proposal_hash)`. Every present signature must verify against the committed pubkey at its
    /// roster slot; multisig mode needs `threshold` of them, creator-only mode needs slot 0.
    /// Distinct signers are structural (one slot per member). Then the pot slots the executor
    /// names in `funded` are consumed terminally (the guard against post-payout refunds; the
    /// settle nullifier guards a second payout). With at most `DIRECT_PAYOUT_MAX` non-zero
    /// shares every share is transferred to its member here; otherwise one PayoutNote per share
    /// is minted for the member to pull via `claim_payout`. `funded` is a hint: naming an empty
    /// slot fails the proof, and leaving a funded slot out only shrinks the total the signed
    /// amounts must match, so that slot's money stays refundable to its member.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn distribute(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        executor: AztecAddress,
        amounts: [u128; MAX_MEMBERS],
        funded: [bool; MAX_MEMBERS],
        signatures: [[Field; 4]; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let (mode, threshold, member_count, expires_at) = unpack_config_data(config.data);
        let _ = checked_member_index(
            config,
            members,
            signer_pk_x,
            signer_pk_y,
            executor,
            member_count,
        );
        for i in 0..MAX_MEMBERS {
            if i >= member_count {
                assert(amounts[i] == 0, "padding amount");
            }
        }

        let proposal_hash = compute_proposal_hash(amounts);
        let msg = compute_pot_approval_message(
            self.address,
            self.context.chain_id(),
            self.context.version(),
            proposal_hash,
        );
        let mut count: u32 = 0;
        let mut creator_signed = false;
        for i in 0..MAX_MEMBERS {
            let present = sig_limbs_present(signatures[i]);
            let in_roster = i < member_count;
            // Padding slots hold zero coordinates, which are not a curve point; the generator
            // stands in so the (unused) verification below stays well-formed.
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

        // Terminal pot pop of the named slots: read + nullify with no replacement.
        let mut total: u128 = 0;
        for i in 0..MAX_MEMBERS {
            if funded[i] {
                assert(i < member_count, "funded slot outside roster");
                let confirmed_pot: ConfirmedNote<PotNote> = get_raw_note(
                    self.context,
                    Option::none(),
                    self.storage.pots.at(i as Field).get_storage_slot(),
                );
                destroy_note(self.context, confirmed_pot);
                total += confirmed_pot.note.total;
            }
        }
        assert(total > 0, "empty pot");

        let mut payout_sum: u128 = 0;
        for i in 0..MAX_MEMBERS {
            payout_sum += amounts[i];
        }
        assert(payout_sum == total, "amounts must sum to the pot");

        privately_check_timestamp(Comparator.LTE, expires_at, self.context);

        let mut shares: u32 = 0;
        for i in 0..MAX_MEMBERS {
            if (i < member_count) & (amounts[i] > 0) {
                shares += 1;
            }
        }
        let direct = shares <= DIRECT_PAYOUT_MAX;
        for i in 0..MAX_MEMBERS {
            if (i < member_count) & (amounts[i] > 0) {
                if direct {
                    // A pot escrows no memo, so its payouts carry none.
                    transfer(
                        self.address,
                        members[i],
                        amounts[i],
                        config.token_address,
                        [0; OxideToken::TRANSFER_META_LEN],
                        self.context,
                    );
                } else {
                    self.storage
                        .payouts
                        .at(self.address)
                        .insert(PayoutNote { member_index: i as Field, amount: amounts[i] })
                        .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
                }
            }
        }

        // Off-chain settle probe, same trick as the other paylink flavors' claim status.
        let settle = Poseidon2::hash([SETTLE_NULLIFIER_SEP, self.address.to_field()], 2);
        self.context.push_nullifier_unsafe(settle);
    }

    /// Pulls the caller's decided share from a payout too wide to transfer directly. No expiry
    /// gate — a payout decided in time stays claimable forever.
    #[authorize_once("member", "authwit_nonce")]
    #[external("private")]
    fn claim_payout(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        member: AztecAddress,
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let (_, _, member_count, _) = unpack_config_data(config.data);
        let idx =
            checked_member_index(config, members, signer_pk_x, signer_pk_y, member, member_count);

        let options = NoteGetterOptions::new()
            .select(PayoutNote::properties().member_index, Comparator.EQ, idx as Field)
            .set_limit(1);
        let payouts = self.storage.payouts.at(self.address).pop_notes(options);
        assert(payouts.len() == 1, "no payout for member");
        let amount = payouts.get_unchecked(0).amount;

        // A pot escrows no memo, so its payouts carry none.
        transfer(
            self.address,
            member,
            amount,
            config.token_address,
            [0; OxideToken::TRANSFER_META_LEN],
            self.context,
        );
    }

    // =============================================
    // REFUND
    // =============================================

    /// Post-expiry only, in either payout mode: reclaims the caller's own contributions.
    /// Decrementing the member's pot slot keeps it honest as their running total and excludes
    /// refunds after a payout (the slot is gone). Pops at most REFUND_BATCH contribution notes —
    /// call again for the rest.
    #[authorize_once("member", "authwit_nonce")]
    #[external("private")]
    fn refund(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        member: AztecAddress,
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let (_, _, member_count, expires_at) = unpack_config_data(config.data);
        let idx =
            checked_member_index(config, members, signer_pk_x, signer_pk_y, member, member_count);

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

        self.storage
            .pots
            .at(idx as Field)
            .replace(|p| PotNote { total: p.total - refunded }, self.address)
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));

        transfer(
            self.address,
            member,
            refunded,
            config.token_address,
            [0; OxideToken::TRANSFER_META_LEN],
            self.context,
        );
    }

    // =============================================
    // UTILITY VIEWS
    // =============================================

    #[external("utility")]
    unconstrained fn sync_config() -> pub SplitConfigNote {
        assert_is_initialized_utility(self.context);
        self.storage.config.view_note()
    }

    /// The sum of the live pot slots: zero before the first contribution and again once
    /// `distribute` has consumed them — probe the settle nullifier to tell the two apart.
    #[external("utility")]
    unconstrained fn pot_total() -> pub u128 {
        assert_is_initialized_utility(self.context);
        let mut total: u128 = 0;
        for i in 0..MAX_MEMBERS {
            let slot = self.storage.pots.at(i as Field);
            if slot.is_initialized() {
                total += slot.view_note().total;
            }
        }
        total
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

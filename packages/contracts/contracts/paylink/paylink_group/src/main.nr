use aztec::macros::aztec;

/// Long-running shared balance for a fixed member set. Members contribute whenever; payouts are
/// repeated and partial, authorized off-chain by `threshold` member signatures (multisig mode) or
/// by the creator alone (creator-only mode).
///
/// Closing stops money going IN, not money going OUT: it bars further contributions and nothing
/// else. Payouts keep working until the balance is drained, so a close whose legs leave a residual
/// is not fatal — the members pay the remainder out afterwards. Nothing on chain forces a close to
/// drain, so making an under-draining close recoverable is the only way to keep funds from being
/// stranded permanently.
///
/// Two departures from the shared pot (`paylink_split`), both because a group is not terminal:
/// the escrow's own token balance is the truth — there is no pot note, so contributions never
/// serialize against each other or against payouts — and replay protection is a per-proposal
/// nullifier rather than an exact-sum check, so a payout that repeats an earlier one only needs a
/// fresh client salt.
#[aztec]
pub contract PaylinkGroup {
    use aztec::{
        history::nullifier::assert_nullifier_did_not_exist_by,
        macros::{functions::{authorize_once, external}, storage::storage},
        messages::delivery::MessageDelivery,
        note::note_viewer_options::NoteViewerOptions,
        oracle::nullifiers::check_nullifier_exists,
        protocol::{address::AztecAddress, hash::compute_siloed_nullifier},
        state_vars::{Owned, PrivateSet, SinglePrivateImmutable, StateVariable},
    };

    use aztec::macros::functions::initialization_utils::{
        assert_is_initialized_private, assert_is_initialized_utility,
        mark_as_initialized_from_private_initializer,
    };

    use oxide_token_contract::OxideToken;
    use paylink_note::transfer;
    use split_link_note::{
        checked_member_index, compute_group_approval_message, compute_group_proposal_hash,
        compute_members_hash, ContributionNote, group_close_nullifier, group_terminal_nullifier,
        is_valid_signer_pubkey, MAX_MEMBERS, MAX_PAYOUT_LEGS, MODE_CREATOR_ONLY, MODE_MULTISIG,
        pack_group_config_data, PayoutLedgerNote, pot_signature_valid, sig_limbs_present,
        SplitConfigNote, unpack_group_config_data,
    };
    use std::embedded_curve_ops::EmbeddedCurvePoint;

    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<SplitConfigNote, Context>,
        contributions: Owned<PrivateSet<ContributionNote, Context>, Context>,
        payouts: Owned<PrivateSet<PayoutLedgerNote, Context>, Context>,
    }

    // =============================================
    // SETUP
    // =============================================

    /// Initializerless init (initHash = 0): the escrow address is a pure function of the link's key
    /// material, so the member set binds via the config note, not the address. Roster slot 0 is the
    /// creator. Each member's Grumpkin signing pubkey is committed alongside their address. No
    /// expiry — a group ends only by `payout` with `is_close`.
    #[external("private")]
    fn setup(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        member_count: u32,
        mode: u32,
        threshold: u32,
        token_address: AztecAddress,
    ) {
        assert((member_count >= 2) & (member_count <= MAX_MEMBERS), "bad member count");
        assert((mode == MODE_MULTISIG) | (mode == MODE_CREATOR_ONLY), "bad mode");
        assert((threshold >= 1) & (threshold <= member_count), "bad threshold");
        assert((mode == MODE_MULTISIG) | (threshold == 1), "creator-only threshold must be 1");
        assert(!token_address.is_zero(), "token required");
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
            data: pack_group_config_data(mode, threshold, member_count),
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
    // CONTRIBUTE
    // =============================================

    /// Any member adds any amount, any number of times. Nothing shared is replaced, so two
    /// contributions never race — the only state written is one fresh ledger note plus the token
    /// pull.
    #[authorize_once("funder", "authwit_nonce")]
    #[external("private")]
    fn contribute(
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
        let (_, _, member_count) = unpack_group_config_data(config.data);
        let idx =
            checked_member_index(config, members, signer_pk_x, signer_pk_y, funder, member_count);

        // The only gate a close imposes. Aztec cannot privately prove a nullifier is absent at
        // execution time, so this is an anchor-block proof: a contribution anchored before a close
        // lands can still mine after it. That adds money to a closed group, which the members can
        // still pay back out — the failure mode is untidy, not lossy.
        assert_nullifier_did_not_exist_by(
            self.context.get_anchor_block_header(),
            compute_siloed_nullifier(self.address, group_close_nullifier(self.address)),
        );

        self.storage
            .contributions
            .at(self.address)
            .insert(ContributionNote { member_index: idx as Field, amount })
            .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));

        // `transfer_nonce` is separate from `authwit_nonce` because the latter must be zero when a
        // member contributes from their own account, while the pull's authwit hash must still vary —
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
    // PAYOUT
    // =============================================

    /// Pays `amounts[i]` to roster slot `recipients[i]` for every leg with a non-zero amount, and
    /// with `is_close` also bars further contributions. A close needs no legs; an ordinary payout
    /// needs at least one. `signatures[i]` is member i's Schnorr
    /// signature (limb-encoded, all zero when absent) over
    /// `compute_group_approval_message(self, chain_id, version, proposal_hash)`; multisig mode
    /// needs `threshold` of them, creator-only mode needs slot 0's. The proposal hash covers the
    /// legs, the client salt, and `is_close`, so a payout signature can never be executed as a
    /// close.
    ///
    /// The emitted nullifier is the proposal's when paying out and the group's terminal marker when
    /// closing, so a signed proposal executes at most once and a group closes at most once. A
    /// closed group still pays out: the marker gates `contribute` alone.
    #[authorize_once("executor", "authwit_nonce")]
    #[external("private")]
    fn payout(
        members: [AztecAddress; MAX_MEMBERS],
        signer_pk_x: [Field; MAX_MEMBERS],
        signer_pk_y: [Field; MAX_MEMBERS],
        executor: AztecAddress,
        recipients: [u32; MAX_MEMBERS],
        amounts: [u128; MAX_MEMBERS],
        salt: Field,
        is_close: bool,
        signatures: [[Field; 4]; MAX_MEMBERS],
        authwit_nonce: Field,
    ) {
        assert_is_initialized_private(self.context);
        let config = self.storage.config.get_note();
        let (mode, threshold, member_count) = unpack_group_config_data(config.data);
        let _ = checked_member_index(
            config,
            members,
            signer_pk_x,
            signer_pk_y,
            executor,
            member_count,
        );

        // v1 pays members only, one leg per member, in canonical form: active legs packed at the
        // front with strictly increasing recipient slots and positive amounts. That makes the legs
        // a bijection with the roster-ordered amount vector the XMTP rail gossips, so a proposal
        // hashes the same whichever form a signer built it from.
        let mut legs: u32 = 0;
        for i in 0..MAX_MEMBERS {
            if amounts[i] > 0 {
                legs += 1;
            }
        }
        // A close may carry no legs at all: a group drained to zero by earlier payouts still has to
        // be able to stop accepting contributions. An ordinary payout with nothing to pay is a
        // no-op and stays rejected.
        assert(is_close | (legs > 0), "no payout legs");
        assert(legs <= MAX_PAYOUT_LEGS, "too many payout legs");
        for i in 0..MAX_MEMBERS {
            if i < legs {
                assert(amounts[i] > 0, "payout legs must be packed");
                assert(recipients[i] < member_count, "recipient outside roster");
                if i > 0 {
                    assert(recipients[i] > recipients[i - 1], "recipients must strictly increase");
                }
            } else {
                assert(recipients[i] == 0, "padding recipient must be zero");
            }
        }

        let proposal_hash = compute_group_proposal_hash(recipients, amounts, salt, is_close);
        let msg = compute_group_approval_message(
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

        // Deliberately NOT gated on the close marker: payouts continue after a close until the
        // balance is drained, which is what makes an under-draining close recoverable. A second
        // close still fails, because it re-emits this same zero-tagged marker as a duplicate.
        self.context.push_nullifier_unsafe(group_terminal_nullifier(
            self.address,
            proposal_hash,
            is_close,
        ));

        // The escrow's token notes are the balance: a payout beyond them reverts inside the token.
        for i in 0..MAX_MEMBERS {
            if amounts[i] > 0 {
                let recipient = members[recipients[i]];
                transfer(self.address, recipient, amounts[i], config.token_address, self.context);
                self.storage
                    .payouts
                    .at(self.address)
                    .insert(PayoutLedgerNote {
                        member_index: recipients[i] as Field,
                        amount: amounts[i],
                        proposal_hash,
                    })
                    .deliver(MessageDelivery::onchain_constrained().with_sender(self.address));
            }
        }
    }

    // =============================================
    // UTILITY VIEWS
    // =============================================

    #[external("utility")]
    unconstrained fn sync_config() -> pub SplitConfigNote {
        assert_is_initialized_utility(self.context);
        self.storage.config.view_note()
    }

    /// "Accepts no further contributions" — NOT "finished". A closed group keeps paying out until
    /// its balance is drained.
    #[external("utility")]
    unconstrained fn is_closed() -> pub bool {
        assert_is_initialized_utility(self.context);
        check_nullifier_exists(group_close_nullifier(self.context.this_address()))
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
    unconstrained fn view_payouts(
        page_index: u32,
    ) -> pub ([Field; MAX_MEMBERS], [u128; MAX_MEMBERS], [Field; MAX_MEMBERS], bool) {
        assert_is_initialized_utility(self.context);
        let options =
            NoteViewerOptions::new().set_limit(MAX_MEMBERS).set_offset(page_index * MAX_MEMBERS);
        let notes = self.storage.payouts.at(self.context.this_address()).view_notes(options);
        let mut indices: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
        let mut amounts: [u128; MAX_MEMBERS] = [0; MAX_MEMBERS];
        let mut proposals: [Field; MAX_MEMBERS] = [0; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if i < notes.len() {
                indices[i] = notes.get_unchecked(i).member_index;
                amounts[i] = notes.get_unchecked(i).amount;
                proposals[i] = notes.get_unchecked(i).proposal_hash;
            }
        }
        (indices, amounts, proposals, notes.len() == options.limit)
    }
}

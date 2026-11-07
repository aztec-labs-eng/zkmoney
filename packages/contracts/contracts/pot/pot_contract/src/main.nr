use aztec::macros::aztec;

mod test;

/// A private escrow a group of friends pays into. Nothing is set up on chain but `open`. Each
/// friend claims an invite by joining with at least the minimum contribution, and every unit
/// contributed is one share. A proposal pays from the pot as a whole once `threshold` members
/// approve, each in their own transaction. The funds stay in until the pot expires; then anyone can
/// close it down, which counts every member's shares, and refund a member their shares' part of
/// what is left.
///
/// A member who joins or contributes accepts the payouts already made. A share costs one unit
/// whatever the pot has spent, so every share bears the same part of every payout, including
/// payouts made before it existed.
///
/// An invite's link is all it takes to join, with any account. So whoever made the links, or anyone
/// a link leaks to, can join accounts of their own until they reach `threshold` alone, then pay
/// the pot to themselves. Every holder of the pot's keys sees which invites are claimed and by
/// which account, but not who holds the rest: a member is safe from this only once every invite is
/// claimed by someone they know.
///
/// TODO: Solve the above by binding each invite to its invitee, so the creator cannot claim links:
/// https://linear.app/aztec-labs/issue/OX-2426
///
/// Every member holds the pot's privacy keys, and its address commits to a message-signing key no
/// one holds (`potKeys.ts` in `@obsidion/sdk`). A constrained note is found through the handshake
/// its tag comes from. An interactive handshake announces nothing, so only whoever signed it as the
/// recipient finds its notes: a member who could sign as the pot could hide a note the pot needs
/// from the rest, and then no one could close it down. With no signing key, every handshake to the
/// pot is announced, so every holder of its keys finds every note.
///
/// A join or contribution touches only the member's own note, sent on the member's own delivery
/// sequence, so members join in parallel. Runs, `close_down` and refunds send on the pot's own
/// sequence, so they land one per block per pot.
/// `approve` and `propose` touch neither.
#[aztec]
pub contract Pot {
    use aztec::{
        context::PrivateContext,
        macros::{
            events::event,
            functions::{authorize_once, external, internal, only_self},
            storage::storage,
        },
        messages::delivery::{
            MessageDelivery, OnchainConstrainedDelivery, OnchainUnconstrainedDelivery,
        },
        protocol::address::AztecAddress,
        state_vars::{Map, Owned, SinglePrivateImmutable, SinglePrivateMutable, SingleUseClaim},
    };
    use oxide_token_contract::OxideToken;
    use pot_lib::{
        approvals::count_approvers,
        config::{check_config, compute_link_invitee, PotConfig},
        MAX_MEMBERS,
        notes::{InvitesNote, RefundNote, ShareNote, StateNote},
        proposal::{check_proposal, Proposal},
        shares::refund as refund_amount,
    };

    global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;

    /// `tag` is the joiner's claim; wallets check it against the Registry before showing it.
    #[event]
    pub struct Joined {
        pub account: AztecAddress,
        pub amount: u128,
        pub tag: Field,
    }

    #[event]
    pub struct Contributed {
        pub account: AztecAddress,
        pub amount: u128,
    }

    #[event]
    pub struct Proposed {
        pub proposal_hash: Field,
        pub proposer: AztecAddress,
        pub salt: Field,
        pub valid_until: u64,
        pub recipient: AztecAddress,
        pub amount: u128,
    }

    #[event]
    pub struct Executed {
        pub proposal_hash: Field,
    }

    #[event]
    pub struct Refunded {
        pub account: AztecAddress,
        pub shares: u128,
        pub amount: u128,
    }

    /// Every note is the pot's. Everything else is a claim: a nullifier keyed by the pot's own
    /// key, pushed once and later proven to exist.
    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<PotConfig, Context>,
        invites: SinglePrivateImmutable<InvitesNote, Context>,
        state: SinglePrivateMutable<StateNote, Context>,
        /// Invitee -> the shares of the member who claimed it. Keyed by invite, so the pot's own
        /// invite list finds every member.
        shares: Map<Field, SinglePrivateMutable<ShareNote, Context>, Context>,
        /// Set by `close_down`.
        refunds: SinglePrivateImmutable<RefundNote, Context>,
        /// Invitee -> the invite is claimed, or burned by `close_down`.
        claimed_invites: Map<Field, Owned<SingleUseClaim<Context>, Context>, Context>,
        members: Map<AztecAddress, Owned<SingleUseClaim<Context>, Context>, Context>,
        /// Proposal hash -> member -> approved.
        approvals: Map<Field, Map<AztecAddress, Owned<SingleUseClaim<Context>, Context>, Context>, Context>,
        executed: Map<Field, Owned<SingleUseClaim<Context>, Context>, Context>,
    }

    /// The pot delivers to itself, tagged from itself, so every holder of its keys finds it.
    #[contract_library_method]
    fn to_pot(pot: AztecAddress) -> OnchainConstrainedDelivery {
        MessageDelivery::onchain_constrained().with_sender(pot)
    }

    /// To the pot on the sender's own sequence, so senders never wait on each other.
    #[contract_library_method]
    fn from_sender() -> OnchainConstrainedDelivery {
        MessageDelivery::onchain_constrained()
    }

    /// Off the constrained sequence. A sender can withhold such a message but not alter one, so
    /// nothing the pot needs is sent this way: an approver approves the hash of what it was shown.
    #[contract_library_method]
    fn to_pot_unconstrained(pot: AztecAddress) -> OnchainUnconstrainedDelivery {
        MessageDelivery::onchain_unconstrained().with_sender(pot)
    }

    #[contract_library_method]
    fn anchor_timestamp(context: &mut PrivateContext) -> u64 {
        context.get_anchor_block_header().timestamp()
    }

    /// From the expiry only `close_down` and refunds land.
    #[contract_library_method]
    fn before_expiry(context: &mut PrivateContext, expires_at: u64) {
        assert(anchor_timestamp(context) < expires_at, "pot has expired");
        context.set_expiration_timestamp(expires_at - 1);
    }

    // =============================================
    // OPEN AND JOIN
    // =============================================

    /// Checks the config and the invites and stores them. It adds no member: the creator joins
    /// with their own invite like everyone else. Anyone can send it, so the creator sends it before
    /// sharing the pot: until it lands, anyone holding the instance can open it on other terms.
    ///
    /// Not an `#[initializer]`: every other function already proves `open` ran, by reading the
    /// config note or a member claim, so the macro's init check would be a redundant nullifier
    /// read. Initializing `config` and `state` already makes `open` run once.
    #[external("private")]
    fn open(config: PotConfig, invites: [Field; MAX_MEMBERS]) {
        check_config(config, invites);
        before_expiry(self.context, config.expires_at);

        self.storage.config.initialize(config).deliver(to_pot(self.address));
        self.storage.invites.initialize(InvitesNote { invitees: invites }).deliver(to_pot(
            self.address,
        ));
        self.storage.state.initialize(StateNote { paid: 0 }, self.address).deliver(to_pot(
            self.address,
        ));
    }

    /// Claims the invite whose link carries `invite_secret` for `account`, with at least the
    /// minimum contribution. The account's authwit is the consent, so a sponsoring FPC can send
    /// it. The pot gives none, so it is never a member. An account joins once, so it holds at most
    /// one invite.
    #[authorize_once("account", "join_authwit_nonce")]
    #[external("private")]
    fn join(
        account: AztecAddress,
        invite_secret: Field,
        tag: Field,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_authwit_nonce: Field,
        join_authwit_nonce: Field,
    ) {
        let config = self.storage.config.get_note();
        before_expiry(self.context, config.expires_at);
        assert(amount >= config.min_contribution, "below the minimum contribution");
        assert(amount <= config.transfer_cap, "shares above the member cap");

        // TODO: bind each invite to its invitee, so the creator cannot claim links:
        // https://linear.app/aztec-labs/issue/OX-2426
        let invites = self.storage.invites.get_note().invitees;
        let invitee = compute_link_invitee(invite_secret);
        // A hash, so never the zero padding.
        let mut listed = false;
        for i in 0..MAX_MEMBERS {
            listed |= invites[i] == invitee;
        }
        assert(listed, "not invited");
        self.storage.claimed_invites.at(invitee).at(self.address).claim();

        self.storage.members.at(account).at(self.address).claim();
        self
            .storage
            .shares
            .at(invitee)
            .initialize(ShareNote { account, shares: amount }, self.address)
            .deliver(from_sender());
        // Unconstrained: the members are read from their share notes, so withholding this hides
        // only the tag.
        self.emit(Joined { account, amount, tag }).deliver_to(
            self.address,
            to_pot_unconstrained(self.address),
        );
        self.call(OxideToken::at(config.token).transfer(
            account,
            self.address,
            amount,
            meta,
            transfer_authwit_nonce,
        ));
    }

    /// Adds to a member's shares.
    #[authorize_once("account", "contribute_authwit_nonce")]
    #[external("private")]
    fn contribute(
        account: AztecAddress,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_authwit_nonce: Field,
        contribute_authwit_nonce: Field,
    ) {
        let config = self.storage.config.get_note();
        before_expiry(self.context, config.expires_at);
        assert(amount > 0, "amount required");

        // Safety: an account claims one invite, so only its own note names it.
        let invitee = unsafe { self.utility.call_self.invite_of(account) };
        self
            .storage
            .shares
            .at(invitee)
            .replace(
                |note: ShareNote| {
                    assert(note.account == account, "invite claimed by another member");
                    assert(
                        amount <= config.transfer_cap - note.shares,
                        "shares above the member cap",
                    );
                    ShareNote { account, shares: note.shares + amount }
                },
                self.address,
            )
            .deliver(from_sender());
        self.call(OxideToken::at(config.token).transfer(
            account,
            self.address,
            amount,
            meta,
            transfer_authwit_nonce,
        ));
        self.emit(Contributed { account, amount }).deliver_to(
            self.address,
            to_pot_unconstrained(self.address),
        );
    }

    // =============================================
    // PROPOSE, APPROVE, EXECUTE
    // =============================================

    /// Publishes a proposal and records it as the proposer's approval.
    #[authorize_once("member", "authwit_nonce")]
    #[external("private")]
    fn propose(member: AztecAddress, proposal: Proposal, authwit_nonce: Field) {
        check_proposal(proposal, self.address);
        assert(anchor_timestamp(self.context) < proposal.valid_until, "proposal has expired");
        let proposal_hash = proposal.hash();
        self.internal.record_approval(member, proposal_hash);

        self
            .emit(
                Proposed {
                    proposal_hash,
                    proposer: member,
                    salt: proposal.salt,
                    valid_until: proposal.valid_until,
                    recipient: proposal.recipient,
                    amount: proposal.amount,
                },
            )
            .deliver_to(self.address, to_pot_unconstrained(self.address));
    }

    /// An approval cannot be withdrawn; an unwanted proposal dies at its `valid_until`.
    #[authorize_once("member", "authwit_nonce")]
    #[external("private")]
    fn approve(member: AztecAddress, proposal_hash: Field, authwit_nonce: Field) {
        self.internal.record_approval(member, proposal_hash);
    }

    #[internal("private")]
    fn record_approval(member: AztecAddress, proposal_hash: Field) {
        self.storage.members.at(member).at(self.address).assert_claimed();
        self.storage.approvals.at(proposal_hash).at(member).at(self.address).claim();
    }

    /// Runs a proposal `threshold` members approved, once. Anyone can send it: the approvals fix
    /// the payment. Approvals exist only for members, and the approvers are distinct, so the count
    /// is of distinct members.
    #[external("private")]
    fn execute(proposal: Proposal, approvers: [AztecAddress; MAX_MEMBERS]) {
        check_proposal(proposal, self.address);
        let config = self.storage.config.get_note();
        before_expiry(self.context, config.expires_at);
        assert(anchor_timestamp(self.context) < proposal.valid_until, "proposal has expired");
        self.context.set_expiration_timestamp(proposal.valid_until - 1);

        let proposal_hash = proposal.hash();
        for i in 0..MAX_MEMBERS {
            if !approvers[i].is_zero() {
                self
                    .storage
                    .approvals
                    .at(proposal_hash)
                    .at(approvers[i])
                    .at(self.address)
                    .assert_claimed();
            }
        }
        assert(count_approvers(approvers) >= config.threshold as u32, "not enough approvals");

        let amount = proposal.amount;
        self
            .storage
            .state
            .replace(|state: StateNote| StateNote { paid: state.paid + amount }, self.address)
            .deliver(to_pot(self.address));
        self.storage.executed.at(proposal_hash).at(self.address).claim();

        self.call(OxideToken::at(config.token).transfer(
            self.address,
            proposal.recipient,
            amount,
            [0; TRANSFER_META_LEN],
            0,
        ));

        self.emit(Executed { proposal_hash }).deliver_to(self.address, to_pot(self.address));
    }

    // =============================================
    // CLOSE DOWN AND REFUND
    // =============================================

    /// Counts every member's shares once the pot expired. Refunds wait for it. Anyone can send it.
    #[external("private")]
    fn close_down() {
        let config = self.storage.config.get_note();
        assert(anchor_timestamp(self.context) >= config.expires_at, "pot has not expired");

        let state = self.storage.state.get_note();
        let paid = state.get_note().paid;
        state.deliver(to_pot(self.address));

        let total = self.call_self.count_shares();

        let balance = if paid < total { total - paid } else { 0 };
        self.storage.refunds.initialize(RefundNote { shares: total, balance }).deliver(to_pot(
            self.address,
        ));
    }

    /// Reads each claimed invite's note and burns each unclaimed invite. Its own call: inlined,
    /// `close_down` would push 20 nullifiers, past the limit of 16.
    #[external("private")]
    #[only_self]
    fn count_shares() -> u128 {
        let invites = self.storage.invites.get_note().invitees;
        // Safety: a wrong hint fails: an unclaimed invite has no note to read, and a claimed one
        // cannot be burned.
        let members = unsafe { self.utility.call_self.get_members() };
        let mut total: u128 = 0;
        for i in 0..MAX_MEMBERS {
            let invitee = invites[i];
            if members[i].is_some() {
                let share = self.storage.shares.at(invitee).get_note();
                total += share.get_note().shares;
                share.deliver(to_pot(self.address));
            } else if invitee != 0 {
                self.storage.claimed_invites.at(invitee).at(self.address).claim();
            }
        }
        total
    }

    /// Refunds every share of `account` once the pot is closed down: the floor of their part of
    /// the balance, so less than a unit per member stays in the pot. Anyone can send it: the funds
    /// go only to `account`.
    #[external("private")]
    fn refund(account: AztecAddress) {
        let config = self.storage.config.get_note();

        // Safety: an account claims one invite, so only its own note names it.
        let invitee = unsafe { self.utility.call_self.invite_of(account) };
        let mut held: u128 = 0;
        let held_out = &mut held;
        self
            .storage
            .shares
            .at(invitee)
            .replace(
                |note: ShareNote| {
                    assert(note.account == account, "invite claimed by another member");
                    *held_out = note.shares;
                    ShareNote { account, shares: 0 }
                },
                self.address,
            )
            .deliver(to_pot(self.address));
        let shares = held;
        assert(shares > 0, "nothing to refund");

        let refunds = self.storage.refunds.get_note();
        let amount = refund_amount(shares, refunds.shares, refunds.balance);

        if amount > 0 {
            self.call(OxideToken::at(config.token).transfer(
                self.address,
                account,
                amount,
                [0; TRANSFER_META_LEN],
                0,
            ));
        }
        self.emit(Refunded { account, shares, amount }).deliver_to(
            self.address,
            to_pot(self.address),
        );
    }

    // =============================================
    // UTILITIES
    // =============================================

    #[external("utility")]
    unconstrained fn get_config() -> PotConfig {
        self.storage.config.view_note()
    }

    /// Zero-padded.
    #[external("utility")]
    unconstrained fn get_invites() -> [Field; MAX_MEMBERS] {
        self.storage.invites.view_note().invitees
    }

    #[external("utility")]
    unconstrained fn get_state() -> StateNote {
        self.storage.state.view_note()
    }

    #[external("utility")]
    unconstrained fn is_closed_down() -> bool {
        self.storage.refunds.is_initialized()
    }

    #[external("utility")]
    unconstrained fn get_refunds() -> RefundNote {
        self.storage.refunds.view_note()
    }

    /// The share note under each of the pot's invites, none where the invite is unclaimed.
    #[external("utility")]
    unconstrained fn get_members() -> [Option<ShareNote>; MAX_MEMBERS] {
        let invites = self.storage.invites.view_note().invitees;
        let mut out = [Option::none(); MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if invites[i] != 0 {
                let share = self.storage.shares.at(invites[i]);
                if share.is_initialized() {
                    out[i] = Option::some(share.view_note());
                }
            }
        }
        out
    }

    /// The invite `account` claimed, zero if none. `contribute` and `refund` take it as a hint and
    /// check the note under it.
    #[external("utility")]
    unconstrained fn invite_of(account: AztecAddress) -> Field {
        let invites = self.storage.invites.view_note().invitees;
        let mut invitee = 0;
        for i in 0..MAX_MEMBERS {
            if invites[i] != 0 {
                let share = self.storage.shares.at(invites[i]);
                if share.is_initialized() {
                    if share.view_note().account == account {
                        invitee = invites[i];
                    }
                }
            }
        }
        invitee
    }

    #[external("utility")]
    unconstrained fn is_member(account: AztecAddress) -> bool {
        self.storage.members.at(account).at(self.address).has_claimed()
    }

    #[external("utility")]
    unconstrained fn approvals(
        proposal_hash: Field,
        accounts: [AztecAddress; MAX_MEMBERS],
    ) -> [bool; MAX_MEMBERS] {
        let mut out = [false; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if !accounts[i].is_zero() {
                out[i] = self
                    .storage
                    .approvals
                    .at(proposal_hash)
                    .at(accounts[i])
                    .at(self.address)
                    .has_claimed();
            }
        }
        out
    }

    #[external("utility")]
    unconstrained fn invite_claimed(invitee: Field) -> bool {
        self.storage.claimed_invites.at(invitee).at(self.address).has_claimed()
    }

    #[external("utility")]
    unconstrained fn executed(proposal_hash: Field) -> bool {
        self.storage.executed.at(proposal_hash).at(self.address).has_claimed()
    }
}

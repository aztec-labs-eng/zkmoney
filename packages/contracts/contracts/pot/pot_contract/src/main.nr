use aztec::macros::aztec;

mod test;

/// A private escrow a group of friends pays into. Nothing is set up on chain but `open`. Each
/// friend claims an invite by joining with at least the minimum contribution, and every unit
/// contributed is one share. A proposal pays from the pot as a whole once `threshold` members
/// approve, each in their own transaction. The funds stay in until a proposal closes the pot or it
/// expires; then anyone can close it down, which finalizes every member's shares, and refund a
/// member their shares' part of what is left.
///
/// A member who joins or contributes accepts the payouts already made. A share costs one unit
/// whatever the pot has spent, so every share bears the same part of every payout, including
/// payouts made before it existed.
///
/// A join or contribution touches only the member's own note, sent on the member's own delivery
/// sequence, so members join in parallel. It does not read the pot's state either, so a pot a
/// proposal closed still takes joins and contributions until it is closed down. Runs, `close_down`
/// and refunds share the pot's state and its sequence, so they land one per block per pot.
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
        config::{check_config, compute_invites_hash, compute_link_invitee, PotConfig},
        MAX_INVITES,
        MAX_MEMBERS,
        MAX_PAYMENTS,
        notes::{RefundNote, ShareNote, StateNote},
        proposal::{check_proposal, Payment, Proposal},
        shares::{MAX_MEMBER_SHARES, refund as refund_amount},
    };

    global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;

    /// The slots one `finalize_shares` call takes: the creator's and five invites, then the other
    /// five.
    global FRAME: u32 = 6;

    #[event]
    pub struct Invites {
        pub invites: [Field; MAX_INVITES],
    }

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
        pub close: bool,
        pub payments: [Payment; MAX_PAYMENTS],
    }

    #[event]
    pub struct Executed {
        pub proposal_hash: Field,
    }

    #[event]
    pub struct Withdrawn {
        pub account: AztecAddress,
        pub shares: u128,
        pub amount: u128,
    }

    /// Every note is the pot's. Everything else is a claim: a nullifier keyed by the pot's own
    /// key, pushed once and later proven to exist.
    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<PotConfig, Context>,
        state: SinglePrivateMutable<StateNote, Context>,
        shares: Map<AztecAddress, SinglePrivateMutable<ShareNote, Context>, Context>,
        /// Set by `close_down`.
        refunds: SinglePrivateMutable<RefundNote, Context>,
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

    /// Checks the config and the invites, publishes the invites, and adds the creator as a member
    /// with `amount`. The creator's transfer authwit is the consent. The creator sends it before
    /// sharing the pot: until it lands, anyone holding the instance can open it on other terms.
    ///
    /// Not an `#[initializer]`: every other function already proves `open` ran, by reading the
    /// config note or a member claim, so the macro's init check would be a redundant nullifier
    /// read. Initializing `config` and `state` already makes `open` run once.
    #[external("private")]
    fn open(
        config: PotConfig,
        invites: [Field; MAX_INVITES],
        tag: Field,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_authwit_nonce: Field,
    ) {
        assert(
            compute_invites_hash(invites) == config.invites_hash,
            "invites do not match this pot",
        );
        check_config(config, invites);
        before_expiry(self.context, config.expires_at);
        assert(amount >= config.min_contribution, "below the minimum contribution");

        self.storage.config.initialize(config).deliver(to_pot(self.address));
        self.storage.state.initialize(StateNote { closed: false, paid: 0 }, self.address).deliver(
            to_pot(self.address),
        );

        self.emit(Invites { invites }).deliver_to(self.address, to_pot(self.address));

        self.internal.add_member(config.creator, 0, amount, tag);
        self.call(OxideToken::at(config.token).transfer(
            config.creator,
            self.address,
            amount,
            meta,
            transfer_authwit_nonce,
        ));
    }

    /// Claims the invite whose link carries `invite_secret` for `account`, with at least the
    /// minimum contribution. `invites` are the pot's, as its `Invites` events carry them. The
    /// account's authwit is the consent, so a sponsoring FPC can send it. The pot gives none, so it
    /// is never a member.
    #[authorize_once("account", "join_authwit_nonce")]
    #[external("private")]
    fn join(
        account: AztecAddress,
        invite_secret: Field,
        invites: [Field; MAX_INVITES],
        tag: Field,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_authwit_nonce: Field,
        join_authwit_nonce: Field,
    ) {
        let config = self.storage.config.get_note();
        before_expiry(self.context, config.expires_at);
        assert(amount >= config.min_contribution, "below the minimum contribution");
        assert(
            compute_invites_hash(invites) == config.invites_hash,
            "invites do not match this pot",
        );

        let invitee = compute_link_invitee(invite_secret);
        // A hash, so never the zero padding.
        let mut listed = false;
        for i in 0..MAX_INVITES {
            listed |= invites[i] == invitee;
        }
        assert(listed, "not invited");
        self.storage.claimed_invites.at(invitee).at(self.address).claim();

        self.internal.add_member(account, invitee, amount, tag);
        self.call(OxideToken::at(config.token).transfer(
            account,
            self.address,
            amount,
            meta,
            transfer_authwit_nonce,
        ));
    }

    /// An account is added once, so it holds at most one invite. Its shares open with the buy-in.
    #[internal("private")]
    fn add_member(account: AztecAddress, invitee: Field, amount: u128, tag: Field) {
        assert(amount <= MAX_MEMBER_SHARES, "shares above the member cap");
        self.storage.members.at(account).at(self.address).claim();
        self
            .storage
            .shares
            .at(account)
            .initialize(
                ShareNote { account, invitee, shares: amount, finalized: false },
                self.address,
            )
            .deliver(from_sender());
        self.emit(Joined { account, amount, tag }).deliver_to(
            self.address,
            to_pot_unconstrained(self.address),
        );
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

        self
            .storage
            .shares
            .at(account)
            .replace(
                |note: ShareNote| {
                    assert(!note.finalized, "pot is closed down");
                    assert(
                        amount <= MAX_MEMBER_SHARES - note.shares,
                        "shares above the member cap",
                    );
                    ShareNote {
                        account: note.account,
                        invitee: note.invitee,
                        shares: note.shares + amount,
                        finalized: false,
                    }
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
        let _ = check_proposal(proposal, self.address);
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
                    close: proposal.close,
                    payments: proposal.payments,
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
    /// every payment.
    #[external("private")]
    fn execute(proposal: Proposal, approvers: [AztecAddress; MAX_MEMBERS]) {
        let paid = check_proposal(proposal, self.address);
        let config = self.storage.config.get_note();
        before_expiry(self.context, config.expires_at);
        assert(anchor_timestamp(self.context) < proposal.valid_until, "proposal has expired");
        self.context.set_expiration_timestamp(proposal.valid_until - 1);

        let proposal_hash = proposal.hash();
        let approvals = self.call_self.count_approvals(proposal_hash, approvers);
        assert(approvals >= config.threshold as u32, "not enough approvals");

        let close = proposal.close;
        self
            .storage
            .state
            .replace(
                |state: StateNote| {
                    assert(!state.closed, "pot is closed");
                    StateNote { closed: close, paid: state.paid + paid }
                },
                self.address,
            )
            .deliver(to_pot(self.address));
        self.storage.executed.at(proposal_hash).at(self.address).claim();

        for i in 0..MAX_PAYMENTS {
            let payment = proposal.payments[i];
            if !payment.recipient.is_zero() {
                self.call(OxideToken::at(config.token).transfer(
                    self.address,
                    payment.recipient,
                    payment.amount,
                    [0; TRANSFER_META_LEN],
                    0,
                ));
            }
        }

        self.emit(Executed { proposal_hash }).deliver_to(self.address, to_pot(self.address));
    }

    /// Proves each approver's approval. Approvals exist only for members, and the approvers are
    /// distinct, so the count is of distinct members. Its own call: sixteen approval reads, each a
    /// nullifier read, beside `execute`'s constrained deliveries would pass the limit of 16.
    #[external("private")]
    #[only_self]
    fn count_approvals(proposal_hash: Field, approvers: [AztecAddress; MAX_MEMBERS]) -> u32 {
        let count = count_approvers(approvers);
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
        count
    }

    // =============================================
    // CLOSE DOWN AND REFUND
    // =============================================

    /// Finalizes every member's shares and closes the pot, once a proposal closed it or it expired.
    /// Refunds wait for it. Anyone can send it. `members[0]` is the creator and `members[i + 1]`
    /// the account that claimed `invites[i]`, zero if none did. Each member's note is finalized
    /// under the invite it claimed and each unclaimed invite is burned, so leaving a member out
    /// means burning their claimed invite, which fails. Runs may spend tokens sent to the pot from
    /// outside, so the balance stops at zero.
    #[external("private")]
    fn close_down(members: [AztecAddress; MAX_MEMBERS], invites: [Field; MAX_INVITES]) {
        let config = self.storage.config.get_note();
        assert(
            compute_invites_hash(invites) == config.invites_hash,
            "invites do not match this pot",
        );
        assert(members[0] == config.creator, "the creator comes first");
        let expired = anchor_timestamp(self.context) >= config.expires_at;

        let mut paid: u128 = 0;
        let paid_out = &mut paid;
        self
            .storage
            .state
            .replace(
                |state: StateNote| {
                    assert(state.closed | expired, "pot is open");
                    *paid_out = state.paid;
                    StateNote { closed: true, paid: state.paid }
                },
                self.address,
            )
            .deliver(to_pot(self.address));

        let mut first_members = [AztecAddress::zero(); FRAME];
        let mut first_invitees = [0; FRAME];
        let mut rest_members = [AztecAddress::zero(); FRAME];
        let mut rest_invitees = [0; FRAME];
        first_members[0] = members[0];
        for i in 0..MAX_INVITES {
            // Padding holds nobody, so the creator is listed once.
            assert((invites[i] != 0) | members[i + 1].is_zero(), "member past the invites");
            if i + 1 < FRAME {
                first_members[i + 1] = members[i + 1];
                first_invitees[i + 1] = invites[i];
            } else {
                rest_members[i + 1 - FRAME] = members[i + 1];
                rest_invitees[i + 1 - FRAME] = invites[i];
            }
        }
        let total = self.call_self.finalize_shares(first_members, first_invitees)
            + self.call_self.finalize_shares(rest_members, rest_invitees);

        let balance = if paid < total { total - paid } else { 0 };
        self
            .storage
            .refunds
            .initialize(RefundNote { shares: total, balance }, self.address)
            .deliver(to_pot(self.address));
    }

    /// Finalizes or burns a frame of the roster and returns its shares. Its own call: eleven
    /// finalized notes, each a nullifier and a constrained delivery, would pass the limit of 16
    /// nullifiers.
    #[external("private")]
    #[only_self]
    fn finalize_shares(members: [AztecAddress; FRAME], invitees: [Field; FRAME]) -> u128 {
        let mut total: u128 = 0;
        for i in 0..FRAME {
            let account = members[i];
            let invitee = invitees[i];
            if !account.is_zero() {
                let mut held: u128 = 0;
                let held_out = &mut held;
                self
                    .storage
                    .shares
                    .at(account)
                    .replace(
                        |note: ShareNote| {
                            assert(note.invitee == invitee, "member listed under another invite");
                            assert(!note.finalized, "pot is closed down");
                            *held_out = note.shares;
                            ShareNote { account, invitee, shares: note.shares, finalized: true }
                        },
                        self.address,
                    )
                    .deliver(to_pot(self.address));
                total += held;
            } else if invitee != 0 {
                self.storage.claimed_invites.at(invitee).at(self.address).claim();
            }
        }
        total
    }

    /// Refunds every share of `account` once the pot is closed down: the floor of their part of
    /// the balance. Anyone can send it: the funds go only to `account`.
    #[external("private")]
    fn refund(account: AztecAddress) {
        let config = self.storage.config.get_note();

        let mut held: u128 = 0;
        let held_out = &mut held;
        self
            .storage
            .shares
            .at(account)
            .replace(
                |note: ShareNote| {
                    assert(note.finalized, "pot is not closed down");
                    *held_out = note.shares;
                    ShareNote {
                        account: note.account,
                        invitee: note.invitee,
                        shares: 0,
                        finalized: true,
                    }
                },
                self.address,
            )
            .deliver(to_pot(self.address));
        let shares = held;
        assert(shares > 0, "nothing to refund");

        let mut refunded: u128 = 0;
        let refunded_out = &mut refunded;
        self
            .storage
            .refunds
            .replace(
                |refunds: RefundNote| {
                    let amount = refund_amount(shares, refunds.shares, refunds.balance);
                    *refunded_out = amount;
                    RefundNote {
                        shares: refunds.shares - shares,
                        balance: refunds.balance - amount,
                    }
                },
                self.address,
            )
            .deliver(to_pot(self.address));
        let amount = refunded;

        if amount > 0 {
            self.call(OxideToken::at(config.token).transfer(
                self.address,
                account,
                amount,
                [0; TRANSFER_META_LEN],
                0,
            ));
        }
        self.emit(Withdrawn { account, shares, amount }).deliver_to(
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

    #[external("utility")]
    unconstrained fn get_share(account: AztecAddress) -> ShareNote {
        self.storage.shares.at(account).view_note()
    }

    /// Zero for an account with no shares.
    #[external("utility")]
    unconstrained fn shares(accounts: [AztecAddress; MAX_MEMBERS]) -> [u128; MAX_MEMBERS] {
        let mut out = [0; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if !accounts[i].is_zero() {
                let note = self.storage.shares.at(accounts[i]);
                if note.is_initialized() {
                    out[i] = note.view_note().shares;
                }
            }
        }
        out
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

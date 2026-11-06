use aztec::macros::aztec;

mod test;

/// A private escrow a group of friends pays into. Nothing is set up on chain but `open`. Each
/// friend claims an invite by joining with at least the minimum contribution, and every unit
/// contributed is one share. A proposal pays from the pot as a whole once enough members approve,
/// each in their own transaction. The funds stay in until a proposal closes the pot or it expires;
/// then anyone can refund a member their shares' part of what is left.
///
/// A member who joins or contributes accepts the payouts already made. A share costs one unit
/// whatever the pot has spent, so every share bears the same part of every payout, including
/// payouts made before it existed.
///
/// Notes and the other constrained messages form one delivery sequence, so the calls that send
/// them land one per block per pot. `approve` and `propose` stay off it.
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
        approvals::{approval_met, count_approvers},
        config::{check_config, compute_invites_hash, compute_link_invitee, PotConfig},
        MAX_INVITES,
        MAX_MEMBERS,
        MAX_PAYMENTS,
        notes::{ShareNote, StateNote},
        proposal::{check_proposal, Payment, Proposal},
        shares::{MAX_SHARES, refund},
    };

    global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;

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
        /// Invitee -> the invite is claimed.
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

    /// Off the constrained sequence. A proposer can withhold a page but not alter one, so an
    /// approver approves the hash of what it was shown.
    #[contract_library_method]
    fn to_pot_unconstrained(pot: AztecAddress) -> OnchainUnconstrainedDelivery {
        MessageDelivery::onchain_unconstrained().with_sender(pot)
    }

    #[contract_library_method]
    fn anchor_timestamp(context: &mut PrivateContext) -> u64 {
        context.get_anchor_block_header().timestamp()
    }

    /// From the expiry only refunds land.
    #[contract_library_method]
    fn before_expiry(context: &mut PrivateContext, expires_at: u64) {
        assert(anchor_timestamp(context) < expires_at, "pot has expired");
        context.set_expiration_timestamp(expires_at - 1);
    }

    /// A contribution to an open pot: one share per unit. Only contributions add to the balance,
    /// so it never exceeds the shares, and the cap holds both.
    #[contract_library_method]
    fn add_shares(state: StateNote, amount: u128) -> StateNote {
        assert(!state.closed, "pot is closed");
        assert(amount <= MAX_SHARES - state.shares, "the pot is full");
        StateNote {
            members: state.members,
            closed: false,
            shares: state.shares + amount,
            balance: state.balance + amount,
        }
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
        transfer_nonce: Field,
    ) {
        assert(
            compute_invites_hash(invites) == config.invites_hash,
            "invites do not match this pot",
        );
        check_config(config, invites);
        before_expiry(self.context, config.expires_at);
        assert(amount >= config.min_contribution, "below the minimum contribution");
        assert(amount <= MAX_SHARES, "the pot is full");

        self.storage.config.initialize(config).deliver(to_pot(self.address));
        self
            .storage
            .state
            .initialize(
                StateNote { members: 1, closed: false, shares: amount, balance: amount },
                self.address,
            )
            .deliver(to_pot(self.address));

        self.emit(Invites { invites }).deliver_to(self.address, to_pot(self.address));

        self.internal.add_member(config.creator, amount, tag);
        self.call(OxideToken::at(config.token).transfer(
            config.creator,
            self.address,
            amount,
            meta,
            transfer_nonce,
        ));
    }

    /// Claims the invite whose link carries `invite_secret`, with at least the minimum
    /// contribution. `invites` are the pot's, as its `Invites` events carry them. The joiner's
    /// transfer authwit is the consent.
    #[external("private")]
    fn join(
        account: AztecAddress,
        invite_secret: Field,
        invites: [Field; MAX_INVITES],
        tag: Field,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_nonce: Field,
    ) {
        assert(!account.is_zero(), "account required");
        // The pot's transfer to itself needs no authwit and moves no funds.
        assert(account != self.address, "the pot cannot be a member");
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

        self
            .storage
            .state
            .replace(
                |state: StateNote| {
                    let state = add_shares(state, amount);
                    StateNote {
                        members: state.members + 1,
                        closed: false,
                        shares: state.shares,
                        balance: state.balance,
                    }
                },
                self.address,
            )
            .deliver(to_pot(self.address));

        self.internal.add_member(account, amount, tag);
        self.call(OxideToken::at(config.token).transfer(
            account,
            self.address,
            amount,
            meta,
            transfer_nonce,
        ));
    }

    /// An account is added once, so it holds at most one invite. Its shares open with the buy-in.
    #[internal("private")]
    fn add_member(account: AztecAddress, amount: u128, tag: Field) {
        self.storage.members.at(account).at(self.address).claim();
        self
            .storage
            .shares
            .at(account)
            .initialize(ShareNote { shares: amount }, self.address)
            .deliver(to_pot(self.address));
        self.emit(Joined { account, amount, tag }).deliver_to(self.address, to_pot(self.address));
    }

    /// Adds to a member's shares.
    #[external("private")]
    fn contribute(
        account: AztecAddress,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_nonce: Field,
    ) {
        let config = self.storage.config.get_note();
        before_expiry(self.context, config.expires_at);
        assert(amount > 0, "amount required");

        self
            .storage
            .state
            .replace(|state: StateNote| add_shares(state, amount), self.address)
            .deliver(to_pot(self.address));
        self
            .storage
            .shares
            .at(account)
            .replace(|note: ShareNote| ShareNote { shares: note.shares + amount }, self.address)
            .deliver(to_pot(self.address));
        self.call(OxideToken::at(config.token).transfer(
            account,
            self.address,
            amount,
            meta,
            transfer_nonce,
        ));
        self.emit(Contributed { account, amount }).deliver_to(self.address, to_pot(self.address));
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

    /// Runs an approved proposal, once. Anyone can send it: the approvals fix every payment.
    #[external("private")]
    fn execute(proposal: Proposal, approvers: [AztecAddress; MAX_MEMBERS]) {
        let paid = check_proposal(proposal, self.address);
        let config = self.storage.config.get_note();
        before_expiry(self.context, config.expires_at);
        assert(anchor_timestamp(self.context) < proposal.valid_until, "proposal has expired");
        self.context.set_expiration_timestamp(proposal.valid_until - 1);

        let proposal_hash = proposal.hash();
        let approvals = self.call_self.count_approvals(proposal_hash, approvers);
        let threshold = config.threshold;
        let close = proposal.close;
        self
            .storage
            .state
            .replace(
                |state: StateNote| {
                    assert(!state.closed, "pot is closed");
                    assert(
                        approval_met(approvals, threshold, state.members),
                        "not enough approvals",
                    );
                    assert(paid <= state.balance, "payments exceed the pot");
                    StateNote {
                        members: state.members,
                        closed: close,
                        shares: state.shares,
                        balance: state.balance - paid,
                    }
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
    // WITHDRAW
    // =============================================

    /// Refunds every share of `account` once the pot is closed or expired: the floor of their part
    /// of the balance. Anyone can send it: the funds go only to `account`.
    #[external("private")]
    fn withdraw(account: AztecAddress) {
        let config = self.storage.config.get_note();
        let expired = anchor_timestamp(self.context) >= config.expires_at;

        let mut held: u128 = 0;
        let held_out = &mut held;
        self
            .storage
            .shares
            .at(account)
            .replace(
                |note: ShareNote| {
                    *held_out = note.shares;
                    ShareNote { shares: 0 }
                },
                self.address,
            )
            .deliver(to_pot(self.address));
        let shares = held;
        assert(shares > 0, "nothing to withdraw");

        let mut refunded: u128 = 0;
        let refunded_out = &mut refunded;
        self
            .storage
            .state
            .replace(
                |state: StateNote| {
                    assert(state.closed | expired, "pot is open");
                    let amount = refund(shares, state.shares, state.balance);
                    *refunded_out = amount;
                    StateNote {
                        members: state.members,
                        closed: state.closed,
                        shares: state.shares - shares,
                        balance: state.balance - amount,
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

use aztec::macros::aztec;

mod test;

/// A private escrow a group of friends pays into. The address commits to the config and the
/// invites, so nothing is set up on chain but `open`. Each friend claims an invite by joining with
/// at least the minimum contribution; a proposal moves balances or pays from them once enough
/// members approve, each in their own transaction; once the pot closes, or from the refund date,
/// anyone can pay a balance out to its member.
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
        oracle::get_contract_instance::get_contract_instance,
        protocol::{address::AztecAddress, traits::ToField},
        state_vars::{Map, Owned, SinglePrivateImmutable, SinglePrivateMutable, SingleUseClaim},
    };
    use oxide_token_contract::OxideToken;
    use pot_lib::{
        approvals::{approval_met, count_approvers},
        CHANGES_PER_CALL,
        CHANGES_PER_EVENT,
        config::{check_config, compute_invites_hash, compute_link_invitee, PotConfig},
        INVITES_PER_EVENT,
        MAX_INVITES,
        MAX_MEMBERS,
        MAX_PAYMENTS,
        notes::{BalanceNote, StateNote},
        proposal::{Change, check_proposal, Payment, Proposal},
        window,
    };

    global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;
    global CHANGE_PAGES: u32 = (MAX_MEMBERS + CHANGES_PER_EVENT - 1) / CHANGES_PER_EVENT;

    #[event]
    pub struct Invites {
        pub invitees: [Field; INVITES_PER_EVENT],
        pub labels: [Field; INVITES_PER_EVENT],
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
    }

    #[event]
    pub struct ProposedChanges {
        pub proposal_hash: Field,
        pub changes: [Change; CHANGES_PER_EVENT],
    }

    #[event]
    pub struct ProposedPayments {
        pub proposal_hash: Field,
        pub payments: [Payment; MAX_PAYMENTS],
    }

    #[event]
    pub struct Executed {
        pub proposal_hash: Field,
    }

    #[event]
    pub struct Withdrawn {
        pub account: AztecAddress,
        pub amount: u128,
    }

    /// Every note is the pot's. Everything else is a claim: a nullifier keyed by the pot's own
    /// key, pushed once and later proven to exist.
    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<PotConfig, Context>,
        state: SinglePrivateMutable<StateNote, Context>,
        balances: Map<AztecAddress, SinglePrivateMutable<BalanceNote, Context>, Context>,
        /// Invitee -> the invite is claimed.
        claimed_invites: Map<Field, Owned<SingleUseClaim<Context>, Context>, Context>,
        members: Map<AztecAddress, Owned<SingleUseClaim<Context>, Context>, Context>,
        /// Proposal hash -> member -> approved.
        approvals: Map<Field, Map<AztecAddress, Owned<SingleUseClaim<Context>, Context>, Context>, Context>,
        executed: Map<Field, Owned<SingleUseClaim<Context>, Context>, Context>,
        /// Proves the close without replacing the state note, whose `closed` proves the pot open.
        closed: Owned<SingleUseClaim<Context>, Context>,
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

    /// From the refund date only withdrawals land.
    #[contract_library_method]
    fn before_refund_date(context: &mut PrivateContext, refund_at: u64) {
        assert(anchor_timestamp(context) < refund_at, "refund date has passed");
        context.set_expiration_timestamp(refund_at - 1);
    }

    // =============================================
    // OPEN AND JOIN
    // =============================================

    /// Checks the config and the invites against the address, publishes the invites, and seats the
    /// creator with `amount`. The creator's transfer authwit is the consent.
    #[external("private")]
    fn open(
        config: PotConfig,
        invitees: [Field; MAX_INVITES],
        labels: [Field; MAX_INVITES],
        tag: Field,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_nonce: Field,
    ) {
        assert(
            config.hash() == get_contract_instance(self.address).immutables_hash,
            "config does not match this pot",
        );
        assert(
            compute_invites_hash(invitees, labels) == config.invites_hash,
            "invites do not match this pot",
        );
        check_config(config, invitees, labels);
        before_refund_date(self.context, config.refund_at);
        assert(amount >= config.min_contribution, "below the minimum contribution");

        self.storage.config.initialize(config).deliver(to_pot(self.address));
        self
            .storage
            .state
            .initialize(StateNote { members: 1, closed: false }, self.address)
            .deliver(to_pot(self.address));

        self.call_self.publish_invites(invitees, labels);

        self.internal.seat(config.creator, amount, tag);
        self.call(OxideToken::at(config.token).transfer(
            config.creator,
            self.address,
            amount,
            meta,
            transfer_nonce,
        ));
    }

    /// Its own call, so its events' nullifiers, two each, get their own per-call limit of 16.
    #[external("private")]
    #[only_self]
    fn publish_invites(invitees: [Field; MAX_INVITES], labels: [Field; MAX_INVITES]) {
        for page in 0..MAX_INVITES / INVITES_PER_EVENT {
            let first = page * INVITES_PER_EVENT;
            if invitees[first] != 0 {
                self
                    .emit(
                        Invites {
                            invitees: window(invitees, first),
                            labels: window(labels, first),
                        },
                    )
                    .deliver_to(self.address, to_pot(self.address));
            }
        }
    }

    /// Claims the tag invite naming `account`, or the link invite whose link carries
    /// `invite_secret`, with at least the minimum contribution. `invitees` and `labels` are the
    /// pot's invites, as its `Invites` events carry them. The joiner's transfer authwit is the
    /// consent.
    #[external("private")]
    fn join(
        account: AztecAddress,
        invite_secret: Field,
        invitees: [Field; MAX_INVITES],
        labels: [Field; MAX_INVITES],
        tag: Field,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_nonce: Field,
    ) {
        assert(!account.is_zero(), "account required");
        // The pot's transfer to itself needs no authwit and moves no funds.
        assert(account != self.address, "the pot cannot be a member");
        let config = self.storage.config.get_note();
        before_refund_date(self.context, config.refund_at);
        assert(amount >= config.min_contribution, "below the minimum contribution");
        assert(
            compute_invites_hash(invitees, labels) == config.invites_hash,
            "invites do not match this pot",
        );

        let invitee = if invite_secret == 0 {
            account.to_field()
        } else {
            compute_link_invitee(invite_secret)
        };
        // Committed invitees are distinct and non-zero; `invitee` is never zero.
        let mut listed = false;
        for i in 0..MAX_INVITES {
            listed |= invitees[i] == invitee;
        }
        assert(listed, "not invited");
        self.storage.claimed_invites.at(invitee).at(self.address).claim();

        self
            .storage
            .state
            .replace(
                |state: StateNote| {
                    assert(!state.closed, "pot is closed");
                    StateNote { members: state.members + 1, closed: false }
                },
                self.address,
            )
            .deliver(to_pot(self.address));

        self.internal.seat(account, amount, tag);
        self.call(OxideToken::at(config.token).transfer(
            account,
            self.address,
            amount,
            meta,
            transfer_nonce,
        ));
    }

    /// The member claim holds an account to one invite; the balance opens with the buy-in.
    #[internal("private")]
    fn seat(account: AztecAddress, amount: u128, tag: Field) {
        self.storage.members.at(account).at(self.address).claim();
        self.storage.balances.at(account).initialize(BalanceNote { amount }, self.address).deliver(
            to_pot(self.address),
        );
        self.emit(Joined { account, amount, tag }).deliver_to(self.address, to_pot(self.address));
    }

    /// Adds to a member's balance. Allowed after close: it stays withdrawable.
    #[external("private")]
    fn contribute(
        account: AztecAddress,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_nonce: Field,
    ) {
        let config = self.storage.config.get_note();
        before_refund_date(self.context, config.refund_at);
        assert(amount > 0, "amount required");

        self
            .storage
            .balances
            .at(account)
            .replace(
                |balance: BalanceNote| BalanceNote { amount: balance.amount + amount },
                self.address,
            )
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
                    close: proposal.close,
                },
            )
            .deliver_to(self.address, to_pot_unconstrained(self.address));

        let mut has_payment = false;
        for i in 0..MAX_PAYMENTS {
            has_payment |= !proposal.payments[i].recipient.is_zero();
        }
        if has_payment {
            self.emit(ProposedPayments { proposal_hash, payments: proposal.payments }).deliver_to(
                self.address,
                to_pot_unconstrained(self.address),
            );
        }

        for page in 0..CHANGE_PAGES {
            let first = page * CHANGES_PER_EVENT;
            if !proposal.changes[first].account.is_zero() {
                self
                    .emit(
                        ProposedChanges { proposal_hash, changes: window(proposal.changes, first) },
                    )
                    .deliver_to(self.address, to_pot_unconstrained(self.address));
            }
        }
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

    /// Runs an approved proposal, once. Anyone can send it: the approvals fix every change and
    /// payment.
    #[external("private")]
    fn execute(proposal: Proposal, approvers: [AztecAddress; MAX_MEMBERS]) {
        check_proposal(proposal, self.address);
        let config = self.storage.config.get_note();
        before_refund_date(self.context, config.refund_at);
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
                    StateNote { members: state.members, closed: close }
                },
                self.address,
            )
            .deliver(to_pot(self.address));
        self.storage.executed.at(proposal_hash).at(self.address).claim();

        for page in 0..MAX_MEMBERS / CHANGES_PER_CALL {
            let first = page * CHANGES_PER_CALL;
            if !proposal.changes[first].account.is_zero() {
                self.call_self.apply_changes(window(proposal.changes, first));
            }
        }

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

        if close {
            self.storage.closed.at(self.address).claim();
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

    /// `new = old + credit - debit`, never below zero. Only members have a balance to replace.
    #[external("private")]
    #[only_self]
    fn apply_changes(changes: [Change; CHANGES_PER_CALL]) {
        for i in 0..CHANGES_PER_CALL {
            let change = changes[i];
            if !change.account.is_zero() {
                self
                    .storage
                    .balances
                    .at(change.account)
                    .replace(
                        |balance: BalanceNote| {
                            assert(
                                balance.amount + change.credit >= change.debit,
                                "debit exceeds balance",
                            );
                            BalanceNote { amount: balance.amount + change.credit - change.debit }
                        },
                        self.address,
                    )
                    .deliver(to_pot(self.address));
            }
        }
    }

    // =============================================
    // WITHDRAW
    // =============================================

    /// Pays part of a balance to its member, once the pot is closed or from the refund date.
    /// Anyone can send it: the funds go only to `account`.
    #[external("private")]
    fn withdraw(account: AztecAddress, amount: u128) {
        let config = self.storage.config.get_note();
        if anchor_timestamp(self.context) < config.refund_at {
            self.storage.closed.at(self.address).assert_claimed();
        }
        assert(amount > 0, "amount required");
        self
            .storage
            .balances
            .at(account)
            .replace(
                |balance: BalanceNote| {
                    assert(amount <= balance.amount, "amount exceeds balance");
                    BalanceNote { amount: balance.amount - amount }
                },
                self.address,
            )
            .deliver(to_pot(self.address));
        self.call(OxideToken::at(config.token).transfer(
            self.address,
            account,
            amount,
            [0; TRANSFER_META_LEN],
            0,
        ));
        self.emit(Withdrawn { account, amount }).deliver_to(self.address, to_pot(self.address));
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

    /// Zero for an account with no balance.
    #[external("utility")]
    unconstrained fn balances(accounts: [AztecAddress; MAX_MEMBERS]) -> [u128; MAX_MEMBERS] {
        let mut out = [0; MAX_MEMBERS];
        for i in 0..MAX_MEMBERS {
            if !accounts[i].is_zero() {
                let balance = self.storage.balances.at(accounts[i]);
                if balance.is_initialized() {
                    out[i] = balance.view_note().amount;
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

    #[external("utility")]
    unconstrained fn is_closed() -> bool {
        self.storage.closed.at(self.address).has_claimed()
    }
}

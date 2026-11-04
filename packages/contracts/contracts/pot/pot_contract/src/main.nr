use aztec::macros::aztec;

mod test;

/// A private escrow a group of friends pays into. The address commits to the config and the rows,
/// so nothing is set up on chain but `open`. Each friend takes a row by joining with at least the
/// minimum contribution; a proposal moves balances or pays from them once enough members approve,
/// each in their own transaction; members withdraw once the pot closes, and from the refund date
/// anyone can push each balance to its member.
#[aztec]
pub contract Pot {
    use aztec::{
        context::PrivateContext,
        macros::{
            events::event,
            functions::{authorize_once, external, internal, only_self},
            storage::storage,
        },
        messages::delivery::{MessageDelivery, OnchainConstrainedDelivery},
        oracle::get_contract_instance::get_contract_instance,
        protocol::{address::AztecAddress, traits::{Deserialize, Serialize, ToField}},
        state_vars::{Map, Owned, SinglePrivateImmutable, SinglePrivateMutable, SingleUseClaim},
    };
    use oxide_token_contract::OxideToken;
    use pot_lib::{
        approvals::{approval_met, count_approvers},
        CHANGES_PER_EVENT,
        CHANGES_PER_FRAME,
        config::{check_config, compute_link_invitee, compute_rows_hash, PotConfig},
        MAX_MEMBERS,
        MAX_PAYMENTS,
        MAX_ROWS,
        notes::{BalanceNote, StateNote},
        proposal::{check_proposal, Proposal},
        ROWS_PER_EVENT,
        ROWS_PER_FRAME,
        window,
    };

    global TRANSFER_META_LEN: u32 = OxideToken::TRANSFER_META_LEN;
    global CHANGE_PAGES: u32 = (MAX_MEMBERS + CHANGES_PER_EVENT - 1) / CHANGES_PER_EVENT;

    #[derive(Deserialize, Eq, Serialize)]
    pub struct Change {
        pub account: AztecAddress,
        pub credit: u128,
        pub debit: u128,
    }

    #[derive(Deserialize, Eq, Serialize)]
    pub struct Payment {
        pub recipient: AztecAddress,
        pub amount: u128,
    }

    #[derive(Deserialize, Eq, Serialize)]
    pub struct RowStatus {
        pub exists: bool,
        pub claimed: bool,
    }

    #[event]
    pub struct Rows {
        pub invitees: [Field; ROWS_PER_EVENT],
        pub labels: [Field; ROWS_PER_EVENT],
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
        /// Invitee -> the row exists.
        rows: Map<Field, Owned<SingleUseClaim<Context>, Context>, Context>,
        /// Invitee -> the row is taken.
        claimed_rows: Map<Field, Owned<SingleUseClaim<Context>, Context>, Context>,
        members: Map<AztecAddress, Owned<SingleUseClaim<Context>, Context>, Context>,
        /// Proposal hash -> member -> approved.
        approvals: Map<Field, Map<AztecAddress, Owned<SingleUseClaim<Context>, Context>, Context>, Context>,
        executed: Map<Field, Owned<SingleUseClaim<Context>, Context>, Context>,
        closed: Owned<SingleUseClaim<Context>, Context>,
    }

    /// The pot delivers to itself, tagged from itself, so every holder of its keys finds it.
    #[contract_library_method]
    fn to_pot(pot: AztecAddress) -> OnchainConstrainedDelivery {
        MessageDelivery::onchain_constrained().with_sender(pot)
    }

    #[contract_library_method]
    fn anchor_timestamp(context: &mut PrivateContext) -> u64 {
        context.get_anchor_block_header().timestamp()
    }

    // =============================================
    // OPEN AND JOIN
    // =============================================

    /// Checks the config and the rows against the address, records them, and seats the creator
    /// with `amount`. The creator's transfer authwit is the consent.
    #[external("private")]
    fn open(
        config: PotConfig,
        invitees: [Field; MAX_ROWS],
        labels: [Field; MAX_ROWS],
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
            compute_rows_hash(invitees, labels) == config.rows_hash,
            "rows do not match this pot",
        );
        check_config(config, invitees, labels);
        assert(anchor_timestamp(self.context) < config.refund_at, "refund date has passed");
        self.context.set_expiration_timestamp(config.refund_at - 1);
        assert(amount >= config.min_contribution, "below the minimum contribution");

        self.storage.config.initialize(config).deliver(to_pot(self.address));
        self
            .storage
            .state
            .initialize(StateNote { members: 1, closed: false }, self.address)
            .deliver(to_pot(self.address));

        self.call_self.record_rows(window(invitees, 0), window(labels, 0));
        if (config.max_members as u32 - 1) > ROWS_PER_FRAME {
            self.call_self.record_rows(
                window(invitees, ROWS_PER_FRAME),
                window(labels, ROWS_PER_FRAME),
            );
        }

        self.internal.seat(config.creator, amount, tag);
        self.call(OxideToken::at(config.token).transfer(
            config.creator,
            self.address,
            amount,
            meta,
            transfer_nonce,
        ));
    }

    #[external("private")]
    #[only_self]
    fn record_rows(invitees: [Field; ROWS_PER_FRAME], labels: [Field; ROWS_PER_FRAME]) {
        for i in 0..ROWS_PER_FRAME {
            if invitees[i] != 0 {
                self.storage.rows.at(invitees[i]).at(self.address).claim();
            }
        }
        for page in 0..ROWS_PER_FRAME / ROWS_PER_EVENT {
            let first = page * ROWS_PER_EVENT;
            if invitees[first] != 0 {
                self
                    .emit(Rows { invitees: window(invitees, first), labels: window(labels, first) })
                    .deliver_to(self.address, to_pot(self.address));
            }
        }
    }

    /// Takes the row of `account` (a tag row, no secret) or of the link carrying `invite_secret`,
    /// with at least the minimum contribution. The joiner's transfer authwit is the consent.
    #[external("private")]
    fn join(
        account: AztecAddress,
        invite_secret: Field,
        tag: Field,
        amount: u128,
        meta: [Field; TRANSFER_META_LEN],
        transfer_nonce: Field,
    ) {
        assert(!account.is_zero(), "account required");
        // The pot's transfer to itself needs no authwit and moves no funds.
        assert(account != self.address, "the pot cannot be a member");
        let config = self.storage.config.get_note();
        assert(anchor_timestamp(self.context) < config.refund_at, "refund date has passed");
        self.context.set_expiration_timestamp(config.refund_at - 1);
        assert(amount >= config.min_contribution, "below the minimum contribution");

        let invitee = if invite_secret == 0 {
            account.to_field()
        } else {
            compute_link_invitee(invite_secret)
        };
        self.storage.rows.at(invitee).at(self.address).assert_claimed();
        self.storage.claimed_rows.at(invitee).at(self.address).claim();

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

    /// The member claim makes an account take one row; the balance opens with the buy-in.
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
        assert(anchor_timestamp(self.context) < config.refund_at, "refund date has passed");
        self.context.set_expiration_timestamp(config.refund_at - 1);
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
            .deliver_to(self.address, to_pot(self.address));

        let mut has_payment = false;
        let mut payments = [Payment { recipient: AztecAddress::zero(), amount: 0 }; MAX_PAYMENTS];
        for i in 0..MAX_PAYMENTS {
            payments[i] =
                Payment { recipient: proposal.recipients[i], amount: proposal.amounts[i] };
            has_payment |= !proposal.recipients[i].is_zero();
        }
        if has_payment {
            self.emit(ProposedPayments { proposal_hash, payments }).deliver_to(
                self.address,
                to_pot(self.address),
            );
        }

        if !proposal.accounts[0].is_zero() {
            self.call_self.publish_changes(
                proposal_hash,
                proposal.accounts,
                proposal.credits,
                proposal.debits,
            );
        }
    }

    /// A frame of its own: each constrained event pushes two nullifiers, so six pages beside the
    /// approval and the other two events would pass the per-call limit of 16.
    #[external("private")]
    #[only_self]
    fn publish_changes(
        proposal_hash: Field,
        accounts: [AztecAddress; MAX_MEMBERS],
        credits: [u128; MAX_MEMBERS],
        debits: [u128; MAX_MEMBERS],
    ) {
        for page in 0..CHANGE_PAGES {
            let first = page * CHANGES_PER_EVENT;
            if !accounts[first].is_zero() {
                let page_accounts: [AztecAddress; CHANGES_PER_EVENT] = window(accounts, first);
                let page_credits: [u128; CHANGES_PER_EVENT] = window(credits, first);
                let page_debits: [u128; CHANGES_PER_EVENT] = window(debits, first);
                let mut changes = [
                    Change { account: AztecAddress::zero(), credit: 0, debit: 0 }; CHANGES_PER_EVENT
                ];
                for k in 0..CHANGES_PER_EVENT {
                    changes[k] = Change {
                        account: page_accounts[k],
                        credit: page_credits[k],
                        debit: page_debits[k],
                    };
                }
                self.emit(ProposedChanges { proposal_hash, changes }).deliver_to(
                    self.address,
                    to_pot(self.address),
                );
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
        let now = anchor_timestamp(self.context);
        assert(now < proposal.valid_until, "proposal has expired");
        assert(now < config.refund_at, "refund date has passed");
        let deadline = if proposal.valid_until < config.refund_at {
            proposal.valid_until
        } else {
            config.refund_at
        };
        self.context.set_expiration_timestamp(deadline - 1);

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

        for frame in 0..MAX_MEMBERS / CHANGES_PER_FRAME {
            let first = frame * CHANGES_PER_FRAME;
            if !proposal.accounts[first].is_zero() {
                self.call_self.apply_changes(
                    window(proposal.accounts, first),
                    window(proposal.credits, first),
                    window(proposal.debits, first),
                );
            }
        }

        for i in 0..MAX_PAYMENTS {
            if !proposal.recipients[i].is_zero() {
                self.call(OxideToken::at(config.token).transfer(
                    self.address,
                    proposal.recipients[i],
                    proposal.amounts[i],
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
    /// distinct, so the count is of distinct members. A frame of its own: sixteen approval reads
    /// beside `execute`'s constrained deliveries, each a nullifier read, would pass the limit of 16.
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
    fn apply_changes(
        accounts: [AztecAddress; CHANGES_PER_FRAME],
        credits: [u128; CHANGES_PER_FRAME],
        debits: [u128; CHANGES_PER_FRAME],
    ) {
        for i in 0..CHANGES_PER_FRAME {
            if !accounts[i].is_zero() {
                let credit = credits[i];
                let debit = debits[i];
                self
                    .storage
                    .balances
                    .at(accounts[i])
                    .replace(
                        |balance: BalanceNote| {
                            assert(balance.amount + credit >= debit, "debit exceeds balance");
                            BalanceNote { amount: balance.amount + credit - debit }
                        },
                        self.address,
                    )
                    .deliver(to_pot(self.address));
            }
        }
    }

    // =============================================
    // WITHDRAW AND PUSH
    // =============================================

    /// The owner's own withdrawal, once the pot is closed or from the refund date.
    #[authorize_once("account", "authwit_nonce")]
    #[external("private")]
    fn withdraw(account: AztecAddress, amount: u128, authwit_nonce: Field) {
        let config = self.storage.config.get_note();
        if anchor_timestamp(self.context) < config.refund_at {
            self.storage.closed.at(self.address).assert_claimed();
        }
        self.internal.pay_out(config.token, account, amount);
    }

    /// Anyone's, from the refund date. The funds still go only to the balance's owner.
    #[external("private")]
    fn push(account: AztecAddress, amount: u128) {
        let config = self.storage.config.get_note();
        assert(anchor_timestamp(self.context) >= config.refund_at, "refund date not reached");
        self.internal.pay_out(config.token, account, amount);
    }

    #[internal("private")]
    fn pay_out(token: AztecAddress, account: AztecAddress, amount: u128) {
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
        self.call(OxideToken::at(token).transfer(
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
    unconstrained fn row(invitee: Field) -> RowStatus {
        RowStatus {
            exists: self.storage.rows.at(invitee).at(self.address).has_claimed(),
            claimed: self.storage.claimed_rows.at(invitee).at(self.address).has_claimed(),
        }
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

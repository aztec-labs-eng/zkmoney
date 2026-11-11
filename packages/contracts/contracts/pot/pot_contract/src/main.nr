use aztec::macros::aztec;

/// A private escrow a group of friends pays into that then works like a multi sig where N of M members need to sign for
/// a proposal to pass. The sole action a proposal can approve is a payout.
///
/// # Description of Pot lifecycle
/// A friend claims an invite by joining with at least the minimum contribution, and every unit contributed is one share
/// (these shares are then used for refunds and are not used for voting (1 member has 1 vote)). Any member can create a
/// proposal and the proposal pays from the pot once `threshold` members approve. The funds stay in until the pot
/// expires; then anyone can close it down, which counts every member's shares, and refund a member their shares' part
/// of what is left.
///
/// This refund mechanism was implemented because we need the Pot to close down before a migration happens. If this does
/// not happen then anyone who knows the Pot keys could steal all the funds by migrating.
///
/// An invite's link is all it takes to join, with any account. So whoever made the links, or anyone a link leaks to,
/// can join accounts of their own until they reach `threshold` alone, then pay the pot to themselves. Addressing this
/// vulnerability is tracked by
/// https://linear.app/aztec-labs/issue/OX-2426/pot-stop-the-creator-from-taking-over-a-pot-by-claiming-its-invite
///
/// # How constrained delivery stays secure with the Pot keys being shared
///
/// ## The pot is setup without signing key to prevent interactive handshaking
/// Members share the pot's privacy keys, but its address commits to a message-signing key no one holds (`potKeys.ts` in
/// `@obsidion/sdk`). Only whoever signs an interactive handshake as its recipient finds the notes tagged through it, so
/// a member who could sign as the pot could hide from the rest a note the pot needs to close. Without the key, every
/// handshake to the pot is announced and every key holder finds every note.
///
/// ## Messages use the (user, pot) sequence
/// Every constrained message to the pot goes out on its sender's (user, pot) delivery sequence, never on the (pot, pot)
/// sequence. Every key holder can send as the pot, so any member could make a new (pot, pot) handshake that replaces
/// the one in use. Only whoever made a handshake can advance its sequence, so every other wallet would then be locked
/// out of (pot, pot). Separate (user, pot) sequences also let calls that touch different notes land in parallel.
///
/// # On DA
/// XMTP is not good enough for data availability and for this reason, any information needed for the UI of this
/// feature is stored in this contract (e.g. we are emitting tag in the Joined event even though it's not needed for
/// the core functioning of the contract).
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
        proposal::{check_proposal, LABEL_LEN, Proposal},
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
        pub label: [Field; LABEL_LEN],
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

    /// To the pot on the sender's own sequence.
    #[contract_library_method]
    fn from_sender() -> OnchainConstrainedDelivery {
        MessageDelivery::onchain_constrained()
    }

    /// Tagged from the pot's address keys, so every holder of them finds it with no handshake.
    ///
    /// A sender can withhold such a message but not alter one, so nothing the pot needs is sent this way: an approver
    /// approves the hash of what it was shown.
    #[contract_library_method]
    fn to_pot_unconstrained(pot: AztecAddress) -> OnchainUnconstrainedDelivery {
        MessageDelivery::onchain_unconstrained().with_sender(pot).via_address_derived_secret()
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

    /// Opens the Pot.
    ///
    /// Not an `#[initializer]`: every other function already proves `open` ran, by reading the config note or a member
    /// claim, so the macro's init check would be a redundant nullifier read. Initializing `config` and `state`
    /// guarantees `open` can run once only.
    #[external("private")]
    fn open(config: PotConfig, invites: [Field; MAX_MEMBERS]) {
        check_config(config, invites);
        before_expiry(self.context, config.expires_at);

        self.storage.config.initialize(config).deliver(from_sender());
        self.storage.invites.initialize(InvitesNote { invitees: invites }).deliver(from_sender());
        self.storage.state.initialize(StateNote { paid: 0 }, self.address).deliver(from_sender());
    }

    /// Claims the invite whose link carries `invite_secret` for `account`, with at least the minimum contribution.
    ///
    /// The account's authwit is the consent, so a sponsoring FPC can send it.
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
        assert(amount <= config.transfer_cap, "shares above the transfer cap");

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

        // Safety: a wrong hint fails: no note under it, or one that names another account.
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
                        "shares above the transfer cap",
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

    /// Publishes a proposal and mark it as approved by the proposer.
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
                    label: proposal.label,
                },
            )
            .deliver_to(self.address, to_pot_unconstrained(self.address));
    }

    // An approval cannot be withdrawn; an unwanted proposal dies at its `valid_until`.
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
            .deliver(from_sender());
        self.storage.executed.at(proposal_hash).at(self.address).claim();

        self.call(OxideToken::at(config.token).transfer(
            self.address,
            proposal.recipient,
            amount,
            [0; TRANSFER_META_LEN],
            0,
        ));

        self.emit(Executed { proposal_hash }).deliver_to(self.address, from_sender());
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
        state.deliver(from_sender());

        let total = self.call_self.count_shares();

        let balance = if paid < total { total - paid } else { 0 };
        let refunds = RefundNote { shares: total, balance };
        self.storage.refunds.initialize(refunds).deliver(from_sender());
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
                share.deliver(from_sender());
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

        // Safety: a wrong hint fails: no note under it, or one that names another account.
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
            .deliver(from_sender());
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
        self.emit(Refunded { account, shares, amount }).deliver_to(self.address, from_sender());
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

mod notes;

use aztec::macros::aztec;

/// The card Vault of one cardholder. It holds the cardholder's Oxide token notes, owned by its own address.
///
/// Funds leave the Vault only by these paths:
/// - `pay`: the payer of the Card System, only to the fixed settlement address, at most `daily_pay_cap` per UTC day.
/// - `withdraw_cosigned`: the owner, with a signature of the co-signer, to an address that the owner names.
/// - `request_exit` then `complete_exit`: the owner alone, after `EXIT_DELAY`.
///
/// The Vault has no `verify_private_authwit`, so the token accepts a spend of its notes only from this code.
#[aztec]
pub contract CardVault {
    use crate::notes::{CardNote, ConfigNote, ExitNote, PayWindowNote};
    use aztec::{
        macros::{functions::{external, initializer}, storage::storage},
        messages::delivery::MessageDelivery,
        note::{note_getter_options::NoteGetterOptions, note_interface::NoteProperties},
        protocol::{address::AztecAddress, hash::poseidon2_hash, traits::ToField},
        state_vars::{Owned, PrivateSet, SinglePrivateImmutable, SinglePrivateMutable},
        utils::comparison::Comparator,
    };
    use oxide_token_contract::OxideToken;

    /// `INDEPENDENT_WITHDRAW_DELAY` (42 days), between the anchor times of the request and of the completion. Both
    /// anchors are at most 1 day old (the tx lifetime bound), so the payout comes at most 42 days after the request's
    /// inclusion, and at least 41 days after it: longer than `PROVIDER_AUTH_EXPIRY` (35 days).
    pub global EXIT_DELAY: u64 = 42 * 86400;
    global SECONDS_PER_DAY: u64 = 86400;
    /// Separates the nonce nullifier of a co-signed withdrawal from other nullifiers.
    global COSIGN_NONCE_DOMAIN: Field = 0x636f7369676e;
    /// Separates the co-signed message from other messages that the co-signer signs.
    global COSIGN_MESSAGE_DOMAIN: Field = 0x636f7369676e2d6d7367;

    #[storage]
    struct Storage<Context> {
        config: SinglePrivateImmutable<ConfigNote, Context>,
        pay_window: SinglePrivateMutable<PayWindowNote, Context>,
        exits: Owned<PrivateSet<ExitNote, Context>, Context>,
        cards: Owned<PrivateSet<CardNote, Context>, Context>,
    }

    #[external("private")]
    #[initializer]
    fn constructor(config: ConfigNote) {
        self.storage.config.initialize(config).deliver(
            MessageDelivery::onchain_unconstrained().with_sender(self.address),
        );
        self.storage.pay_window.initialize(PayWindowNote { day: 0, paid: 0 }, self.address).deliver(
            MessageDelivery::onchain_unconstrained().with_sender(self.address),
        );
    }

    /// Pays `amount` to the settlement address. Only the payer can call it, and the payments of one UTC day stay at
    /// or below the daily cap. The day comes from the anchor block, and it can only move forward.
    #[external("private")]
    fn pay(amount: u128) {
        let config = self.storage.config.get_note();
        assert(self.msg_sender() == config.payer, "only the payer can pay");
        let day = self.context.get_anchor_block_header().timestamp() / SECONDS_PER_DAY;
        let cap = config.daily_pay_cap;
        self.storage.pay_window.replace(
            |window: PayWindowNote| {
                assert(day >= window.day, "the pay day cannot move back");
                let paid = if day == window.day { window.paid } else { 0 };
                assert(paid + amount <= cap, "the payment exceeds the daily cap");
                PayWindowNote { day, paid: paid + amount }
            },
            self.address,
        ).deliver(MessageDelivery::onchain_unconstrained().with_sender(self.address));
        self.call(OxideToken::at(config.token).transfer(self.address, config.settlement, amount, [0; OxideToken::TRANSFER_META_LEN], 0));
    }

    /// Pays `amount` to `recipient` with the owner secret and a co-signer signature. A nonce works once.
    #[external("private")]
    fn withdraw_cosigned(
        owner_secret: Field,
        amount: u128,
        recipient: AztecAddress,
        nonce: Field,
        expiry: u64,
        signature: [Field; 4],
    ) {
        let config = self.storage.config.get_note();
        assert(poseidon2_hash([owner_secret]) == config.owner_hash, "not the owner");
        let message = poseidon2_hash([
            COSIGN_MESSAGE_DOMAIN,
            self.address.to_field(),
            amount as Field,
            recipient.to_field(),
            nonce,
            expiry as Field,
        ]);
        let sig = (
            std::embedded_curve_ops::EmbeddedCurveScalar::new(signature[0], signature[1]),
            std::embedded_curve_ops::EmbeddedCurveScalar::new(signature[2], signature[3]),
        );
        let key = std::embedded_curve_ops::EmbeddedCurvePoint { x: config.cosigner_x, y: config.cosigner_y };
        assert(schnorr::verify_signature(key, sig, message), "bad co-signer signature");
        self.context.push_nullifier_unsafe(poseidon2_hash([COSIGN_NONCE_DOMAIN, nonce]));
        self.context.set_expiration_timestamp(expiry);
        self.call(OxideToken::at(config.token).transfer(self.address, recipient, amount, [0; OxideToken::TRANSFER_META_LEN], 0));
    }

    /// Records an independent withdrawal request. It moves no funds.
    #[external("private")]
    fn request_exit(owner_secret: Field, amount: u128, recipient: AztecAddress, id: Field) {
        let config = self.storage.config.get_note();
        assert(poseidon2_hash([owner_secret]) == config.owner_hash, "not the owner");
        let requested_at = self.context.get_anchor_block_header().timestamp();
        self.storage.exits.at(self.address).insert(ExitNote { amount, recipient, requested_at, id }).deliver(
            MessageDelivery::onchain_unconstrained().with_sender(self.address),
        );
    }

    /// Pays `amount` of an exit request after `EXIT_DELAY`. A request above the token's transfer cap takes several
    /// calls: the remainder stays as a request with the same time and ID. The token stops the call when the Vault has
    /// too little.
    #[external("private")]
    fn complete_exit(owner_secret: Field, id: Field, amount: u128) {
        let config = self.storage.config.get_note();
        assert(poseidon2_hash([owner_secret]) == config.owner_hash, "not the owner");
        let options = NoteGetterOptions::new().select(ExitNote::properties().id, Comparator.EQ, id).set_limit(1);
        let exits = self.storage.exits.at(self.address).pop_notes(options);
        assert(exits.len() == 1, "no such exit request");
        let exit = exits.get(0);
        let now = self.context.get_anchor_block_header().timestamp();
        assert(now >= exit.requested_at + EXIT_DELAY, "the exit delay has not passed");
        assert(amount <= exit.amount, "the amount exceeds the request");
        if amount < exit.amount {
            self.storage.exits.at(self.address).insert(ExitNote {
                amount: exit.amount - amount,
                recipient: exit.recipient,
                requested_at: exit.requested_at,
                id: exit.id,
            }).deliver(MessageDelivery::onchain_unconstrained().with_sender(self.address));
        }
        self.call(OxideToken::at(config.token).transfer(self.address, exit.recipient, amount, [0; OxideToken::TRANSFER_META_LEN], 0));
    }

    /// Registers a card on this Vault.
    #[external("private")]
    fn register_card(owner_secret: Field, card_ref: Field) {
        let config = self.storage.config.get_note();
        assert(poseidon2_hash([owner_secret]) == config.owner_hash, "not the owner");
        self.storage.cards.at(self.address).insert(CardNote { card_ref }).deliver(
            MessageDelivery::onchain_unconstrained().with_sender(self.address),
        );
    }

    #[external("utility")]
    unconstrained fn get_config() -> ConfigNote {
        self.storage.config.view_note()
    }

    #[external("utility")]
    unconstrained fn get_pay_window() -> PayWindowNote {
        self.storage.pay_window.view_note()
    }

    /// The exit requests from `offset`, ten at a time. A reader pages until a page has fewer than ten.
    #[external("utility")]
    unconstrained fn get_exits(offset: u32) -> BoundedVec<ExitNote, 10> {
        self.storage.exits.at(self.address).view_notes(
            aztec::note::note_viewer_options::NoteViewerOptions::new().set_limit(10).set_offset(offset),
        )
    }

    /// The registered cards from `offset`, ten at a time.
    #[external("utility")]
    unconstrained fn get_cards(offset: u32) -> BoundedVec<CardNote, 10> {
        self.storage.cards.at(self.address).view_notes(
            aztec::note::note_viewer_options::NoteViewerOptions::new().set_limit(10).set_offset(offset),
        )
    }
}

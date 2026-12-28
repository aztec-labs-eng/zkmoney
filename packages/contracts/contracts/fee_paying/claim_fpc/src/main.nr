mod allowance;
mod batch;
mod bootstrap_key;
mod config;
mod eligibility;
mod gas;
mod gate;
mod registration;
mod relay;

use aztec::macros::aztec;

/// Fee-paying contract with parallel sponsorship rails. It pays its users' Aztec fees from its fee juice, and their
/// L1 relays from its balance on a `RelayLedger`.
///
/// The FPC is the transaction entrypoint (`from: NO_FROM`) and dispatches the batch's calls as their `msg_sender`. A
/// batch may call any contract, within the rules of batch.nr. The user's allowance bounds what it wastes.
///
/// A RAIL is one sponsorship offer: a gate that admits users, an allowance of AZTEC per refill period, and rules for
/// the relays they request (config.nr). Rails are independent: neither spends another's allowance.
///
/// There are two entrypoints, and both take the `rail_id` they ride. `subscribe` is a user's first batch on a rail:
/// it runs the rail's gate and opens the user's allowance. `sponsor` is every later one. A batch takes its cost from
/// the allowance during setup, so a batch that reverts is paid for too. The cost is the tx's L2 max fee plus the
/// `Charge` of each call into this contract.
///
/// Two kinds of call into this contract are charged:
/// - `relay_<n>_fields` asks the ledger to relay an L1 call, and costs the most the ledger debits for it. What the
///   relay does not use goes to this contract's remainder in the L1 vault, not back to the allowance.
/// - `gift_voucher` hands another address a note that pays for one batch.
///
/// The address commits to the whole config: the instance's `immutables_hash` is its hash (config.nr). So there is no
/// initializer, no admin and no setter: the FPC self-limits by its funding, and constants change by deploying a new
/// FPC. The config is public, and a PXE gets it through `store_config`.
///
/// Funding: an L1 funder deposits AZTEC through the canonical FeeJuicePortal to this address, with a public claim
/// secret. `refuel` is the permissionless L2 leg: anyone may consume such a message, and the claimed juice pays for
/// its own claim. Another funder deposits into the relay vault, and the ledger's `credit` adds it to the relay
/// balance.
#[aztec]
pub contract ClaimFPC {
    use crate::allowance::{AllowanceNote, spend, spendable_at};
    use crate::batch::assert_dispatchable;
    use crate::bootstrap_key::bootstrap_key_identity;
    use crate::config::{Config, config_of, GATE_NONE, Rail, rail_at};
    use crate::eligibility::{
        bytes32_at_most, deposit_receipt_digest, derive_oxide_account, DOM_SEP__DEPOSIT_RECEIPT,
        eth_address_from_pubkey, eth_address_to_field, field_to_eth_address, fields_to_bytes32,
        name_claim_digest, name_claim_nonce,
    };
    use crate::gas::{gas_within, max_fee, TxGas};
    use crate::gate::{Charge, DOM_SEP__CLAIM_SUBSCRIPTION, GateReceipt};
    use crate::registration::{assert_name_portal_message, name_ownership_content_hash};
    use crate::relay::relay_max_cost;

    use aztec::{
        authwit::entrypoint::FunctionCall,
        macros::{functions::{allow_phase_change, external, internal, only_self}, storage::storage},
        messages::delivery::MessageDelivery,
        note::{
            note_getter_options::NoteGetterOptions, note_interface::NoteProperties,
            note_viewer_options::NoteViewerOptions,
        },
        protocol::{
            abis::function_selector::FunctionSelector,
            address::{AztecAddress, EthAddress},
            constants::FEE_JUICE_ADDRESS,
            hash::poseidon2_hash_with_separator,
            traits::{FromField, ToField},
        },
        state_vars::{Owned, PrivateSet},
        utils::comparison::Comparator,
    };
    use fee_juice_interface::FeeJuice;
    use fpc_lib::bounded_anchor_timestamp;
    use relay_ledger_contract::{relay::RelayParams, RelayLedger};

    global MAX_SPONSORED_CALLS: u32 = 5;

    /// What one `refuel` tx costs: its own circuit, the FeeJuice claim circuit (message-consumption nullifier +
    /// enqueued `_increase_public_balance`), and the public balance write. A fixed shape, so the literals are the
    /// measured whole-tx gas, pinned exactly by the sdk's `claimFpcRefuel.sandbox.test.ts`. A `refuel` declares at
    /// most this, so it is also the most gas a griefer can make one funding message pay for.
    ///
    /// Literals because `#[abi]` exports a global's expression as written.
    #[abi(fpc_refuel_gas)]
    global REFUEL_GAS: TxGas = TxGas { da_gas: 224, l2_gas: 659123 };

    #[storage]
    struct Storage<Context> {
        allowances: Owned<PrivateSet<AllowanceNote, Context>, Context>,
    }

    /// A user's first batch on a rail: runs the rail's gate, opens the user's allowance, pays for the batch from it
    /// and dispatches the batch. `charge` is the sum of the batch's `Charge`s.
    ///
    /// The gate runs as a self-call on the selector the rail names, and `gate_args_hash` is that call's argument
    /// hash. The caller supplies the preimage through the tx's hashed args, so each gate takes whatever witnesses it
    /// needs without `subscribe` naming any of them. A gate only attests. Every state change is here.
    ///
    /// The FPC knows nothing about accounts: onboarding rides the batch as a call to the account class's intent
    /// authorization, so a fresh user needs no funds and no prior tx.
    #[external("private")]
    #[allow_phase_change]
    fn subscribe(
        rail_id: u8,
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        user: AztecAddress,
        charge: u128,
        gate_args_hash: Field,
    ) {
        let (rail, relay_ledger) = self.internal._open_batch(rail_id);
        // A rail entered by gift alone names no gate. Its notes come from `gift_voucher`.
        assert(rail.gate_selector != GATE_NONE, "rail admits no subscriptions");

        let receipt: GateReceipt = self
            .context
            .call_private_function_with_args_hash(
                self.context.this_address(),
                FunctionSelector::from_field(rail.gate_selector),
                gate_args_hash,
                false,
            )
            .get_preimage();
        assert(receipt.user == user, "gate admits a different user");

        // One subscription per (gate identity, rail), per rollup version. The identity is the gate's, and never the
        // L2 address: one holder must not open an allowance for each fresh L2 address.
        self.context.push_nullifier_unsafe(poseidon2_hash_with_separator(
            [receipt.identity, rail_id as Field],
            DOM_SEP__CLAIM_SUBSCRIPTION,
        ));

        // The first period starts at a BOUNDED anchor: an older one would let the first refill come early. The note
        // is inserted during setup, together with the nullifier above. If a dispatched call reverts in public, the
        // nullifier must not outlive the note, or the identity's one subscription is spent for nothing.
        let anchor_ts = bounded_anchor_timestamp(self.context);
        let full =
            AllowanceNote { rail: rail_id, available: rail.allowance, refilled_at: anchor_ts };
        self.internal._pay(user, full, rail, charge, anchor_ts);
        self.context.set_as_fee_payer();
        self.context.end_setup();

        self.internal._dispatch_calls(calls, relay_ledger, rail_id, charge);
    }

    /// The NameClaim gate: the domain owner's L1 claim over an OxideAccount, with a nonce that names `user`
    /// (`name_claim_nonce`). A restored wallet rebuilds the witnesses from its master secret and the claim's L1 log.
    /// The identity is the account.
    #[external("private")]
    #[only_self]
    fn _gate_name_claim(
        user: AztecAddress,
        name_hash: [u8; 32],
        account: [u8; 20],
        r: Field,
        deadline: [u8; 32],
        claim_sig: [u8; 64],
    ) -> GateReceipt {
        let config = config_of(self.address);
        // `deadline` is signed data only, NEVER enforced: after a rollup migration every deadline is long expired
        // and the witnesses must still pass. The rail's nullifier bounds replay.
        assert_name_claim(
            config,
            name_hash,
            account,
            name_claim_nonce(user, r),
            deadline,
            claim_sig,
        );
        GateReceipt { user, identity: eth_address_to_field(account) }
    }

    /// The deposit receipt gate: the account service signed, with the domain owner's key, that the deposit of the
    /// sign-up whose NameClaim names `user` is on L1. The depositor can still take it back, so the service caps how
    /// many receipts are open, and a receipt opens one subscription, until `valid_until`.
    #[external("private")]
    #[only_self]
    fn _gate_deposit_receipt(
        user: AztecAddress,
        r: Field,
        valid_until: u64,
        receipt_sig: [u8; 64],
    ) -> GateReceipt {
        let config = config_of(self.address);
        let digest = deposit_receipt_digest(
            registry_domain_separator(config),
            name_claim_nonce(user, r),
            valid_until,
        );
        assert(
            signed_by_domain_owner(config, digest, receipt_sig),
            "invalid deposit receipt signature",
        );
        let anchor_ts = self.context.get_anchor_block_header().timestamp();
        assert(anchor_ts < valid_until, "deposit receipt expired");
        self.context.set_expiration_timestamp(valid_until);

        // `r` hides which claim it is: the claim's nonce is public.
        let identity = poseidon2_hash_with_separator(
            [user.to_field(), r, valid_until as Field],
            DOM_SEP__DEPOSIT_RECEIPT,
        );
        GateReceipt { user, identity }
    }

    /// The registration gate: the L1 NamePortal attested that the account of a bootstrap key holds a name, and the
    /// prover holds that key. Nothing it emits or reports is computable from public data: the message is only proven
    /// to exist, and the identity derives from the private key witness (`bootstrap_key.nr`). Whoever holds the key
    /// may subscribe an L2 address of their choosing.
    ///
    /// `notify` is permissionless and repeatable, and a message is never used up. The key derives from the master
    /// secret and the leaf index comes from the Inbox's logs, so a wallet restored on a fresh device rebuilds the
    /// whole witness set. See `registrationMessage.ts`.
    #[external("private")]
    #[only_self]
    fn _gate_registration(
        user: AztecAddress,
        name_hash: [u8; 32],
        bootstrap_pub_key_x: [u8; 32],
        bootstrap_pub_key_y: [u8; 32],
        key_witness: [u8; 32],
        message_leaf_index: Field,
    ) -> GateReceipt {
        let config = config_of(self.address);
        let identity =
            bootstrap_key_identity(bootstrap_pub_key_x, bootstrap_pub_key_y, key_witness);
        assert_name_portal_message(
            self.context,
            EthAddress::from_field(config.name_portal_address),
            config.name_portal_recipient,
            name_ownership_content_hash(
                eth_address_from_pubkey(bootstrap_pub_key_x, bootstrap_pub_key_y),
                name_hash,
            ),
            message_leaf_index,
        );

        GateReceipt { user, identity }
    }

    /// The migration gate: the prover holds the bootstrap key of an account of the previous generation. Such an
    /// account has a NameClaim whose deadline is at most the config's `migration_claim_deadline`. The gate needs no
    /// L1 message, and its identity is the registration gate's, so nothing ties a batch to the account.
    #[external("private")]
    #[only_self]
    fn _gate_migration(
        user: AztecAddress,
        name_hash: [u8; 32],
        nonce: [u8; 32],
        deadline: [u8; 32],
        claim_sig: [u8; 64],
        bootstrap_pub_key_x: [u8; 32],
        bootstrap_pub_key_y: [u8; 32],
        key_witness: [u8; 32],
    ) -> GateReceipt {
        let config = config_of(self.address);
        let identity =
            bootstrap_key_identity(bootstrap_pub_key_x, bootstrap_pub_key_y, key_witness);
        // Deriving the account from the key is what stops the prover from naming another holder's claim.
        let account = derive_oxide_account(
            field_to_eth_address(config.factory_address),
            field_to_eth_address(config.implementation_address),
            eth_address_from_pubkey(bootstrap_pub_key_x, bootstrap_pub_key_y),
        );
        assert_name_claim(config, name_hash, account, nonce, deadline, claim_sig);
        assert(
            bytes32_at_most(deadline, config.migration_claim_deadline),
            "claim is newer than the migration cutoff",
        );

        GateReceipt { user, identity }
    }

    /// A later batch on a rail where the user holds an allowance. Only the owner's PXE can produce the note, and
    /// that is what authorizes the batch. `charge` is the sum of the batch's `Charge`s.
    #[external("private")]
    #[allow_phase_change]
    fn sponsor(
        rail_id: u8,
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        user: AztecAddress,
        charge: u128,
    ) {
        let (rail, relay_ledger) = self.internal._open_batch(rail_id);

        // The rail select keeps the rails' allowances apart: a user who holds several notes spends only one of the
        // rail the batch rides.
        let options = NoteGetterOptions::new()
            .select(AllowanceNote::properties().rail, Comparator.EQ, rail_id)
            .set_limit(1);
        let notes = self.storage.allowances.at(user).pop_notes(options);
        assert(notes.len() > 0, "no allowance on this rail");

        // The bound doubles as mempool hygiene: proven-but-unmined batches stay valid only briefly. The time a
        // refill sees is genuine to within one TTL, because `refilled_at` was stamped from a bounded anchor too.
        let anchor_ts = bounded_anchor_timestamp(self.context);
        self.internal._pay(user, notes.get(0), rail, charge, anchor_ts);
        self.context.set_as_fee_payer();
        self.context.end_setup();

        self.internal._dispatch_calls(calls, relay_ledger, rail_id, charge);
    }

    // Each function below asks the ledger to relay an L1 call, and returns the most the ledger debits for it. There
    // is one function per size of `args` of the ledger, and a request uses the smallest that holds its arguments.
    // `params` and `args` are the ledger's, and `args` passes through unread. `rail_id` must be the rail of the batch.

    #[external("private")]
    #[only_self]
    fn relay_16_fields(rail_id: u8, params: RelayParams, args: [Field; 16]) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_16_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_32_fields(rail_id: u8, params: RelayParams, args: [Field; 32]) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_32_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_64_fields(rail_id: u8, params: RelayParams, args: [Field; 64]) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_64_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_128_fields(rail_id: u8, params: RelayParams, args: [Field; 128]) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_128_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_256_fields(rail_id: u8, params: RelayParams, args: [Field; 256]) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_256_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_512_fields(rail_id: u8, params: RelayParams, args: [Field; 512]) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_512_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_1024_fields(rail_id: u8, params: RelayParams, args: [Field; 1024]) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_1024_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_2048_fields(rail_id: u8, params: RelayParams, args: [Field; 2048]) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_2048_fields(params, args));
        charge
    }

    /// Gives `recipient` a voucher: a note on `to_rail` that pays for one batch of up to that rail's allowance. It
    /// costs the batch that allowance, on `from_rail`, which must be the rail of the batch.
    ///
    /// The note is delivered under the recipient's own tag, so whoever holds the recipient's keys finds it without
    /// knowing the gifter. The gifting PXE must hold those keys too, in scope.
    ///
    /// `from_rail` must relay any call: a voucher does, so a gift would lift the limit of a rail that names its one
    /// L1 function. `to_rail` must never refill: with a refill the note would grow into that rail's whole allowance
    /// in a stranger's hands. Several gifts to one recipient are several notes.
    #[external("private")]
    #[only_self]
    fn gift_voucher(from_rail: u8, recipient: AztecAddress, to_rail: u8) -> Charge {
        let config = config_of(self.address);
        assert(rail_at(config, from_rail).relays_any_call(), "rail gives no vouchers");
        let target = rail_at(config, to_rail);
        assert(target.refill_period == 0, "gifted rail must not refill");

        self
            .storage
            .allowances
            .at(recipient)
            .insert(AllowanceNote { rail: to_rail, available: target.allowance, refilled_at: 0 })
            .deliver(MessageDelivery::onchain_unconstrained().with_sender(recipient));
        Charge { rail: from_rail, amount: target.allowance }
    }

    /// Permissionless top-up: consume one funding L1->L2 message (public secret) and credit this FPC. No gate and no
    /// allowance: the message content hash binds (to = this FPC, amount), so the only possible effect is funding us,
    /// and the claimed juice pays for its own claim (`claim_and_end_setup` credits non-revertibly during setup), so
    /// this works exactly when it matters: with the FPC near empty.
    ///
    /// Top-of-stack like the sponsor entrypoints: wrapped in an account tx, it would pay for the wrapper's other
    /// calls. The tx declares at most `REFUEL_GAS` and can cost at most `amount`, so a refuel never costs more than
    /// it claims, and a griefer can burn at most that gas of a message into fees. Losing a claim race costs nothing:
    /// the duplicate message nullifier drops the tx before any fee is charged.
    #[external("private")]
    #[allow_phase_change]
    fn refuel(amount: u128, message_leaf_index: Field) {
        assert(
            self.context.maybe_msg_sender() == Option::none(),
            "msg_sender must be none for refuel",
        );
        let config = config_of(self.address);

        let settings = self.context.gas_settings();
        assert(gas_within(settings, REFUEL_GAS), "gas limits above a refuel's gas");
        assert(max_fee(settings) <= amount, "refuel can cost more than it claims");

        // Races make stale proven refuels the common case; keep them out of the mempool.
        let _ = bounded_anchor_timestamp(self.context);

        self.context.set_as_fee_payer();
        FeeJuice::at(FEE_JUICE_ADDRESS)
            .claim_and_end_setup(
                self.context.this_address(),
                amount,
                config.claim_secret,
                message_leaf_index,
            )
            .call(self.context);
    }

    /// The rail a batch rides and the relay ledger. A batch is the entrypoint of its tx.
    #[internal("private")]
    fn _open_batch(rail_id: u8) -> (Rail, AztecAddress) {
        assert(
            self.context.maybe_msg_sender() == Option::none(),
            "msg_sender must be none for sponsored calls",
        );
        let config = config_of(self.address);
        (rail_at(config, rail_id), config.relay_ledger)
    }

    /// Takes the batch's cost from `note` and keeps what is left for `user`. The cost is the most the tx can cost in
    /// fee juice plus `charge`. Asserting it in private means a batch the allowance does not cover cannot be proven.
    #[internal("private")]
    fn _pay(user: AztecAddress, note: AllowanceNote, rail: Rail, charge: u128, anchor_ts: u64) {
        let cost = max_fee(self.context.gas_settings()) + charge;
        let left = spend(note, cost, anchor_ts, rail.allowance, rail.refill_period);
        if left.is_some() {
            self.storage.allowances.at(user).insert(left.unwrap_unchecked()).deliver(
                MessageDelivery::onchain_unconstrained(),
            );
        }
    }

    /// Dispatches the batch, in order, and checks that its `Charge`s are what the batch paid. The hash that a call
    /// runs with is `args_hash`: of the arguments of a private call, of the calldata of a public one. The preimage
    /// rides the tx's hashed args.
    #[internal("private")]
    fn _dispatch_calls(
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        relay_ledger: AztecAddress,
        rail_id: u8,
        charge: u128,
    ) {
        assert(!calls[0].target_address.is_zero(), "primary call must be set");
        let mut total: u128 = 0;
        for i in 0..MAX_SPONSORED_CALLS {
            let call = calls[i];
            if !call.target_address.is_zero() {
                assert_dispatchable(call, self.address, relay_ledger);
                if call.is_public {
                    self.context.call_public_function_with_calldata_hash(
                        call.target_address,
                        call.args_hash,
                        call.is_static,
                        false,
                    );
                } else {
                    let returns = self.context.call_private_function_with_args_hash(
                        call.target_address,
                        call.function_selector,
                        call.args_hash,
                        call.is_static,
                    );
                    if call.target_address == self.address {
                        let cost: Charge = returns.get_preimage();
                        // The call checked itself against this rail's rules.
                        assert(cost.rail == rail_id, "charge for another rail");
                        total += cost.amount;
                    }
                }
            }
        }
        assert(total == charge, "batch charges differ from the charge paid");
    }

    /// Checks the request of `params` against the rules of `rail_id`. Returns the ledger to send it to, and its
    /// charge.
    #[internal("private")]
    fn _price_relay(rail_id: u8, params: RelayParams) -> (AztecAddress, Charge) {
        let config = config_of(self.address);
        let anchor_ts = self.context.get_anchor_block_header().timestamp();
        let amount = relay_max_cost(self.address, rail_at(config, rail_id), params, anchor_ts);
        (config.relay_ledger, Charge { rail: rail_id, amount })
    }

    /// Asserts that the domain owner signed NameClaim{name_hash, account, nonce, deadline}.
    #[contract_library_method]
    fn assert_name_claim(
        config: Config,
        name_hash: [u8; 32],
        account: [u8; 20],
        nonce: [u8; 32],
        deadline: [u8; 32],
        claim_sig: [u8; 64],
    ) {
        let digest = name_claim_digest(
            registry_domain_separator(config),
            name_hash,
            account,
            nonce,
            deadline,
        );
        assert(signed_by_domain_owner(config, digest, claim_sig), "invalid NameClaim signature");
    }

    /// Whether the domain owner signed `digest`, by the key pinned in the config.
    #[contract_library_method]
    fn signed_by_domain_owner(config: Config, digest: [u8; 32], sig: [u8; 64]) -> bool {
        std::ecdsa_secp256k1::verify_signature(
            fields_to_bytes32(
                config.domain_owner_pub_key_x_hi,
                config.domain_owner_pub_key_x_lo,
            ),
            fields_to_bytes32(
                config.domain_owner_pub_key_y_hi,
                config.domain_owner_pub_key_y_lo,
            ),
            sig,
            digest,
        )
    }

    /// The Registry's EIP-712 domain separator.
    #[contract_library_method]
    fn registry_domain_separator(config: Config) -> [u8; 32] {
        fields_to_bytes32(
            config.registry_domain_separator_hi,
            config.registry_domain_separator_lo,
        )
    }

    /// Whether `user` holds an allowance note for `rail_id` in THIS instance. A caller picks between `subscribe` and
    /// `sponsor` by this: `get_allowance` is zero both for a user without a note and for one who spent everything,
    /// and subscribing over a live note re-nullifies a spent nullifier and reverts.
    #[external("utility")]
    unconstrained fn has_allowance(user: AztecAddress, rail_id: u8) -> pub bool {
        let options = NoteViewerOptions::new()
            .select(AllowanceNote::properties().rail, Comparator.EQ, rail_id)
            .set_limit(1);
        self.storage.allowances.at(user).view_notes(options).len() > 0
    }

    /// The most AZTEC that a batch of `user` on `rail_id` can cost now: the most that one of its notes there can
    /// pay. Zero when it holds none.
    #[external("utility")]
    unconstrained fn get_allowance(user: AztecAddress, rail_id: u8) -> pub u128 {
        let rail = rail_at(config_of(self.address), rail_id);
        let options = NoteViewerOptions::new().select(
            AllowanceNote::properties().rail,
            Comparator.EQ,
            rail_id,
        );
        let notes = self.storage.allowances.at(user).view_notes(options);
        let now = self.context.timestamp();
        let mut most: u128 = 0;
        for i in 0..notes.len() {
            let spendable = spendable_at(
                notes.get_unchecked(i),
                now,
                rail.allowance,
                rail.refill_period,
            );
            if spendable > most {
                most = spendable;
            }
        }
        most
    }

    /// Keeps the config in this PXE, where every other function reads it. Refuses any config but the one the address
    /// commits to.
    #[external("utility")]
    unconstrained fn store_config(config: Config) {
        crate::config::store_config(self.address, config);
    }

    /// The config, as this PXE holds it.
    #[external("utility")]
    unconstrained fn get_config() -> pub Config {
        config_of(self.address)
    }
}

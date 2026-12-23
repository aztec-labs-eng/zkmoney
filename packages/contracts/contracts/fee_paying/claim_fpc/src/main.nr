mod allowance;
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
/// The FPC is the transaction entrypoint (`from: NO_FROM`) and controls the whole callstack: only whitelisted calls
/// are dispatchable, which is the griefing defense.
///
/// A RAIL is one sponsorship offer: a gate that admits users, a policy that bounds what their batches carry, an
/// allowance of AZTEC per refill period, and caps on the relays they request (config.nr). Rails are independent:
/// neither spends another's allowance or dispatches through another's policy.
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
/// ALL configuration is fixed at `configure` time (one PublicImmutable read per entrypoint). No admin, no setters:
/// the FPC self-limits by its funding, and constants change by deploying a new FPC.
///
/// Config lives OUTSIDE the constructor so the address is deterministic (fixed salt + universal deploy + password
/// hash as the only initializer arg) and computable before the L1 side exists: the L1 funders need this address,
/// and the config needs L1 addresses. `configure` is a one-shot enable gated by a password: the constructor commits
/// its hash, a private proof of the preimage authorizes the single `PublicImmutable` config write, and until it
/// lands every entrypoint fails its config read.
///
/// Funding: an L1 funder deposits AZTEC through the canonical FeeJuicePortal to this address, with a public claim
/// secret. `refuel` is the permissionless L2 leg: anyone may consume such a message, and the claimed juice pays for
/// its own claim. Another funder deposits into the relay vault, and the ledger's `credit` adds it to the relay
/// balance.
#[aztec]
pub contract ClaimFPC {
    use crate::allowance::{AllowanceNote, spend, spendable_at};
    use crate::bootstrap_key::bootstrap_key_identity;
    use crate::config::{
        assert_call_whitelisted, bound_selector, ClassWitness, Config, GATE_NONE,
        MAX_PUBLIC_CALLDATA_FIELDS, PolicyMerkleProof, Rail, rail_at,
    };
    use crate::eligibility::{
        bytes32_at_most, derive_oxide_account, eth_address_from_pubkey, eth_address_to_field,
        field_to_eth_address, fields_to_bytes32, name_claim_digest, name_claim_nonce,
    };
    use crate::gas::{gas_within, max_fee, TxGas};
    use crate::gate::{Charge, DOM_SEP__CLAIM_SUBSCRIPTION, GateReceipt};
    use crate::registration::{assert_name_portal_message, name_ownership_content_hash};
    use crate::relay::relay_max_cost;

    use aztec::{
        authwit::entrypoint::FunctionCall,
        macros::{
            functions::{allow_phase_change, external, initializer, internal, only_self},
            storage::storage,
        },
        messages::delivery::MessageDelivery,
        note::{
            note_getter_options::NoteGetterOptions, note_interface::NoteProperties,
            note_viewer_options::NoteViewerOptions,
        },
        protocol::{
            abis::function_selector::FunctionSelector,
            address::{AztecAddress, EthAddress},
            constants::FEE_JUICE_ADDRESS,
            hash::{poseidon2_hash, poseidon2_hash_with_separator},
            traits::{FromField, Serialize, ToField},
        },
        state_vars::{Owned, PrivateSet, PublicImmutable},
        utils::comparison::Comparator,
    };
    use compressed_string::FieldCompressedString;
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
        password_hash: PublicImmutable<Field, Context>,
        config: PublicImmutable<Config, Context>,
        allowances: Owned<PrivateSet<AllowanceNote, Context>, Context>,
    }

    /// The only initializer arg, so the address commits to (class, salt, password hash) and nothing
    /// else. The hash is public; the preimage is the operator secret that authorizes `configure`.
    #[external("public")]
    #[initializer]
    fn constructor(password_hash: Field) {
        self.storage.password_hash.initialize(password_hash);
    }

    /// One-shot enable. Private so the password preimage never appears in calldata: a public check
    /// would let a mempool observer front-run the reveal with a hostile config and brick this
    /// (deterministic, one-config-ever) address. The enqueued self-call is the only writer of
    /// `config`, and `PublicImmutable`'s initialization nullifier makes a second configure revert.
    #[external("private")]
    fn configure(password: str<31>, config: Config) {
        let committed = self.storage.password_hash.read();
        assert(password_hash_of(password) == committed, "invalid configure password");
        self.enqueue(ClaimFPC::at(self.address)._configure(config));
    }

    #[external("public")]
    #[only_self]
    fn _configure(config: Config) {
        self.storage.config.initialize(config);
    }

    /// A user's first batch on a rail: runs the rail's gate, opens the user's allowance, pays for the batch from it
    /// and dispatches the batch. `charge` is the sum of the batch's `Charge`s.
    ///
    /// The gate runs as a self-call on the selector the rail names, and `gate_args_hash` is that call's argument
    /// hash. The caller supplies the preimage through the tx's hashed args, so each gate takes whatever witnesses it
    /// needs without `subscribe` naming any of them. A gate only attests. Every state change is here.
    ///
    /// The FPC knows nothing about accounts: onboarding rides the batch as a whitelisted call to the account class's
    /// intent authorization, so a fresh user needs no funds and no prior tx.
    #[external("private")]
    #[allow_phase_change]
    fn subscribe(
        rail_id: u8,
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        class_witnesses: [ClassWitness; MAX_SPONSORED_CALLS],
        policy_witnesses: [PolicyMerkleProof; MAX_SPONSORED_CALLS],
        public_calldata: [[Field; MAX_PUBLIC_CALLDATA_FIELDS]; MAX_SPONSORED_CALLS],
        public_calldata_lens: [u32; MAX_SPONSORED_CALLS],
        user: AztecAddress,
        charge: u128,
        gate_args_hash: Field,
    ) {
        let (rail, charged) = self.internal._match_batch(
            rail_id,
            calls,
            class_witnesses,
            policy_witnesses,
            public_calldata,
            public_calldata_lens,
        );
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
        let full = AllowanceNote { rail: rail_id, available: rail.allowance, refilled_at: anchor_ts };
        self.internal._pay(user, full, rail, charge, anchor_ts);
        self.context.set_as_fee_payer();
        self.context.end_setup();

        self.internal._dispatch_calls(calls, charged, rail_id, charge);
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
        let config = self.storage.config.read();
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
        let config = self.storage.config.read();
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
        let config = self.storage.config.read();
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
        class_witnesses: [ClassWitness; MAX_SPONSORED_CALLS],
        policy_witnesses: [PolicyMerkleProof; MAX_SPONSORED_CALLS],
        public_calldata: [[Field; MAX_PUBLIC_CALLDATA_FIELDS]; MAX_SPONSORED_CALLS],
        public_calldata_lens: [u32; MAX_SPONSORED_CALLS],
        user: AztecAddress,
        charge: u128,
    ) {
        let (rail, charged) = self.internal._match_batch(
            rail_id,
            calls,
            class_witnesses,
            policy_witnesses,
            public_calldata,
            public_calldata_lens,
        );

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

        self.internal._dispatch_calls(calls, charged, rail_id, charge);
    }

    // Each function below asks the ledger to relay an L1 call, and returns the most the ledger debits for it. There
    // is one function per size of `args` of the ledger, and a request uses the smallest that holds its arguments.
    // `params` and `args` are the ledger's, and `args` passes through unread. `leaf` is the `RELAY` entry of the L1
    // function in the policy of `rail_id`, which must be the rail of the batch.

    #[external("private")]
    #[only_self]
    fn relay_16_fields(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
        args: [Field; 16],
    ) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, leaf, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_16_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_32_fields(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
        args: [Field; 32],
    ) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, leaf, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_32_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_64_fields(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
        args: [Field; 64],
    ) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, leaf, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_64_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_128_fields(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
        args: [Field; 128],
    ) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, leaf, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_128_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_256_fields(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
        args: [Field; 256],
    ) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, leaf, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_256_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_512_fields(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
        args: [Field; 512],
    ) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, leaf, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_512_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_1024_fields(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
        args: [Field; 1024],
    ) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, leaf, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_1024_fields(params, args));
        charge
    }

    #[external("private")]
    #[only_self]
    fn relay_2048_fields(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
        args: [Field; 2048],
    ) -> Charge {
        let (ledger, charge) = self.internal._price_relay(rail_id, leaf, params);
        let _ = self.call(RelayLedger::at(ledger).request_relay_2048_fields(params, args));
        charge
    }

    /// Gives `recipient` a voucher: a note on `to_rail` that pays for one batch of up to that rail's allowance. It
    /// costs the batch that allowance, on `from_rail`, which must be the rail of the batch.
    ///
    /// The note is delivered under the recipient's own tag, so whoever holds the recipient's keys finds it without
    /// knowing the gifter. The gifting PXE must hold those keys too, in scope.
    ///
    /// `to_rail` must never refill: with a refill the note would grow into that rail's whole allowance in a
    /// stranger's hands. Several gifts to one recipient are several notes.
    #[external("private")]
    #[only_self]
    fn gift_voucher(from_rail: u8, recipient: AztecAddress, to_rail: u8) -> Charge {
        let config = self.storage.config.read();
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
        let config = self.storage.config.read();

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

    /// Shared entrypoint gate: top-of-stack, and every non-empty call matched against the RAIL'S policy by the
    /// selector it actually runs (`bound_selector`). Returns the rail, asserted configured, and which calls return a
    /// `Charge`.
    #[internal("private")]
    fn _match_batch(
        rail_id: u8,
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        class_witnesses: [ClassWitness; MAX_SPONSORED_CALLS],
        policy_witnesses: [PolicyMerkleProof; MAX_SPONSORED_CALLS],
        public_calldata: [[Field; MAX_PUBLIC_CALLDATA_FIELDS]; MAX_SPONSORED_CALLS],
        public_calldata_lens: [u32; MAX_SPONSORED_CALLS],
    ) -> (Rail, [bool; MAX_SPONSORED_CALLS]) {
        assert(
            self.context.maybe_msg_sender() == Option::none(),
            "msg_sender must be none for sponsored calls",
        );
        let config = self.storage.config.read();
        let rail = rail_at(config, rail_id);
        assert(!calls[0].target_address.is_zero(), "primary call must be set");

        let mut charged = [false; MAX_SPONSORED_CALLS];
        for i in 0..MAX_SPONSORED_CALLS {
            let call = calls[i];
            if !call.target_address.is_zero() {
                charged[i] = assert_call_whitelisted(
                    call.target_address,
                    bound_selector(
                        call.function_selector.to_field(),
                        call.is_public,
                        public_calldata[i],
                        public_calldata_lens[i],
                        call.args_hash,
                    ),
                    call.is_public,
                    class_witnesses[i],
                    policy_witnesses[i],
                    self.context.this_address(),
                    config.relay_ledger,
                    rail.policy_root,
                );
            }
        }
        (rail, charged)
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

    /// Dispatches the matched batch, in order, and checks that its `Charge`s are what the batch paid.
    ///
    /// Private legs are called with their args hash; public ones are ENQUEUED with their calldata hash
    /// (`FunctionCall.args_hash` IS the calldata hash when `is_public`), the same hash `bound_selector` bound the
    /// matched selector to, so what the policy matched is what runs. Either way the preimage rides the tx's hashed
    /// args, so the PXE resolves it.
    #[internal("private")]
    fn _dispatch_calls(
        calls: [FunctionCall; MAX_SPONSORED_CALLS],
        charged: [bool; MAX_SPONSORED_CALLS],
        rail_id: u8,
        charge: u128,
    ) {
        let mut total: u128 = 0;
        for i in 0..MAX_SPONSORED_CALLS {
            let call = calls[i];
            if !call.target_address.is_zero() {
                // msg_sender stays the FPC so a dispatched call's consumers can verify the authwits
                // the user signed against it.
                assert(!call.hide_msg_sender, "sponsored calls must not hide msg_sender");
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
                    if charged[i] {
                        let cost: Charge = returns.get_preimage();
                        // The call checked itself against this rail's policy and caps.
                        assert(cost.rail == rail_id, "charge for another rail");
                        total += cost.amount;
                    }
                }
            }
        }
        assert(total == charge, "batch charges differ from the charge paid");
    }

    /// Checks the request of `params` against the policy and caps of `rail_id`. Returns the ledger to send it to,
    /// and its charge.
    #[internal("private")]
    fn _price_relay(
        rail_id: u8,
        leaf: PolicyMerkleProof,
        params: RelayParams,
    ) -> (AztecAddress, Charge) {
        let config = self.storage.config.read();
        let amount = relay_max_cost(self.address, rail_at(config, rail_id), leaf, params);
        (config.relay_ledger, Charge { rail: rail_id, amount })
    }

    /// Asserts that the domain owner signed NameClaim{name_hash, account, nonce, deadline}, against the key pinned
    /// in the config.
    #[contract_library_method]
    fn assert_name_claim(
        config: Config,
        name_hash: [u8; 32],
        account: [u8; 20],
        nonce: [u8; 32],
        deadline: [u8; 32],
        claim_sig: [u8; 64],
    ) {
        let claim_digest = name_claim_digest(
            fields_to_bytes32(
                config.registry_domain_separator_hi,
                config.registry_domain_separator_lo,
            ),
            name_hash,
            account,
            nonce,
            deadline,
        );
        assert(
            std::ecdsa_secp256k1::verify_signature(
                fields_to_bytes32(
                    config.domain_owner_pub_key_x_hi,
                    config.domain_owner_pub_key_x_lo,
                ),
                fields_to_bytes32(
                    config.domain_owner_pub_key_y_hi,
                    config.domain_owner_pub_key_y_lo,
                ),
                claim_sig,
                claim_digest,
            ),
            "invalid NameClaim signature",
        );
    }

    #[contract_library_method]
    fn password_hash_of(password: str<31>) -> Field {
        poseidon2_hash(FieldCompressedString::from_string(password).serialize())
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
        let rail = rail_at(self.storage.config.read(), rail_id);
        let options = NoteViewerOptions::new().select(
            AllowanceNote::properties().rail,
            Comparator.EQ,
            rail_id,
        );
        let notes = self.storage.allowances.at(user).view_notes(options);
        let now = self.context.timestamp();
        let mut most: u128 = 0;
        for i in 0..notes.len() {
            let spendable =
                spendable_at(notes.get_unchecked(i), now, rail.allowance, rail.refill_period);
            if spendable > most {
                most = spendable;
            }
        }
        most
    }

    #[external("utility")]
    unconstrained fn get_config() -> pub Config {
        self.storage.config.read()
    }

    /// Deploy-tooling idempotency: deployed-but-unconfigured instances answer false and every
    /// entrypoint fails its config read until `configure` lands.
    #[external("utility")]
    unconstrained fn is_configured() -> pub bool {
        self.storage.config.is_initialized()
    }
}

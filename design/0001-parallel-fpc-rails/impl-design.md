---
id: kuaitl#0001-parallel-fpc-rails-impl
spec: design/0001-parallel-fpc-rails/spec.md
status: draft
verify_command: "pnpm build-contracts && pnpm codegen && (cd packages/contracts && pnpm test) && (cd packages/sdk && pnpm test) && (cd packages/backend && pnpm test) && (cd packages/backend/config-service && pnpm test) && (cd packages/web-wallet && pnpm test)"
changesets:
  - id: cs-1
    title: Generic rails, gate dispatch by selector, one subscribe entrypoint
    branch: 0001-parallel-fpc-rails/cs-1
    depends_on: []
    verify_command: "pnpm build-contracts -contract claim_fpc && pnpm codegen && (cd packages/contracts/contracts/fee_paying/claim_fpc && aztec-nargo test) && (cd packages/sdk && pnpm test -- test/feePaymentMethod/claimFpcPolicy.test.ts test/feePaymentMethod/claimFpcGasInventory.test.ts test/feePaymentMethod/claimFpcAddressPin.test.ts test/fpc/claimFpc.test.ts test/fpc/claimFpcSipaBroadcast.test.ts) && (cd packages/backend && pnpm test -- test/claimFpcPerCallPolicy.test.ts test/claimFpcConfigHash.test.ts test/manifestSlice.test.ts) && (cd packages/backend/config-service && pnpm test -- test/schema.test.ts) && (cd packages/web-wallet && pnpm test -- test/claimSponsorContext.test.ts)"
  - id: cs-2
    title: Registration-message gate
    branch: 0001-parallel-fpc-rails/cs-2
    depends_on: [cs-1]
    verify_command: "pnpm build-contracts -contract claim_fpc && pnpm codegen && (cd packages/contracts/contracts/fee_paying/claim_fpc && aztec-nargo test) && (cd packages/sdk && pnpm test -- test/services/registrationMessage.test.ts test/feePaymentMethod/claimFpcGasInventory.test.ts test/feePaymentMethod/sponsoredTeeBatchLayout.test.ts test/fpc/claimFpc.test.ts) && (cd packages/backend && pnpm test -- test/claimFpcPerCallPolicy.test.ts test/claimFpcConfigHash.test.ts)"
  - id: cs-3
    title: Web wallet declares a rail per flow
    branch: 0001-parallel-fpc-rails/cs-3
    depends_on: [cs-2]
    verify_command: "cd packages/web-wallet && pnpm test -- test/claimSponsorContext.test.ts test/registrationRail.test.ts test/nameGate.test.tsx"
---

## Approach

- The ClaimFPC `Config` carries `rails: [Rail; MAX_RAILS]`. A rail is `{gate_selector, policy_root, max_tx, refill_period}` (R1, R2). `get_config` publishes which rails a deployment has; a zero `gate_selector` marks an empty slot.
- One `subscribe(rail_id, ..., gate_args_hash)` entrypoint. It calls the rail's `gate_selector` on itself as a private self-call and receives a `GateReceipt`. Gates are `#[internal]` functions. The contract hardcodes no rail; a new gate is a new internal function plus a config value.
- Each gate declares its own `#[abi]` gas. The receipt carries it, so the batch cap prices the gate that ran.
- The `SubscriptionNote` names its rail. `refill_period == 0` never refills (R3).
- The deploy spec is data: `CLAIM_FPC_RAILS: RailSpec[]` in the backend. Each rail has a name. The strict rail `registration-broadcast` lists `broadcast_sipa` only, `max_tx 1`, no refill (R4). The open rail `sponsored` uses the shipped `BY_ANY` policy with daily refill (R5).
- Clients declare the rail they use by name. `railByName(manifest, name)` resolves the `rail_id` and gate kind from the published manifest.
- The registration gate consumes one L1->L2 message from `AccountRegistry` to this FPC, bound to the user's L2 address. The Inbox nullifier makes it single-use; a migration message re-opens it on the new FPC (I1).
- All witnesses are public L1 data plus the master-derived bootstrap key. Notes deliver `onchain_unconstrained`, so a fresh PXE re-syncs them (I1).

## Changesets

### cs-1: Generic rails, gate dispatch by selector, one subscribe entrypoint

- **Satisfies**: R1, R2, R3, R4 (partial: registration broadcast routing lands in cs-3)

```diff
+ packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr: Rail { gate_selector: Field, policy_root: Field, max_tx: u32, refill_period: u64 } — one rail; zero gate_selector is an empty slot
+ packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr: MAX_RAILS: u32 = 4 — rail slots per deployment
+ packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr: rail_at(config: Config, rail_id: u8) -> Rail — asserts range and non-empty slot
~ packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr: Config — rails: [Rail; MAX_RAILS] replace policy_root, max_daily_tx, refill_period
~ packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr: assert_call_whitelisted(..., policy_root: Field) — matches against the rail's root
+ packages/contracts/contracts/fee_paying/claim_fpc/src/gate.nr: GateReceipt { user: AztecAddress, identity: Field, gas: OverheadGas } — what every gate returns
~ packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr: SubscriptionNote { rail: u8, uses, refilled_at } — note names its rail
~ packages/contracts/contracts/fee_paying/claim_fpc/src/notes.nr: refresh_subscription_note(note, anchor_ts, max_tx, refill_period) — refill_period 0 never refills
+ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: subscribe(rail_id: u8, calls..., user: AztecAddress, gate_args_hash: Field) — self-calls the rail's gate_selector, asserts receipt.user == user, nullifies (identity, rail_id), mints the rail note
+ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: _gate_name_claim(user, name_hash, nonce, deadline, claim_sig, bootstrap_pub_key_x, bootstrap_pub_key_y, binding_sig) -> GateReceipt — #[internal]; identity is the oxide account
+ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: NAME_CLAIM_GATE_GAS: OverheadGas — #[abi(fpc_gate_gas)] cost of the gate's self-call
- packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: subscribe_with_name_claim — replaced by subscribe plus _gate_name_claim
~ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: sponsor(rail_id: u8, ...) — consumes the note of that rail
~ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: _entrypoint_preamble(rail_id, ...) -> (Config, Rail, u128) — whitelist against the rail's root
~ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: _consume_subscription(user, rail_id, rail, anchor_ts) — selects the note by rail
~ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: has_subscription(user, rail_id), get_subscription_uses(user, rail_id) — rail-scoped views
~ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: CLAIM_FPC_OVERHEAD_GAS — re-metered for the wider note; gate cost added from the receipt
~ packages/core/src/constants/index.ts: CLAIM_FPC_ADDRESS_PINS — recomputed for the new class
~ packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts: ClaimFpcRail, ClaimFpcConfig.rails — mirror of Config
~ packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts: ClaimFpcPolicyManifest — version 2: rails[] of { name: string, gate: string, policy }
+ packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts: railByName(manifest, name): { railId, gate: kind, policy } — resolves a declared rail; throws when absent
+ packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts: ClaimFpcGateWitness = { kind: "nameClaim", ...NameClaimWitness } — gate inputs by kind
+ packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts: gateSelector(artifact, kind): FunctionSelector, gateArgs(witness): Fr[] — artifact-derived selector and args per gate kind
~ packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts: buildClaimSubscribePayload({ railId, gate }), buildClaimSponsorPayload({ railId }) — pass rail_id and gate_args_hash
~ packages/sdk/src/feePaymentMethod/claimFpcOverhead.ts: SUBSCRIPTION_NOTE_LOG_EMITTED_LENGTH — wider note log
~ packages/sdk/src/feePaymentMethod/claimFpcGasTable.ts: CLAIM_FPC_GAS_TABLE — regenerated with CLAIMFPC_GAS_REPORT=1
~ packages/sdk/src/services/claimSponsor.ts: loadClaimFpcPolicy(contractService, railId), hasClaimFpcSubscription(..., railId) — rail-scoped
~ packages/sdk/src/services/sponsoredTeeOperation.ts: SponsoredTeeOperationArgs.railId, .gate — threads rail and gate witness
~ packages/sdk/test/utils/claimFpcFixture.ts: deploy helper — takes RailSpec[]; default is registration-broadcast plus sponsored, both on nameClaim
~ packages/backend/src/claimFpcConfig.ts: RailSpec { name, gate: kind, policy: ClaimFpcPolicySpec, maxTx, refillPeriod }, CLAIM_FPC_RAILS — deploy data
~ packages/backend/src/claimFpcConfig.ts: buildClaimFpcConfig(inputs) — maps RailSpec[] to Config.rails via gateSelector(artifact)
~ packages/backend/src/manifestSlice.ts: ClaimFpcMeta.policyManifest — version 2 shape
~ packages/backend/config-service/src/manifestSliceSchema.ts: claimFpcEntry — requires policyManifest.version == 2 with 1..MAX_RAILS uniquely named rails
~ packages/backend/config-service/profiles/staging-v5.json: contracts.claimFpc.meta — regenerated by the deploy
~ packages/web-wallet/src/features/onboarding/accountSetup.ts: claimSponsorContext(deps, railName) — resolves the declared rail with railByName
~ docs/fees/fpc.md: §2 — rails, gate dispatch, gate gas, no-refill notes
```

- **Test plan**:
  - R1: `config.nr` — `rail_at` returns a configured rail and rejects an out-of-range id and an empty slot
  - R1: `config.nr` — a leaf proven against one rail's root fails against another's
  - R3: `notes.nr` — a note with `refill_period 0` and zero uses fails "allowance exhausted" at any anchor; a period refills after it and not before
  - R1: `claimFpc.test.ts` — `subscribe` with a `gate_selector` that is not an internal gate fails
  - R1: `claimFpc.test.ts` — `subscribe` whose gate receipt names another user fails
  - R2, R4: `claimFpcSipaBroadcast.test.ts` — a strict-rail subscribe carrying only `broadcast_sipa` succeeds; one carrying account setup fails "call not whitelisted"; a later `sponsor` fails "allowance exhausted"
  - R2: `claimFpc.test.ts` — an open-rail subscribe then `sponsor` on that rail succeeds; `has_subscription` is false for the other rail
  - R1: `claimFpc.test.ts` — the same identity subscribes on two rails; a second subscribe on one rail fails
  - R1: `claimFpcPolicy.test.ts` — the version-2 manifest round-trips and yields one root per rail; `railByName` returns the rail's index and throws on an unknown name
  - R1: `claimFpcGasInventory.test.ts` — overhead plus `NAME_CLAIM_GATE_GAS` equals the artifact and the measured table
  - R4: `claimFpcPerCallPolicy.test.ts` — the built `registration-broadcast` rail has one `broadcast_sipa` leaf, `max_tx 1`, `refill_period 0`
  - R1: `claimFpcConfigHash.test.ts` — the hash covers every rail field; `manifestSlice.test.ts`, `schema.test.ts` — a version-1 manifest and duplicate rail names are refused
  - R1: `claimSponsorContext.test.ts` — the context carries the `railId` of the declared name
- **Touches**: claim_fpc Noir, sdk fee-payment builders, backend deploy data, config-service schema, staging profile, web-wallet onboarding, `docs/fees/fpc.md`; review by contracts owner and backend owner; notify the deploy runbook owner (new FPC address).

### cs-2: Registration-message gate

- **Satisfies**: R5 (partial: wallet routing lands in cs-3), I1

```diff
+ packages/contracts/contracts/fee_paying/claim_fpc/src/registration.nr: registration_content_hash(user: AztecAddress) -> Field — the assumed AccountRegistry message content
~ packages/contracts/contracts/fee_paying/claim_fpc/src/config.nr: Config.account_registry_address: Field — the L1 sender the gate accepts
+ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: _gate_registration(user: AztecAddress, secret: Field, message_leaf_index: Field) -> GateReceipt — #[internal]; consumes the message; identity is the message hash
+ packages/contracts/contracts/fee_paying/claim_fpc/src/main.nr: REGISTRATION_GATE_GAS: OverheadGas — #[abi(fpc_gate_gas)] cost of the gate's self-call
+ packages/sdk/src/services/registrationMessage.ts: registrationMessageContent(user: AztecAddress): Fr — TS mirror of registration.nr
+ packages/sdk/src/services/registrationMessage.ts: findRegistrationMessage(source: InboxMessageSource, node, { fpc, registry, user, rollupVersion }) → { leafIndex, ready } | undefined — recovers the witness from Inbox logs
~ packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts: ClaimFpcGateWitness — adds { kind: "registration", secret, leafIndex }
~ packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts: gateSelector, gateArgs — handle the registration kind
~ packages/sdk/src/feePaymentMethod/claimFpcBatchGas.ts: claimFpcDeclaredGas — subscribe[gate,...] shape keys
~ packages/sdk/src/feePaymentMethod/claimFpcGasTable.ts: CLAIM_FPC_GAS_TABLE — regenerated with the registration rows
+ packages/sdk/test/utils/claimFpcFixture.ts: sendRegistrationMessage(l1, inbox, fpc, user, secret) — an EOA sends the Inbox message; config pins that EOA as the registry
~ packages/backend/src/claimFpcConfig.ts: CLAIM_FPC_RAILS — the sponsored rail's gate becomes "registration"; account_registry_address from the oxide tuple
~ packages/backend/src/claimFpcConfig.ts: resolveClaimFpcPerCallPins — registry is required for every mode
~ docs/fees/fpc.md: §2 — the registration gate and its assumed message layout
```

- **Test plan**:
  - R5: `registration.nr`, `registrationMessage.test.ts` — the content hash of a fixed address equals the shared vector on both sides
  - I1: `registrationMessage.test.ts` — `findRegistrationMessage` returns the leaf index from fake Inbox logs and undefined when sender, recipient, or content differ
  - R5: `claimFpc.test.ts` — a message from the pinned sender lets the user subscribe on the sponsored rail and transfer in one tx
  - R5: `claimFpc.test.ts` — a second consume of the same message fails; a message from another sender fails; a message bound to another L2 address fails
  - R5: `claimFpc.test.ts` — registration gate args against a rail whose `gate_selector` is the NameClaim gate fail
  - I1: `claimFpc.test.ts` — a fresh PXE on the same account sees the note and sponsors without a new message
  - R5: `claimFpcGasInventory.test.ts` — overhead plus `REGISTRATION_GATE_GAS` equals the artifact and the table; `sponsoredTeeBatchLayout.test.ts` — registration subscribe rows sit under the batch caps
  - R5: `claimFpcPerCallPolicy.test.ts` — the built config pins the oxide registry and the sponsored rail's gate selector is `_gate_registration`
- **Touches**: claim_fpc Noir, sdk services and fee-payment builders, backend deploy data, `docs/fees/fpc.md`; review by contracts owner; notify the oxide team of the assumed message layout.

### cs-3: Web wallet declares a rail per flow

- **Satisfies**: R4, R5, I1

```diff
+ packages/web-wallet/src/features/onboarding/registrationRail.ts: registrationGateWitness(deps) → { gate } | { pending: true } — finds the Inbox message and its readiness
+ packages/web-wallet/src/features/onboarding/rails.ts: RAIL_REGISTRATION_BROADCAST = "registration-broadcast", RAIL_SPONSORED = "sponsored" — the rail names this wallet declares
~ packages/web-wallet/src/features/onboarding/accountSetup.ts: claimSponsorContext(deps, railName) — gate witness follows the resolved rail's gate kind
~ packages/web-wallet/src/features/onboarding/accountSetup.ts: noteSubscribed(account, fpcAddress, railId) — per-rail marker
~ packages/web-wallet/src/features/onboarding/webRegistrationBroadcast.ts: createWebRegistrationBroadcaster — declares RAIL_REGISTRATION_BROADCAST; batch is broadcast_sipa alone
~ packages/web-wallet/src/features/deposit/sipaGateway.ts: deposit broadcasts — declare RAIL_SPONSORED
~ packages/web-wallet/src/features/withdraw/withdrawGateway.ts: sponsor leg — declares RAIL_SPONSORED; setup leg rides the first batch
~ packages/web-wallet/src/features/contacts/contactPay.ts: sponsor leg — declares RAIL_SPONSORED
~ packages/web-wallet/src/features/paylink/sponsoredPaylink.ts: claimSponsoredLink — declares RAIL_SPONSORED
~ packages/web-wallet/src/App.tsx: route gate — sponsored flows wait while the registration witness is pending and the sponsored rail has no note
~ packages/web-wallet/src/ui/screens/NameRequiredScreen.tsx: copy — registration pending state
```

- **Test plan**:
  - R4: `claimSponsorContext.test.ts` — the registration-broadcast context resolves the strict rail, a NameClaim gate, and no setup leg
  - R5: `claimSponsorContext.test.ts` — the sponsored context resolves the open rail, a registration gate, and adds the setup leg when the account is uninitialized
  - R5: `claimSponsorContext.test.ts` — a declared name absent from the manifest fails loudly
  - R5: `registrationRail.test.ts` — an unready message yields `pending`; a ready one yields a gate witness
  - I1: `registrationRail.test.ts` — a consumed message with an existing note yields the sponsor path
  - R5: `nameGate.test.tsx` — the gate shows pending until the message is ready
- **Touches**: web-wallet onboarding, deposit, payments, routing; review by the web-wallet owner.

## Rejected alternatives

- One FPC contract per rail — two addresses and two fundings; oxide's skim pool targets one beneficiary.
- One entrypoint per gate, or a `u8` gate enum matched in `subscribe` — hardcodes the rail set in the contract and its clients.
- Gate-specific parameters inside `Rail`, or one shared gate gas global — gates read `Config` and report their own cost in the receipt.
- Automatic rail selection by policy coverage and held witnesses — clients know the config; a declared name is simpler and explicit.
- One `PrivateSet` per rail — storage layout hardcodes the rail count.
- A front-core store for the registration witness — Inbox logs already hold it (I1).
- Gate the open rail on NameClaim plus message, or keep account setup on the strict rail — the message proves the claim; R4 allows `broadcast_sipa` only.
- A separate registration-rail e2e test file or a renamed `policyManifest` key — `claimFpc.test.ts` owns ClaimFPC e2e; the rename is churn for no behavior.

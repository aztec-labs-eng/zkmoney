# zk.money Wallet — Technical Design

Aztec-based privacy wallet. Mobile-first (full PXE on-device with native ZK proving), with a small set of zk.money Express services and Oxide-provided bridge contracts and infrastructure.

- **Aztec SDK:** `v5.1.0`
- **Default network:** testnet (`v4.testnet.rpc.aztec-labs.com`)
- **Repo layout:** strict layered monorepo, six on-tree layers (`core → contracts → sdk → front-core → wallet-mobile`) plus backend services.
- **This doc reflects branch `next`.** Cross-impl parity vectors and the selector-parity gates
  referenced in some commits are on `mitch/match-oxide-interface` and are not yet on `next`.

---

## 1. High-Level Overview

### Product capabilities

A privacy-preserving wallet that lets a user:

1. Store ERC-20 value as **private notes on Aztec L2** (BOLD, EURC, etc.).
2. **Deposit from L1** through a fresh Oxide SIPA address. The wallet persists deposit state, discovers settled funds, and makes them available to spend on L2 (§2.4.1, §3.4.4).
3. **Withdraw to L1.** The wallet submits the private L2 withdrawal, persists its state, and tracks finalization (§2.4.2).
4. **Send using human-readable identifiers** such as tags (`alice.zk.money`) or email.
   Recipients claim via a zkJWT proof, or directly from the link itself.
5. **Pay L2 fees without holding L2 gas** — via either SponsorFPC or the Obsidion FPC,
   which sponsors transactions in exchange for an App Attest-verified device approval (signed by the
   backend) or a zkPassport-cert-chain recursive proof.
6. **Recover from a lost passkey** using the master secret key stored in iCloud Keychain.

The iOS app is the primary runtime. zk.money backend services handle contract-address and configuration delivery, onboarding sponsorship, email JWK rotation, and analytics. Oxide operates the production bridge infrastructure; local sandbox wrappers provide development parity.

### Product exclusions

- **Not a custodian.** No backend has user signing keys. Every backend can refuse or delay service;
  none can move funds.
- **Not a chain.** Aztec provides the rollup. This repository integrates with it.
- **Not Android.** iOS only today (18.4+, ARM64). The 18.4 floor exists because the wallet derives
  its MSK from WebAuthn PRF: PRF is absent below iOS 18 and its output can diverge on 18.0-18.3, so
  affected devices must not be able to install the app. A runtime gate
  (`wallet-mobile/src/platform/passkey/prfOsFloor.ts`) enforces the same floor before any passkey
  create/recover as a secondary check.

### System components

| Part                             | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@obsidion/core`                 | Leaf types + constants (`Network`, contract names, service ports, AUTO-GEN'd App Attest VK base64).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `@obsidion/contracts`            | Noir contract sources + codegen output + `ContractService` artifact loader.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `@obsidion/sdk`                  | Direct contract callers plus oxide L1 read/ABI helpers used by wallet tests and withdrawal finalization: `ObsidionAccountEntrypoint`, `TokenService`, `PaylinkService`, `ClientFeeService`.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `@obsidion/front-core`           | Storage adapters, HTTP service clients, in-memory aggregators, React hooks. No contract calls of its own.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `@obsidion/proving-progress`     | Standalone `EventEmitter` consumed by SDK and mobile UI to update the proving-stage UI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `packages/backend/*`             | Express services (`address-registry`, `config-service`, `account-service`, `oidc-jwk-cron`, and `zkmoney-api`); deployment scripts; local sandbox wrappers for Oxide services; and a sandbox-only mock TEE/enclave (§3.5).                                                                                                                                                                                                                                                                                                                                                                                                                |
| `packages/mobile/wallet-mobile`  | Nested pnpm workspace. React Native + Expo + SwiftUI native screens + JSI Rust prover/simulator + on-device SQLite PXE store.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `packages/mobile/{aztec,noir}/*` | Forks of `@aztec/{foundation,bb.js,noir-acvm_js,noir-noirc_abi,simulator}` that replace WASM with JSI Rust.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `packages/web-wallet`            | Launch-campaign browser wallet (React + Vite): full PXE in the browser over an OPFS-sqlite store, passkey-PRF auth, X-gated onboarding, sponsored paylinks, SIPA deposits (§3.8).                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `packages/web-wallet-desktop`    | Electron launcher that runs the built web wallet locally: loopback HTTPS server + the user's real Chrome pinned to the production origin via `--host-resolver-rules`, so hosted-wallet passkeys keep working offline from our hosting (§3.9).                                                                                                                                                                                                                                                                                                                                          |

---

## 2. Core Protocol

This section describes the zk.money side of each protocol flow: user authorization, wallet state, integration checks, and trust boundaries. Oxide protocol and infrastructure details are linked where Oxide maintains them.

### 2.1 Account model — `ObsidionAccountAlpha`

A non-modular Aztec account contract with inline signature verification (the older modular design
delegated to module contracts and cost ~107k extra gates per tx).

**Entrypoints (in `packages/contracts/contracts/alpha/`):**

| Entrypoint                                                           | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `entrypoint`                                                         | Normal tx.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `entrypoint_with_intent`                                             | Tx that also authorizes an authwit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `entrypoint_setup`                                                   | First tx of an account: initializes + enables first key + validates sig.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `entrypoint_setup_with_intent`                                       | Setup + authwit in one call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `entrypoint_setup_intents_only(intent_hashes, pub_key_x, pub_key_y)` | Sponsored-onboarding constructor: initializes the account, enables the key, and authorizes an intent batch without executing calls. Dispatched by a sponsoring FPC as a `ByClass`-whitelisted call (§2.2.3); the no-payload shape makes it whitelistable because a caller cannot use it to make the sponsor pay for arbitrary calls. Signature: the intents-only hash, as in `authorize_intents`.                                                                                                                                                                                                                                                                                                                             |
| `entrypoint_cancel`                                                  | Cancel an in-flight mempool tx by burning its `tx_nonce`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `enable_key(x, y)`                                                   | Add a new pubkey post-initialization; self-call only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `recover_account(...)`                                               | Re-enable a fresh pubkey by proving knowledge of the master secret key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `authorize_intents(intent_hashes)`                                   | Authorize an intent batch when the account is not the tx entrypoint (FPC-sponsored mode, §2.2.3): verifies one signature over `poseidon2_with_separator(intent_hashes, DOM_SEP__SIGNATURE_PAYLOAD)` (length-domain-separated from the 5-element combined form) and writes the same `intents_hashes` batch note as `entrypoint_with_intent`, so `verify_private_authwit` works unchanged. It is not msg_sender-gated because the caller is the sponsoring FPC and the signature provides authorization. It does not check initialization because no keys are enabled before initialization, so `validate_normal` enforces the requirement. Under an FPC entrypoint this is dispatched as a `ByClass`-whitelisted batch call, built client-side (§2.2.3). |

**Storage:**

- `enabled_keys: Map<Field, SinglePrivateImmutable<BoolNote>>` — keyed by
  `poseidon2(pubkey_x_packed, pubkey_y_packed)` with `DOM_SEP__ALPHA_KEY_ID`.
- `is_initialized: SinglePrivateImmutable<BoolNote>`.
- `intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote>>` for authwits.

**Signatures (`AUTH_TYPE` from `@obsidion/core/constants`):**

| Auth                                                 | When                                                                              |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| `WEB_AUTHN` (P-256, domain-bound to `auth.zk.money`) | Production.                                                                       |
| `ECDSA_K256`                                         | Test mode (`EXPO_PUBLIC_IS_TEST_ACCOUNT=true`) — no biometrics, used for Maestro. |
| `SCHNORR`, `MULTISIG`                                | Reserved; not implemented in alpha.                                               |

**Witness layout (inline verifier):**

```
[0..31]  pub_key_x          // 32 bytes
[32..63] pub_key_y          // 32 bytes
[64..]   signature + auth-scheme-specific suffix
```

The account verifies the signature directly against the witness pubkey, then asserts that pubkey is
enabled (its `key_id` exists in `enabled_keys`).

**Edge case: setup vs entrypoint.** `entrypoint_setup` is the only path that can set
`is_initialized` and enable the first key. Subsequent calls to `entrypoint_setup` will fail because
`is_initialized` cannot be written twice. There is a matching `recover_account_setup` for accounts
that were never initialized — needed because a user can lose their passkey before ever sending a tx.

#### 2.1.1 Recovery via master-secret-key derivation

Passkeys are domain-bound. If `auth.zk.money` is unreachable (or the user's iCloud Keychain
doesn't have the passkey on a new device), the user cannot sign. They _can_, however, still have the
master secret key (stored in iCloud Keychain on the original device; the master key has its own
backup path).

Derivation chain (off-circuit, in TypeScript):

```
master_secret_key
  ├── SHA-512 → nsk_m   →  npk_m   (nullifier secret/public)
  ├── SHA-512 → ivsk_m  →  ivpk_m  (incoming viewing)
  ├── SHA-512 → ovsk_m  →  ovpk_m  (outgoing viewing — low sensitivity)
  └── SHA-512 → tsk_m   →  tpk_m   (tagging — negligible sensitivity)
```

`recover_account` takes `(ovsk_m, tsk_m)` as secret scalars and `(npk_m, ivpk_m)` as public-key
_hints_. In-circuit:

1. Derive `ovpk_m = G * ovsk_m`, `tpk_m = G * tsk_m` (fixed-base scalar mul).
2. Recompute `AztecAddress::compute({npk_m, ivpk_m, ovpk_m, tpk_m}, partial_address)`.
3. Assert it equals `self.address`.
4. `_enable_key(new_pub_key_x, new_pub_key_y)`.

Step 2 transitively proves knowledge of the master secret: only someone who can derive `ovsk_m` and
`tsk_m` can produce an address that matches.

**Trust assumption:** the master secret never leaves the device. The mobile app gates reads of it
behind Face ID with a device-passcode fallback (`MobileAlphaAuthService` → `SecureKeys.*` JSI
bindings → iOS Keychain), so the MSK stays reachable when Face ID is unavailable or not enrolled. In
test mode it is stored in plain `AsyncStorage` — that is why a release build refuses to run with
`IS_TEST_ACCOUNT=true`.

### 2.2 Fee payment

L2 transactions pay fees in "fee juice". The wallet uses one of two fee-payment contracts (FPCs),
chosen at tx-build time by `ClientFeeService`.

#### 2.2.1 SponsorFPC

The standard Aztec sponsor pattern. The FPC pays fees unconditionally on behalf of any caller. It is
used in development and simulator mode as a fallback. Configure it with
`EXPO_PUBLIC_USE_SPONSOR_FPC=true`. Do not enable it in production.

#### 2.2.2 ObsidionFPC with `fee_entrypoint_sponsor_zk`

This provides the same outcome without a backend. The device proves that it owns a Grumpkin private key bound
to a zkPassport-attested certificate chain rooted in a trusted CA.

Per-tx the FPC verifies:

1. `gas ≤ max_fee`.
2. `tpkMHash` derived from `msg_sender()` matches the one bound in the proof.
3. `certChainVkeyHash ∈ trusted_vkeys` (delayed-mutable list).
4. `rootCaHash ∈ trusted_roots` (delayed-mutable list).
5. Recursive UltraHonk proof of the cert chain (458 on-chain Fields; bb.js may emit ~500).
6. Grumpkin pubkey is on-curve.
7. Date freshness: `date == pack_date(anchor_date)` and within 1 hour.
8. Schnorr signature over `Poseidon2WithSeparator([date, tx_index, tpkMHash], selector)` with the
   user's Grumpkin pubkey (noir-lang/schnorr v0.4.0 Poseidon2-challenge scheme; the signature uses
   the `[Field; 4]` s/e limb encoding of TS `SchnorrSignature.toLimbFields()`).
9. Emit the same nullifier shape for replay protection.

Two entrypoint shapes:

- `fee_entrypoint_sponsor_zk` — the user's account is the transaction entrypoint and controls execution; FPC
  pays in setup phase.

#### 2.2.3 ClaimFPC — NameClaim-gated campaign sponsorship (web wallet)

For clients without App Attest (the web wallet), a separate campaign FPC
(`packages/contracts/contracts/fee_paying/claim_fpc/`) sponsors fees, leaving ObsidionFPC's deployed
App-Attest interface unchanged. The FPC itself is the tx entrypoint (`from: NO_FROM`,
`maybe_msg_sender() == none`) and controls the complete call stack. This prevents callers from
adding unauthorized calls.

**Eligibility (`subscribe_with_name_claim`)** is chained from public L1 artifacts, verified
in-circuit (6 keccaks + 2 secp256k1 verifies, `src/eligibility.nr` replicates the L1 bytes exactly):
the domain owner's full pubkey is pinned in the config (the deploy-time audit is
keccak(pubkey)[12..] == `Registry.domainOwner`; the circuit verifies, never recovers, so no per-call
pubkey witness is needed); the user's bootstrap pubkey CREATE2-derives their `OxideAccount` (OZ
ERC-1167 clone-with-immutable-args, salt 0, byte-for-byte
`OxideAccountFactory.predictAccountAddress`); the domain owner's EIP-712 signature over
`NameClaim{name_hash, oxide_account, nonce, deadline}` is verified against the Registry's domain
separator; and a bootstrap-key signature over `keccak("OBSIDION_L2_BINDING_V1" ‖ l2_address)` binds
the specified L2 account. `deadline` is signed data only and is not enforced because, after a rollup-version migration,
the witness set must still reconstruct from the master secret + public L1. Nullifier:
`poseidon2([oxide_account], DOM_SEP__CLAIM_SUBSCRIPTION)` — one subscription per claimed account per
rollup version. The claiming tx mints the user's `SubscriptionNote{uses}` in the setup phase, so the
note is non-revertible together with the claim nullifier — a reverting whitelisted call cannot burn
the one-per-account claim without minting the subscription. Account onboarding is not
an FPC concern: the FPC knows nothing about accounts (no typed imports, no key forwarding) — the
batch includes a client-built call to the account class's no-payload setup constructor
`entrypoint_setup_intents_only` (§2.1), whitelisted `ByClass`, followed by the sponsored calls it
authorized. Only the no-exec setup variant is ever whitelisted — the payload-executing
`entrypoint_setup_with_intent` is not, so a claimer cannot add arbitrary calls for the sponsor to
pay for. A new user's first transaction initializes the account and executes its first
sponsored batch, with zero funds.

**`sponsor`** (follow-up txs) calls shared
`consume_subscription` — pops the user's `SubscriptionNote` (the note itself is the identity
binding: only the owner's PXE can produce it, so quota-burning on someone else's behalf is
structurally impossible) and the note chain is also the rate limiter: the note contains
`{uses, refilled_at}`, each use re-mints `uses-1`, and an exhausted note refills to
`config.max_daily_tx` once `config.refill_period` seconds of chain time have passed since
`refilled_at` (anchor-timestamped; a popped note exists only in anchors at or after its insertion,
so a stale anchor cannot bypass the elapsed-time check). Pure refresh is implemented in
`notes.nr::refresh_subscription_note`. No client-side state, no date argument, no per-day nullifier
for the subscription itself — the client passes nothing and there is nothing to reset. `sponsor`
caps transaction expiration at anchor+TTL to limit mempool retention; the SIPA broadcast tightens that to epoch-day
freshness from inside the batch (`set_expiration_timestamp` keeps the minimum, so the two compose).

**Chain state determines the entrypoint for a batch.** Three independent conditions control a
sponsored transaction: the L1 name claim (permanent, per tag), the L2 account
initialization (per account, `getIsInitialized()`), and the subscription (per **ClaimFPC instance**
and account). The notes are stored in the deployed contract, so redeploying the FPC removes every
existing user's subscription. `has_subscription(user)` returns the third value;
it is deliberately separate from `get_subscription_uses`, whose `0` means either "no note" or "note
exhausted until refill", and subscribing over a live note re-nullifies a spent nullifier and
reverts. The eligibility witness is not a fourth fact but a derivation: `nonce`/`deadline`/signature
are published by the Registry's `NameClaimed` log and the binding signature is minted from the
master key per call, so `readNameClaimLog` (sdk) rebuilds it from L1 whenever the device's
`NameClaimStore` cache (front-core, per L2 account) is missing — a browser wipe or an FPC redeploy
costs one log query, not the account's sponsored fees. The cache is never cleared on a successful
subscribe: the nullifier is siloed by the FPC's address, so the same artifacts subscribe again on
the next instance. Reading L1 rather than replaying account-service's `domain_claims` ledger keeps
fee eligibility independent of the trusted server.

**Config is fixed at `configure` time; there is no admin surface.** The DEPLOY carries no config at all — the constructor's only argument is the poseidon2 hash of an operator password, so the address is fully deterministic: universal deploy (zero deployer) at the fixed versioned `CLAIM_FPC_SALT` (sdk `claimFpcRefuel.ts`), computable offline from (artifact, salt, password hash). That is what breaks the circular dependency with oxide's skim pool: the pool needs the FPC's address at ITS deploy time, while our config needs oxide's addresses — so the address is handed over first and the config lands later. `configure(password, config)` is the one-shot enable: a PRIVATE entrypoint proves knowledge of the password preimage against the committed hash (private so the password never appears in calldata — a public check could be front-run with a hostile config, permanently bricking the deterministic address, since config is one-config-ever) and enqueues the `#[only_self]` public `_configure`, which stores the one `PublicImmutable<Config>` (WithHash-backed: a private read is ONE historical storage proof); the initialization nullifier makes a second configure revert, and until the first one lands every entrypoint fails its config read, so a deployed-but-unconfigured FPC is inert (`is_configured` is the utility deploy tooling gates on). Each entrypoint reads that config. The config carries the L1 constants (domain owner, Registry domain separator halves, factory + implementation addresses), SIPA pins, `max_daily_tx` + `refill_period` (the per-window allowance and its length; 86400s in production, short in test deployments), fee-per-gas ceilings, and one `policy_root`. The sponsorable-call policy itself is a public canonical manifest stored in the address-registry record, not secret or trusted mutable state. It is a fixed-depth binary Poseidon2 tree with 64 leaves (`depth = 6`): each real leaf commits `[kind, target, selector, max_fee]` under leaf separator `1239`, unused leaves are the canonical zero/empty entry, and internal nodes hash `[left, right]` under separator `1240`. Moving the entries out of `Config` removes their constructor public-data writes—the original eight-entry struct exceeded Aztec's transaction storage-write ceiling—while preserving atomic immutability because changing any entry changes the root and therefore requires deploying and funding a new FPC.

Every non-empty call includes a `PolicyMerkleProof{entry, leaf_index, sibling_path[6]}` plus the existing `ClassWitness`. The contract constrains `leaf_index < 64`, recomputes the root from the index bits, and requires equality with `config.policy_root` before interpreting the committed entry as `ByAddress(target, selector)`, `ByClass(class_id, selector)` (the `ClassWitness{class_id, salted_initialization_hash, public_keys}` proves `target == AztecAddress::compute_from_class_id(...)`, covering per-link paylink escrows and new account instances), or `BySelf(selector)` (a call into the FPC's own `#[only_self]` code, where the target is the FPC and `entry.target` must be zero). Each committed entry has its own `max_fee`. The batch cap is the FPC's `CLAIM_FPC_OVERHEAD_GAS`, an `#[abi(fpc_gas)]` global in `claim_fpc/src/main.nr` checked against the protocol's metering constants by the contract's `overhead_gas_matches_metering` nargo test. The overhead is priced at the config's `max_fee_per_{da,l2}_gas` and charged once per batch. The cap adds this overhead to the sum of the matched entries' marginal `max_fee` values. Each call has its own budget, and no batch pays the overhead twice. The contract asserts the limit privately, so an over-limit transaction cannot be proven. The overhead is a property of the FPC code, not a deployment input: the config contains only the price, not the gas amount. **The cap applies to declared transaction gas:** `(gas_limits + teardown_gas_limits) × max_fees_per_gas`. It does not apply to actual gas use. A sponsored send must therefore declare the gas values used to derive the ceilings. `claimFpcSponsoredFee(innerCalls)` (sdk) adds `CLAIM_FPC_OVERHEAD_GAS` and each batched call's marginal value to the transaction's `gasLimits` and lets the wallet price them. `ObsidionWallet.sendTx` passes those limits to its gas-estimation pre-simulation, where the assertion also runs. With upstream defaults, a send declares the network's per-transaction admission ceiling and an estimation pass three times `MAX_PROCESSABLE_L2_GAS`. At testnet fees, this is 5–12 times the tightest ceiling and rejects every sponsored flow at any base fee. This occurred when the derived ceilings replaced the previous uniform value of 1e21. With explicit gas values, the assertion compares the transaction's fee per gas with the config limit. The allowed ratio is `max_fee_per_l2_gas / (padded min fee)` (about 3 times on testnet today). Sponsorship pauses when a sustained base-fee increase reaches that limit. Every non-empty call in the
`MAX_SPONSORED_CALLS = 4` batch must match its supplied committed entry; dispatch is a pure ordered loop (public via
calldata hash, private via args hash; `hide_msg_sender` rejected — consumers must see the FPC as
`msg_sender` for `verify_private_authwit`). Nothing is special-cased: the account's
`authorize_intents` / `entrypoint_setup_intents_only` ride the batch as `ByClass`-whitelisted calls
like any other (ONE user signature over the intents-only hash authorizes the whole batch; the
capsule and witness are PXE-side), and the whitelist thereby also selects which ACCOUNT CLASSES may
be sponsored. **The FPC has exactly THREE entrypoints** — `subscribe_with_name_claim`, `sponsor`,
and the fee-juice `refuel` (below, no eligibility by design) — and everything else it can pay for is
a whitelisted batch member, including its own SIPA broadcast. Capability therefore composes through
the whitelist rather than through new entrypoints (no `subscribe+X` / `sponsor+X` combinatorics),
and each batched call is its own circuit, so a batch pays only for what it carries. Changing
anything — policy, limits, keys — still means deploying and funding a new FPC (an unfunded FPC is
inert, so funding is the kill switch), but with the deterministic address the fresh instance gets
there by bumping `CLAIM_FPC_SALT`'s version (or the password), never by re-running the same deploy
with different args. The FPC owns no private notes of its own (users own the `SubscriptionNote`s),
so it needs no PXE key registration.

**Skim funding + `refuel` (permissionless fee-juice top-up).** Past bootstrap, the FPC is funded by oxide's portal skimming a cut of user deposits and withdrawals into an L1 pool — and because that is the real funding path, the deploy's bootstrap float is deliberately SMALL on testnet+ (20 FJ, with deploy reruns re-funding only under 10 FJ so they never stack float): it drains within hours of real use, which is what exercises the refuel race on staging; sandbox keeps the fat 1000 FJ default, since its e2e suites spend from the deployed FPC and have no skim pool to refuel from. Racers consume the pool for an L1 bounty and, in the same tx, deposit the skim through the canonical `FeeJuicePortal.depositToAztecPublic(to = FPC, amount, secretHash)`. The claim secret is PUBLIC (oxide's `PORTAL_CONSTANT_SECRET`, mirrored on-chain as `config.claim_secret`) — it gates nothing, because the L1→L2 message content hash already binds recipient and amount; it only lets anyone finish the L2 leg. That leg is the FPC's `refuel(amount, message_leaf_index)` entrypoint: top-of-stack (`maybe_msg_sender() == none`, so a wrapper account can't ride the cap for its own calls), no subscription, no signature — it reads config, caps the declared fee at min(`REFUEL_OVERHEAD_GAS` priced at the config's fee-per-gas, `amount`) so it is never net-negative, sets itself fee payer, and calls the canonical FeeJuice's `claim_and_end_setup`, which consumes the message and credits the balance NON-REVERTIBLY during setup — the claimed juice pays for its own claim, so refuel works exactly when it matters, with the FPC near empty. Losing the race costs nothing: the duplicate message-consumption nullifier drops the tx before any fee is charged; the griefing bound is one overhead-cap of sequencer fees per funding message, which the pool's minimum skim (enforced L1-side) dominates. Client side, `FpcRefuelService` (sdk) is fired-and-forgotten from every sponsored web gateway's post-tx tail (strictly after the primary send resolves — the wallet serializes local proving): it reads the FPC's fee-juice balance straight off public storage (`computeFeePayerBalanceStorageSlot` + `getPublicStorageAt`, no wallet needed), and below the threshold (`DEFAULT_FPC_REFUEL_THRESHOLD` = 100 FJ, `VITE_FPC_REFUEL_THRESHOLD` override) scans the portal's `DepositToAztecPublic` L1 logs for deposits addressed to the FPC, filters to ripe (`isL1ToL2MessageReady`) and unconsumed (`computeFeeJuiceMessageNullifier` against the nullifier tree, with the secret read from the FPC's own config so client and circuit cannot skew), and sends ONE `NO_FROM` refuel tx for the oldest — debounced internally, never surfacing into the user's flow. The refuel needs no policy entry (it is an entrypoint, not a batched call) and no witness handoff from the L1 racer: everything is recoverable from chain state.

Note tagging is TS-side (`sendMessagesAs`), never `set_sender_for_tags` (removed in Aztec v5).
SDK-side, `packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts` builds the `NO_FROM`
`ExecutionPayload`s (over the shared call-batch/capsule helpers in `sponsoredCall.ts`: Noir
`FunctionCall` structs with `HashedValues` preimages on `extraHashedArgs`, the intents-only
signature hash, the `CAPSULE_SLOT` intent capsule). It parses the public manifest, rebuilds all 64 leaves and the root, precomputes the six-sibling witnesses, selects the matching `ByAddress` / `ByClass` / `BySelf` leaf for each call, and rejects an unknown call before simulation; the contract remains the authority and rejects a forged entry, fee, index, or path. Binding usage requirement: `NO_FROM` sends use
empty PXE note scopes by default and the note store returns zero notes for an empty scope set —
callers must pass `additionalScopes: [fpc, user]` or every note read in the transaction returns no
notes. `ObsidionWallet.sendTx` supports `NO_FROM` as a sender. It uses the same single-simulation
pipeline as account sends (`simulateTxAssumingSynced` and `buildSendRequest` dispatch to upstream's
`DefaultEntrypoint`; staged `finalize`, gas-delta enforcement, and delayed proving apply
uniformly; pending-record persistence is skipped because a sponsored batch has no user fee leg to increase).
The sponsored×TEE composition depends on this behavior: `buildSponsoredTeeOperation` (sdk) assembles
TEE-attested asserted-token operations as ClaimFPC batches (`[account auth, op, publish_da]` — the
token's randomness index is transient-storage-backed, so no reset call opens the batch — capsules
are included in the payload through `buildClaimSponsorPayload`'s `extraCapsules`), and NO_FROM sends use the
same staged single-simulation finalizer as account sends, so the sponsored batch publishes DA and its
minted notes stay discoverable (`packages/sdk/test/fpc/claimFpcAssertedTee.test.ts` proves sponsored
create + claim of a real-token paylink, single sim each).

Status: sandbox end-to-end tests pass (`packages/sdk/test/fpc/claimFpc.test.ts`, synthetic
domain-owner/bootstrap identity): claim + account setup + first transfer in one sponsored transaction,
sponsor decrementing the note allowance, negative paths (exhausted allowance refusing then refilling
after the window, non-whitelisted call rejected by the SDK, a forged inclusion witness rejected by ClaimFPC, tampered claim signature), and sponsored direct-paylink
creation and claiming via the `ByClass` whitelist. The batch dispatches `deposit` / `claim` on
a counterfactual escrow whose address is proven in-circuit from the class witness; on creation the
escrow pulls funding from the user through the collapsed authwit, and the sdk e2e then claims the
same link back through a second sponsored batch. To make creation sponsorable,
`PaylinkDirect.deposit` takes an explicit `sender` (the funding account; refund rights bind to it)
and delegates authorization entirely to the token's standard gate on the pull: a self-created link
(account entrypoint, msg_sender == sender) needs no authwit; a sponsored one (msg_sender is the FPC)
consumes the sender's authwit. Both use the same flow with no zero-address branch. `PaylinkService` injects the
creator as `sender`. To make claiming sponsorable, `PaylinkDirect.claim` takes an explicit
`recipient` (the payout target) instead of paying `msg_sender` — which would have paid the FPC on a
sponsored claim — and the claim is authorized BY the recipient via
`#[authorize_once("recipient", "authwit_nonce")]`: a self-claim (account entrypoint, msg_sender ==
recipient) needs no authwit and passes `authwit_nonce = 0` (the macro asserts zero on the self
path); any other callstack (a sponsoring FPC, a wrapper) consumes the recipient's authwit over a
fresh-nonce'd call, so a foreign callstack cannot redirect the payout to an unconsenting address —
and the nonce makes each such authorization single-use, so a claim authwit cannot be replayed for a
later call on the same account. The sponsored claim batch therefore includes `authorize_intents` over
the claim intent — a unique non-empty set; an empty-intents authorization must not be included in a second
batch for the same account, because `authorize_intents` initializes the intents-hash note slot and
the empty set is a constant (collides with the setup-only onboarding batch as "Existing nullifier").
`claim` is whitelisted `ByClass` (the deploy pipeline's config builder + sdk fixture; the whitelist
is deploy-time immutable — `--force` redeploys), the paylinkDirect class-id pin in `@obsidion/core`
is refreshed for the new artifact, and `PaylinkDirectClaimService` passes the recipient.
`PaylinkEmail.deposit` takes the same explicit `sender` (same authwit-gated pull and flow
shape), so email-locked creation is also sponsorable: its `deposit` gets a `ByClass` policy entry at
the direct deposit's budget (identical note + pull shape) and the paylinkEmail class-id pin is
refreshed for the new artifact. `PaylinkEmail.refund_pre_claim` / `refund_post_claim` take the same
`sender` + `#[authorize_once]` treatment — `execute_refund` still binds the payout to the note's
sender_hash, so the authwit adds consent without widening who can be paid — and `refund_post_claim`
gets a `ByClass` policy entry at the claim budget (same escrow-note spend, one timestamp check
instead of two + the registry view; `claimFpcCallGas` mirrors the mapping client-side). The grace
refund keeps the treatment but has no policy entry: web deposits open immediately (no grace window
exists to refund in) and mobile grace refunds are fee-paying, so an entry would be unused sponsored
action. Email refunds matter more than direct's: a direct creator can always sponsored-claim their
own link back, but an email escrow with a mistyped address is claimable by nobody, and the web
account has no other fee-payment path, so the sponsored refund is its only recovery method.
`PaylinkEmail.claim` uses the same recipient treatment: it removes
the separate `caller` arg — the zkJWT proof is verified with `recipient` in the caller slot, so
the proof binding and the payout target are structurally one value — and is authorized by the
recipient via the same `#[authorize_once("recipient", "authwit_nonce")]` (self-claim passes nonce
0; a sponsored claim consumes the recipient's authwit over the fresh-nonce'd call). It gets a
`ByClass` policy entry with its own budget: the structural spend matches the direct claim, but the
transaction enqueues a third public call (the bound OidcKeyRegistry's `assert_valid` view, including the
JWK/AUD allowlist check + iat freshness) with its own measured AVM residual —
`worstPaylinkClaimMarginal` takes the public-call count and the email type's measured bare transaction
(`sponsor[authorize_intents,paylink_email.claim]` in the gas table; the `+publish_da` shape is the
maximum-cost check). In the wallet, both paylink types name their claim `claim`; `claimFpcCallGas`
disambiguates by the zkJWT vkey and proof included in the email claim's flattened args. The zkJWT vkey the
claim sends is pinned beside its hash (`ZKJWT_VK_BASE64` in `@obsidion/core/constants`, written by
the same `refreshZkJwtVkeyHash` bb output as `ZKJWT_VKEY_HASH` and the committed binary vk; Check D
enforces all three agree; sdk `getZkJwtVkey()` hash-checks on first use). Including the key prevents
clients from calling bb.js's `getVerificationKey`, which costs as much as a second proof.

The web wallet uses the sponsored fee path through the same `PaylinkService` as mobile. The
ClaimFPC-sponsored, TEE-attested create and claim process is implemented in
`PaylinkService.createSponsoredPaylink` / `claimSponsoredPaylink` (each wrapping
`buildSponsoredTeeOperation` — create resolves the funding-pull note via
`account.makeSpendMetadataResolver()`, claim via the escrow-keyed
`makePaylinkSpendMetadataResolver`). These added methods leave mobile's self-paid
`createPaylinkContract` / `claimPaylink` byte-for-byte unchanged. `createSponsoredPaylink` covers
both paylink types: an optional `email` argument (address, OidcKeyRegistry address, and zkJWT vkey hash) selects
the `paylinkEmail` escrow and passes the deposit arguments through the corresponding processor; the web
NewLink screen exposes it as "Require email to claim" and the fragment includes the paylink type and email
hint, and an optional `from_claimable` opens a grace window (default 0 = claimable immediately).
`claimSponsoredPaylink` supports both paylink types: an email claim passes `options.zkProof` (a
claimer-bound zkJWT proof) and the method builds the claim interaction that includes the proof with the
recipient + fresh authwit nonce appended. The web /link view claims email links in the browser
when a Google OAuth client is configured. The proof uses either an encrypted cache
(`ZkJwtStorage` over an MSK-derived WebCrypto AES-GCM `EncryptedStorageAdapter`, key domain
`zkjwt-store`) or a new Google OIDC id_token from a popup whose `nonce` is
`poseidon2(preimage, claimer address)` (same relay-through-localStorage shape as the X popup;
COOP removes access to `window.opener`), followed by the witness and UltraHonk proof in the browser
(`zkJwtProver.ts`, the ACVM/noirc_abi WASM `web/` entrypoints + bb.js `noir-recursive`, mirroring
the SIPA resolution prover). Both claim interfaces reject a wrong-account sign-in before generating the
proof: the Google request includes the link's email hint as `login_hint` (pre-selecting the right
account in the chooser), and the sdk's `assertJwtEmailMatchesCommitment` hashes the id_token's
email against the link's commitment and returns a named-email error before generating the
proof (the circuit still enforces the match). Apple remains app-only on web:
its email-scoped flow requires `response_mode=form_post` — a server endpoint this stack doesn't
have — so an unconfigured deployment (and any non-Google-account email) still opens the app.
`refundSponsoredPaylink` (email-only, using the refund intent instead of the claim intent)
supports the /link view's creator-side "Reclaim funds" action. It is offered once an email link this device
created remains unclaimed past `untilClaimable` (web deposits open immediately, so post-expiry is the
only refund window; the stored create row supplies creator identity and expiry, looked up by link
secret and paylink type. The deterministic `(masterSecret, day, n)` key derivation does not depend on the type, and
its free-slot check uses an address for each type, so a direct and an email link created the same day share
a secret. An expired creator link shows the reclaim action instead of the claim action because its claim
window has ended). The browser integration — config resolution, the X-session popup, the paylink/SIPA
components, the PXE startup sequence, the Vite plugins, and the Playwright end-to-end tests — is described in §3.8.

ClaimFPC deploys through the same network-generic pipeline as every other contract: `claimFpc` is a
`DEFAULT_CONTRACTS` entry, so `pnpm run:deploy -n <sandbox|testnet|mainnet> --includes claimFpc`
gets the shared `deployIfNeeded` idempotency (registry address + on-chain liveness + artifact hash),
`FPCManager.deployAndFundClaimFPC` → `FeeJuiceBridgeHandler` funding, and the registry write;
`ContractService` then resolves its address like any other contract on every client. After the
initial deployment, deployment transactions pay through the wallet's funded sponsorFPC, which is what
`ObsidionWalletBackend.getDefaultSendOptions` returns, but callers must request it.
Passing `.send()` a literal `{ from }` replaces those defaults rather than merging them and
sets the fee payer to the admin, who has no fee juice. `deployAndFundClaimFPC` and
the standalone PublicChecks publish therefore both resolve the defaults explicitly instead of
passing a bare `{ from }`. `FPCDeployer.deployClaimFPC` runs the TWO-PHASE shape the deterministic address requires: a universal deploy at `CLAIM_FPC_SALT` whose only initializer arg is the `CLAIM_FPC_PASSWORD` hash (sandbox uses the fixed `SANDBOX_CLAIM_FPC_PASSWORD`; `claimFpcPasswordHash`, sdk, mirrors the circuit's FieldCompressedString packing), then — gated on the `is_configured` utility, so a run that died between the phases resumes at configure — the one-shot `configure(password, config)` send. Both phases are idempotent by chain state, not by registry record. The counterfactual itself is PINNED per network in `CLAIM_FPC_ADDRESS_PINS` (`@obsidion/core/constants`, `{passwordHash, address}` — the address oxide's skim pool deposits to, so the pin is the value handed to their team): the sdk's `claimFpcAddressPin` test recomputes every pin from the freshly built artifact (an artifact, salt, or password change fails it — the signal to update the pin and re-share with oxide), and `deployClaimFPC` refuses to deploy a counterfactual that diverges from its network's pin. The only ClaimFPC-specific piece is its one-shot `configure` config,
built by `packages/backend/src/claimFpcConfig.ts`: the Registry EIP-712 domain separator, the
`OxideAccountFactory` + its clone `implementation()` read off L1, the domain-owner public key, the public skim-pool claim secret (oxide's `PORTAL_CONSTANT_SECRET`, imported from the vendored `@oxide/oxide-lib` — the same constant whose hash their `FPCFunderBOLD`/`OxidePortal` skim attaches to every FeeJuicePortal deposit), and
the sponsorable-call policy manifest. `buildClaimFpcConfig` derives every entry, builds the fixed 64-leaf tree, puts only its root in the config, and returns the JSON-safe manifest for publication beside the registry address. Policy `max_fee`s are DERIVED, never hand-set. The gas side has two parts, both code-level facts. The entrypoint's own overhead is the CONTRACT's number — `CLAIM_FPC_OVERHEAD_GAS`, the `#[abi(fpc_gas)]` global in `claim_fpc/src/main.nr`, which the circuit prices at the config's `max_fee_per_{da,l2}_gas` and charges once per batch, so a deploy cannot state it wrong. Its literals are pinned three ways, all CI-enforced. Against SIMULATION: the sdk `fpc/` suite sponsors a batch whose only call is `TestToken.noop`, a side-effect-free private function — a private tx is metered on its side effects, so that tx IS the overhead — and asserts both the gas the wallet would cap it at and the side effects the number is built from (the tx-request nullifier plus the spent SubscriptionNote, the refreshed note with its 16-field delivery log, the fee payer's public data write). Against the METERING CONSTANTS: `verifiedOverheadGas` re-derives the value in TS from `@aztec/constants` (`meterClaimFpcOverheadGas`, sdk — the Noir↔TS drift canary; the contract's own number is read back out of the compiled artifact's `#[abi]` global by `claimFpcOverheadGas`, contracts). And against MEASUREMENT: the same function cross-checks it to exact equality against the gas table. Each entry then budgets its call's WORST-CASE MARGINAL gas from a side-effect model (`claimFpcGasModel.ts`, sdk — the SAME derivation clients declare their gas limits from, `deriveClaimFpcGasBudgets`; the deploy adds only the price) — explicit tx shapes, no multipliers. A private tx is metered purely on countable side effects, so the fixed-shape flavors (`authorize_intents`, `entrypoint_setup_intents_only`, `broadcast_sipa_with_proof`) get their EXACT marginal, asserted equal to the measured table to the gas. The spend-bearing flavors (`transfer`, `withdraw`, paylink `deposit`) get the token's note/deposit recursion ladder priced at `SPONSORED_SPEND_RECURSIONS` maxed-out recursive calls (initial 2 notes + 2 deposits, then 8 + 8 per recursion — mirrored from the vendored oxide token and canary-checked against its source), with `publish_da` at its capsule-schema ceiling (the TEE picks the item counts, so the budget takes the bound the contract enforces). Paylink `claim` is the special case: its two enqueued public static `check_timestamp` calls flip the whole tx into the AVM metering regime, so its entry models every countable side effect at AVM rates and absorbs the regime delta for the base and `authorize_intents` too; the AVM opcode gas — the one term not derivable from side-effect counts — is solved as the residual of the measured bare claim tx. The measured table (`CLAIM_FPC_GAS_TABLE`, sdk — regenerated by running the sdk
`test/fpc/` suites with `CLAIMFPC_GAS_REPORT=1` against a fresh sandbox; the recorder rides each
suite's real sends as a staged-`finalize` wrapper, capturing the same
`totalGas + teardownGas + finalize delta` that `sendTx` turns into gas limits, so measurement adds
zero extra simulation) verifies the model but does not define it: fixed shapes must match it exactly, worst-case budgets must dominate it per dimension, and the `publish_da` chunking model must reproduce the measured claim pair (with/without the `publish_da` leg) to the gas. Any failed cross-check throws at config build. Pricing applies the deployer's fee-per-gas setting (`MAX_FEE_PER_DA_GAS` /
`MAX_FEE_PER_L2_GAS`, `claimFpcConfig.ts`; configuration values set from current base-fee
stats — `api.clustec.xyz/networks/{testnet,mainnet}/fees/stats`), which is also included in the config as `max_fee_per_{da,l2}_gas` so the circuit can price the overhead itself. The one fee decision a deploy
reviews is the price per gas, not the gas amount. Every whitelisted call type is measured. This includes
sponsored `transfer` and `withdraw` through their production batch shapes in the
AssertedToken TEE suite. The `publish_da` entry is zero because it is always included with the operation
whose DA it publishes, and that operation's worst-case budget already includes its capsule limit. A
missing measurement or failed model check stops the config build instead of deploying an
unverified value. Those constants come from the oxide tuple rather than any
sandbox-local file. `loadOxideTupleForDeploy` provides network-generic behavior by reading
the local `sandbox.json` on sandbox and the shipped `OXIDE_ENV_PROFILES` manifest elsewhere (deploy
runs ContractService with the oxide overlay deliberately disabled, so it cannot use
`getOxideClient()`). Because that config is immutable on-chain and every input is
deployment-coupled, `deployIfNeeded`'s address-based idempotency cannot tell a still-correct
ClaimFPC from one bound to a retired oxide deployment — the address does not move when the token,
broadcaster or registry domain does, so a skip leaves it sponsoring nothing and every sponsored call
is simply rejected. The deploy therefore records a network-scoped `hashClaimFpcConfig` fingerprint of the root-bearing config beside the network-scoped address in the registry record, and re-runs the deploy step when that network's fingerprint drifts or was never recorded. With the deterministic address, a drift re-run cannot silently land a new instance at the same coordinates: `deployClaimFPC` finds the live, already-configured instance, compares its on-chain config field-by-field against the intended one, and THROWS with bump-`CLAIM_FPC_SALT` guidance — applying a config change is an explicit salt-version (or password) bump, which is what moves the address and lets the fresh instance deploy + configure. The same record carries a network-scoped `policyManifest`; an idempotent skip backfills it so an existing deployment cannot remain unusable merely because the metadata was introduced later, and deploying another network cannot overwrite the address/root pairing. `ContractService` selects the active network's generic registry metadata (while accepting the original flat manifest shape during migration), and `loadClaimFpcPolicy` validates the manifest's version/depth, recomputes its declared root before sponsored-call construction, and returns the FPC address out of that same record — on a process's first registry read the metadata fetch is what repopulates the stored address, so an address read taken ahead of it can be a persisted pre-redeploy one paired with the freshly published root. The on-chain root check is still decisive if both registry fields are tampered with. The
fingerprint is structural, so a new config member is covered when it is added; both directions are
tested, since a hash that flapped would redeploy on every run and a user's `SubscriptionNote` is
held against one FPC address. The domain-owner PUBLIC key resolves in precedence order: a
`CLAIM_FPC_DOMAIN_OWNER_PUBKEY` pin, a locally-held private key (sandbox), then account-service's
`/domain/info`, which now publishes `domainOwnerPubKey` alongside the address — ClaimFPC verifies
NameClaim signatures in-circuit, so an address is not enough, and a public key is not a secret. A
whitelisted class, selector, or fee change still means a fresh instance (bump `CLAIM_FPC_SALT`);
the policy is configure-time immutable.

Pending: an actual testnet ClaimFPC deployment (the pipeline supports it; nothing is deployed to the
v5 testnet registry yet), and a registered X app plus its `OXIDE_ACCOUNT_X_*` secrets on the staging
tier — the X-session gate is implemented (§3.5), so enabling it there is configuration, not code. The
`deploy-contracts-{dev,staging}` workflows fetch `CLAIM_FPC_DOMAIN_OWNER_PUBKEY` from
`/obsidion/<env>/deploy/` warn-only (the currently deployed account-services predate the
`/domain/info` `domainOwnerPubKey` field, so the SSM pin is the only CI-viable source until they are
redeployed); the same warn-only fetch also pulls `/obsidion/<env>/deploy/` `CLAIM_FPC_PASSWORD` (the configure gate — deploy.ts fails closed via `assertFpcPassword` off-sandbox), so seeding those two SSM parameters is the manual prep before a `--includes claimFpc` dispatch (`iac/scripts/seed-staging-secrets.sh` generates the password; the shells come from the `deploy` bundle in `iac/modules/backend-tier`). The password reaches `deploy.ts` the same way every deploy secret does: the workflow's OIDC role runs `.github/scripts/fetch-deploy-params.sh`, which reads SSM Parameter Store (eu-west-2, `--with-decryption`), masks each value, and exports it into `GITHUB_ENV` for the deploy step's `process.env`. The skim-pool claim secret needs no SSM parameter or env var: `buildClaimFpcConfig` imports oxide's `PORTAL_CONSTANT_SECRET` from the vendored `@oxide/oxide-lib` (the preimage is the constant 0; its hash is pinned in their generated constants and verified equal to our aztec pin's `computeSecretHash(0)`). `REFUEL_OVERHEAD_GAS` is MEASURED and pinned like the entrypoint overhead: refuel is a fixed-shape tx, so the contract global carries the measured whole-tx gas exactly (da 224 / l2 659123), the gas table's `refuel` entry records the same measurement (regenerated with `CLAIMFPC_GAS_REPORT=1`), `claimFpcRefuelFee` asserts artifact == table before declaring limits, and the sdk e2e asserts a real send's simulated gas == the artifact global plus the tx-effect shape the number is built from. The configure + refuel path is sandbox-e2e'd in `packages/sdk/test/fpc/claimFpcRefuel.test.ts`: the password gate (wrong password rejected, second configure rejected), a portal deposit with the config secret claimed by a bare `NO_FROM` refuel whose fee comes out of the claim, and the `FpcRefuelService` discovering the deposit from L1 logs (filtering to the config secret's hash and skipping messages whose siloed consumption nullifier is already in the tree — admin funding bridges to the same address with one-off secrets and consumed skims both fall out here) and topping the FPC up end to end.

**Proof-gated SIPA self-broadcast (`broadcast_sipa_with_proof`, spike).** An `#[only_self]` private
function — a whitelisted `BySelf` batch member, not an entrypoint — sponsors a
`SIPABroadcaster.broadcast_sipa` call without a user signature; eligibility is a recursive Honk proof of
a user-side stealth resolution. Because it is a batch member rather than an entrypoint, the
**first broadcast uses `subscribe_with_name_claim`**: one transaction mints the fee subscription,
initializes the account, and publishes the deposit address, so the SIPA flow no longer needs a
standalone subscribe transaction (§3.8). Later broadcasts use `sponsor` as a one-call batch,
spending one `SubscriptionNote` use. The dispatching entrypoint handles quota, fee payment, and
phase behavior without SIPA-specific logic, and the broadcast does not
double-count a use. `#[only_self]` is the access control (aztec-nr injects
`assert(msg_sender == this_address)`), and being its own circuit is deliberate: the recursive verify
is not included in the same circuit as subscribe's 6 keccaks and 2 secp256k1 verifies, and a batch
without a broadcast pays nothing for one — which a typed optional-leg parameter could not achieve,
since a Noir conditional cannot branch out of a recursive verify's constraint cost. The owner's PXE
still supplies the subscription note via `additionalScopes: [fpc, user, …]`. Accepted constraint:
`user` is included in the call's arguments, which the entrypoint sees only as an opaque args_hash, so the
account whose quota paid and the account receiving the note need not match — benign, because the
proof binds `user` to a stealth key the sender must hold anyway and the quota spent is their own.
The `sipa_user_resolution` circuit
(`packages/contracts/circuits/sipa_user_resolution/`, the shared 115/458 recursion sizes) is the
recipient's mirror of oxide's `resolver_circuit`: same public-input layout, but the witness is the
user's stealth key (`G·user_priv == user_public_key`) and the shared secret comes from the ECDH's
other side (`resolver_pub · (user_priv · k)` — bilinear, so identical to the resolver's derivation;
the circuit fixture pins byte-equality of the recipient hash against the vendored resolver-side
fixture), while the recovery address stays bound to the user's key (a raw input-swap of the resolver
circuit would derive it from the resolver's key and remove the recovery option). The FPC
recomputes oxide's `compute_recipient_commitment(message_secret, user)` (poseidon2 over
`[shared_secret_salt, recipient]` under `DOM_SEP__SECRET_HASH`) as publics[0] — binding the
sponsored note content to the proof — pins `user_l2_address == user`, the config resolver pubkey,
and the config VK hash, enforces epoch-day freshness (anchor day ±1h midnight tolerance, expiration
capped like the fpc_lib date check), and emits a resolution nullifier
`poseidon2([recipient_hash], DOM_SEP__SIPA_RESOLUTION)` (a resolution is single-use). The config
adds the broadcaster address, resolver pubkey limbs, and VK hash. The fee ceiling is the `BySelf`
entry's `max_fee`, so there is no separate config field for it; dispatch is a typed cross-contract
call into the vendored
`sipa_broadcaster_contract` (new claim_fpc deps: vendored `oxide_lib` +
`sipa_broadcaster_contract`), hardcoding `resweepable: true` as oxide's own CCIP resolutions do — a
self-broadcast address that receives a second deposit stays sweepable instead of needing the
recovery flow, and since the flag is one of the SIPA's six CREATE2 immutable args, every client
predicts the address with it set (`SELF_BROADCAST_RESWEEPABLE`, sdk). Every service deployment pins
the SIPA block and emits the `BySelf` entry (`packages/backend/src/claimFpcConfig.ts` requires the
pins; `resolveClaimFpcSipaPins` fails the deploy loudly on a manifest without the SIPA surface —
self-generated deposit addresses are part of the product surface, and an FPC that rejects every
broadcast is a misdeploy, not a mode). Drain bound: the SubscriptionNote (must have
claimed/subscribed; broadcasts share `max_daily_tx` with other sponsored uses). Client-side:
`SipaSelfResolver`
(`packages/sdk/src/services/sipaSelfResolve.ts`) derives (day, nonce) → message secret → recipient
hash → recovery address from the user's stealth key and the resolver's registry pubkey — the stealth
ECDH helpers moved from front-core to sdk (`services/sipaStealth.ts`; front-core re-exports for its
existing consumers) — and `buildSipaBroadcastCall` (`claimSponsoredCall.ts`) builds the batch member
for the entrypoint that includes it, with `sipaBroadcastSelector` supplying the `BySelf` entry's
selector to config builders; proofs are generated by aztec-nargo + bb.js UltraHonk in
`test/utils/sipaResolutionProof.ts` (mobile would prove through bb-rn). **The web wallet's deposit
flow uses this path and no longer uses CCIP.** In
`packages/web-wallet/src/features/deposit/sipaGateway.ts`, Receive does not resolve data over HTTP.
It derives the address from the user's own stealth key, proves the derivation in the browser, and
sponsors the broadcast, so the browser no longer depends on the resolver gateway or its
`/svc/resolver` CORS proxy. The remaining deposit processing is unchanged: the
minted note is a real `SIPANote` on the same broadcaster, so `setupSipaDiscovery` /
`syncSipaDeposits` / `claimSweptDeposit` do not know the difference. Browser proving is
`features/deposit/sipaResolutionProver.ts` — witness through the ACVM + noirc_abi **`web/` WASM
entrypoints** (the packages' default export is the Node build and imports `fs`), proof through
bb.js UltraHonk on `noir-recursive`. The sdk's SIPA suite proves the same shape — noir_js witness,
bb.js proof, pinned vkey — over the compiled circuit read from `contracts/src/artifacts/target/`,
i.e. the build output CI caches and uploads to consumer jobs exactly as it does contract artifacts. No
aztec-nargo in the test path: `nargo execute` recompiles the circuit on every invocation (~17s of its
~18s), so a per-proof shell command repeats compilation already completed by the build. The vkey is not derived at runtime because deriving it costs about
what proving does, so it is pinned as `SIPA_RESOLUTION_VK_BASE64` in `@obsidion/core/constants` and
regenerated by `build_contracts.sh`, whose app_attest_chain VK-SSoT block is now a two-circuit table
using the same (`--circuit`-parameterized) generator. Both deployment and client behavior depend on
that pin: the deploy hashes it into ClaimFPC's immutable config, and the client sends the fields it
hashes. A mismatched pin rejects every broadcast and requires a redeploy;
`packages/sdk/test/services/sipaResolutionVkey.test.ts` pins it byte-for-byte against the circuit's
committed `target/vk/vk`. The deploy side is `resolveClaimFpcSipaPins`
(`packages/backend/src/claimFpcConfig.ts`), which reads the broadcaster off the oxide tuple and the
resolver's `stealthPublicKey` off the Registry record; `sipa` absent leaves the broadcast
deployed-but-unreachable (zero config — no vkey hashes to zero — and no `BySelf` entry). Resolver
selection must match
between that deploy and every client, or the config check fails even when each selected key is valid. Therefore,
`resolverSelectionPolicy` + `PREFERRED_RESOLVER_OWNER` moved from front-core down to sdk beside
`selectManifestSipaResolver`, which defines resolver selection for signup, discovery, and deployment.
Client-side bookkeeping: each address is single-use, so a view derives its own and no two senders
share one; the cost is a proof and one subscription slot per view, bounded by the same
`max_daily_tx` as every other sponsored use. The only entry reused across views is a derivation
whose broadcast was not included. The next view finishes publishing it because an address may
already have received funds. Sandbox end-to-end tests
(`packages/sdk/test/fpc/claimFpcSipaBroadcast.test.ts`): one transaction that subscribes, initializes the
account and broadcasts (asserting the note is discoverable, the account initialized, and the
allowance at `max_daily_tx - 1` — one tx, one use, not two), a second broadcast on `sponsor` taking
it to `- 2`, a direct-call negative proving `#[only_self]` rejects the old entrypoint shape, a
replayed-resolution negative, a per-circuit gate profile (evidence that the recursive verify is in
its own circuit), and the full L1 loop — Registry `predictSIPA`, fund the counterfactual address,
relayer-shaped deploy+sweep through `Pool.tippedDeposit` into the portal, then `store_deposit` from
the note's secret. No tampered-proof negative: validity is enforced at proving time and the sandbox
runs proverless.
Production open question: who generates proofs at scale — the user-side circuit as shipped, users
registered as their own resolver, or gateway-issued resolver-side proofs.

**Sensitivity:** the device cache stores the Grumpkin private key and the cert chain proof; both are
loaded from secure storage per-session.

### 2.3 Paylink types

A paylink lets a sender escrow tokens against an off-chain identity claim. Both types use the same
pipeline:

1. **Sender** computes a commitment specific to the paylink type and recipient identity.
2. Registers a small counterfactual, initializerless per-paylink escrow via `PaylinkService`, then
   calls `deposit(...)`. The deposit params
   `(amount, commitment_hash, token, [registry,] from_claimable, until_claimable)` are ordinary
   private calldata, are constrained into the escrow note, and the deposit emits a private log
   containing the ciphertext payload. At the end of the call the contract manually emits its
   one-time private initialization nullifier with
   `mark_as_initialized_from_private_initializer(self.context, false)`; claim, refund and note-sync
   entrypoints explicitly assert initialization because the contract has no `#[initializer]`
   macro. `amount`, `token` and the funder are transitively bound by the funding pull's authwit.
3. Generates a self-contained sharable URL: `https://paylink.zk.money/claim#<base64url-cbor>` (host
   overridable via `PAYLINK_DOMAIN`). The minimal reconstruction payload —
   `{secret, initHash, txHash, paylinkType, amount, commitment?, email?, taggingPublicKey}` — is
   included in the URL fragment as plaintext CBOR
   (`packages/sdk/src/services/paylink/paylinkInlineCodec.ts`). The email type also
   includes the plaintext recipient email (`email?`, ≤ `EMAIL_LEN` bytes) as a claimer-side display
   hint — the claim sheet shows which account to sign in with; enforcement stays with the on-chain
   commitment. Anyone holding the link can read the email, which is acceptable because the link is
   already a bearer secret addressed to that recipient. Both of a paylink's secrets are derived from
   the creator's master secret and a `(day, n)` nonce
   (`packages/sdk/src/services/paylink/paylinkKeys.ts`), under separate frozen domain separators —
   creation requires that master secret (or bring-your-own `paylinkKeys`); there is no random-key
   fallback. `day` is days since the unix epoch at creation, `n` the first free slot that day, probed against
   the chain and the local PXE (two devices racing the same slot revert on the duplicate
   initialization nullifier and retry). Because the contract instance is initializerless,
   `initHash` is always zero and the escrow address is a pure function of the key material. This
   enables master-secret-only recovery (see Refunds). A link
   holder knows `secret` but not the master secret, so the tagging secret stays creator-only;
   `taggingPublicKey` is therefore always included and is the _only_ public key the link includes — the recipient derives the
   other three master public keys (nullifier, incoming-viewing, outgoing-viewing) from `secret`,
   combines them with `taggingPublicKey` to reconstruct the address, and never learns the tagging
   secret. In v5 `PublicKeys` exposes only `ivpkM` as a raw point and keeps the other master keys as
   hashes, so the SDK caches the derived raw paylink master keys locally and answers PXE
   key-validation lookups by `pkMHash`. There is no server or encryption. The link is a bearer
   secret, so encryption would not protect it. The fragment is never sent to a host, keeping
   the payload out of request logs and `Referer` headers.
4. **Recipient** opens the link, decodes the fragment locally (no network call), and reconstructs
   the escrow contract address. Claimable balance, token, and claim window are read from the
   on-chain note.
5. Recipient calls `claim(...flavor_proof...)`. The contract verifies that the proof for that type commits to
   the recipient's identity, nullifies the paylink note (marking it "claimed"), and transfers tokens
   to the recipient.

**Universal-link interception:** paylink hosts are `paylink.zk.money` (Ethereum + Aztec mainnet) and
`paylink.test.zk.money` (Sepolia + Aztec testnet), split into two paths — `/claim#<payload>` for
**payment links** (funds to collect) and `/request#<payload>` for **payment requests** (a bill to
pay). iOS treats these as universal links via the Associated Domains entitlement
(`applinks:paylink.zk.money`, `applinks:paylink.test.zk.money` in
`packages/mobile/wallet-mobile/ios/walletmobile/*.entitlements` + `app.json`), so tapping a paylink
opens the app when installed. The domains are served by `packages/paylink-web` — a static site on
Vercel that serves the `apple-app-site-association` file
(`.well-known/apple-app-site-association`, pinned to `Content-Type: application/json` via
`vercel.json`, scoped to the `/claim*` and `/request*` components) that binds the domains to app ID
`YL5MS3Z639.xyz.obsidion.mobile`. With the app uninstalled the browser falls back to that (currently
blank) page — `vercel.json` rewrites `/claim` and `/request` to `index.html` so the bare path (the
payload is fragment-only, never sent to the host) renders instead of returning a 404; the paylink UI will
be added to this package later. DNS CNAMEs to Vercel are defined in `iac/accounts/prod/dns.tf`.

**WebAuthn RP domain (`auth.zk.money`):** passkey credentials are a separate association from
paylink universal links, so they use a separate host. `auth.zk.money` is the WebAuthn Relying
Party — `PASSKEY_RP_ID` in `packages/mobile/wallet-mobile/src/platform/passkey/rp.ts`, mirrored by
the `webcredentials:auth.zk.money` entitlement (both `*.entitlements` + `app.json`). It is served by
`packages/auth-web`, a second static Vercel site (kept separate from paylink-web so the RP files are
not co-served on paylink domains) whose `.well-known/apple-app-site-association` names the app as a
`webcredentials` app, and whose `.well-known/webauthn` related-origins file grants other origins
(currently `recovery.zk.money`) the right to use this RP. The RP cutover from the prior
`obsidion.xyz` binding invalidates existing passkeys; the synced passkey identity map
(`PasskeyIdentityMapStore`) handles this via a schema-version bump (`IDENTITY_MAP_VERSION` 1 → 2) —
a pre-cutover document is discarded when read and each entry is now tagged with the RP it was registered
under, so obsidion.xyz-era credentials never resolve and the user re-registers under
`auth.zk.money`. Deployment order is required: `auth.zk.money` must serve its AASA and Apple's CDN
must cache it (~24h) before an app build with the changed RP is released, or passkey operations fail.

In-app routing of an opened **claim** link runs through `usePaylinkDeeplink`, which normalises the
link and presents the global claim sheet; a `/request` link is normalised by `useRequestDeeplink`
(mounted at the root via `PaymentRequestClaimMount`) and routed to the Send tab as
`?openRequest=<fragment>`, where `PaymentLandingScreen` decodes the fragment: a fixed-amount request
opens the **RequestPay review sheet** (`NativeRequestPayView` — review → sending → success/declined,
backed by `usePaymentFlow`'s confirm gate), while an "any-amount" request opens the amount-entry
send flow (see the payment-request paragraph below). **Prod host note:** the backend IaC
(`iac/modules/backend-tier`, staging-enabled) reserves `paylink.<service_domain_suffix>` for a separate
paylink-storage API (encrypted blobs by hash — §5); there's no collision today (this landing page's
test host is `paylink.test.zk.money`, the API is `paylink.staging.zk.money`, and the prod tier
doesn't enable paylink yet), but when prod enables it, `paylink.zk.money` must serve **both** the
static AASA/fallback here and the API's hash paths via one host's path routing.

| Type                      | Identity → commitment                                                                            | Claim proof                                                      | Registry contract?      |
| ------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | ----------------------- |
| **Email** (`sendToEmail`) | `poseidon2(31-byte little-endian packed email bytes)`, fixed 3-field domain for `EMAIL_LEN = 64` | Google/Apple zkJWT; packed `iss`/`sub`/`email`/`aud` commitments | Yes (`OidcKeyRegistry`) |
| Direct                    | 0                                                                                                | N/A                                                              | No                      |

**Direct paylink note sync:** `PaylinkService.sync_notes` wraps PaylinkDirect's `sync_note()`
`#[utility]` read — reconstructs the escrow contract in the PXE and runs `view_note` without
spending the note. Used on cold reconstruct paths (benchmark / claim prep) to discover the escrow
note before claim or refund. Returns a display-ready `PaylinkNoteView`: raw on-chain fields plus
`amount`, `claimableFrom`/`claimableUntil`, `validUntil` (ISO), `expiresAt`, and claim-window flags
(`isInGracePeriod`, `isClaimable`, `isExpired`, `status`).

**Self-tagged deposit notes (cold claim):** the create deposit is dispatched with
`sendMessagesAs = paylink` (`createPaylinkContract`), so the balance note is tagged
`(paylink → paylink)` rather than `(creator → paylink)`. PXE note discovery scans
`getSenders() ∪ keyStore.getAccounts()`, and reconstructing the paylink installs it as a keystore
account — so a cold claimer discovers the note from the link alone, with no
`registerSender(creator)`. The same tx-level tag sender also flips the creator's change note to
`(paylink → creator)`; its discovery then depends on the creator's paylink registration being live
at the next balance sync (refund reconstructs the paylink first, so it is unaffected). Speed-up of a
pending create would re-tag `(creator → paylink)` — currently UI-unreachable, so left as a guarded
TODO rather than passed through `PendingTxRecord`.

**Refunds:** the deposit calldata includes `from_claimable` and `until_claimable` timestamps. If the
recipient never claims, the depositor can claim back. Refund is depositor-only and rebuilds the
paylink key material from `secret` plus the **tagging secret**, so the reconstructed address matches
the deposit's and the spend includes the real master tagging secret key. A claimant instead
reconstructs the address from `secret` + the `taggingPublicKey` included in the link and never needs
the tagging secret. Refund needs four inputs — `secret`, `initHash`, `txHash` and `taggingSecret` —
of which the share link includes the first three; the link never includes the tagging secret. A refund gets the required data from
one of two sources: the stored paylink row (`PaylinkTransaction.taggingSecret`) or the
master-secret-only recovery scan (`PaylinkService.recoverPaylinks`), which needs no link and no
local state — derive the `(day, n)` key grid, compute each counterfactual address (zero
`initHash`, keys as the only variable input), probe its private initialization nullifier in the
public nullifier tree, and read the deposit `txHash` out of the hit block's tx effects. A depositor
therefore enumerates and refunds every paylink they ever created from the passkey alone.

**Email commitment migration:** zkJWT email claims now hash bounded strings by packing bytes into
31-byte little-endian field chunks and hashing the fixed max chunk count for each claim (`iss`: 2,
`sub`/`email`: 3, `aud`: 5). Bytes at or beyond the actual JWT claim length are ignored while
packing. This deliberately changes `pre_email_hash`, `sub_hash`, `email_hash`, `aud_hash`, and
`h_iss`, so old email paylinks, zkJWT proof caches, registry `sub_hash` mappings, and allowlist
entries must be reseeded rather than migrated in place.

**OIDC key registry (`OidcKeyRegistry`):** the email type's zkJWT proof is verified against an
on-chain registry of trusted Apple/Google JWKS. The zkJWT circuit emits the issuer hash `h_iss` (7th
public input, packed identically to the registry's `processIssuer`), and keys are scoped per issuer
behind a monotonic generation counter — validity is `jwks_allowlist[poseidon2(h_iss, gen, jwk_id)]`
at the issuer's current `gen`. Rotation is one atomic
`set_issuer_jwks(h_iss, [jwk_id; MAX_KEYS_PER_ISSUER=10], count)` call that bumps the generation and
rewrites the whole current set; invalidating an issuer is bumping the generation with no writes
(O(1)). The generation is stored only on-chain and is never a proof input, so a routine re-sync that
re-lists the same keys keeps already-issued proofs valid. Two roles: a hot **operator** (the backend
JWK cron) rotates keys/auds; a cold **guardian** can invalidate issuers, pause claims, and rotate
the operator, but cannot write keys. `PaylinkEmail` binds the registry address + zkJWT `vkey_hash`
at deposit and reads them at claim. The claim-time check `assert_valid(h_iss, aud, jwk_id, iat)`
also gates token freshness — it asserts `now <= iat + IAT_ALLOWED_DELAY` (14 days) so a cached zkJWT
proof cannot claim indefinitely after the email is reassigned to a new owner. This freshness check is
included in the single enqueued public view that `claim` already makes, so `claim` makes no extra public
call to read the block timestamp; it runs after the aud/jwk asserts so those revert reasons are returned
first. (The contract is `OidcKeyRegistry`; the `oidc-jwk-cron` worker maintains it — see §3.5.)

**Claim status model:** "claimed" is _not_ a stored bit. It is `nullifierExists(paylinkNullifier)`,
derived from the nullifier tree. The same nullifier cannot be claimed twice.

**No backend:** paylinks do not use a backend. The payload is stored only in the link; nothing is
stored off-device. The decoder fails closed on malformed/oversized fragments (hard ≤512-byte cap
before CBOR decode). A leaked link is recoverable by the sender via the on-chain `refund_pre_claim`
/ `refund_post_claim` path.

**Payment requests.** A payment request asks another person to send a specified amount to the
requester. Nothing is escrowed and no
contract is deployed — a request is off-chain metadata plus a notification, resolved by reusing the
existing L2 send flow (`usePaymentFlow` → `resolveTagViaRegistry` → `TokenService.sendToken`). Two
paths share that fulfilment: a **contact** request (announced to a saved contact) and a **shareable
link** (`…/request#<fragment>`, openable by any app user). Both use a `requestId` join
key so a fulfilment matches its request across devices. Delivery uses two codecs. Contact requests and
their fulfilled or declined signals use a custom XMTP content type
**`obsidion.xyz/payment-request:1.0`** (`packages/sdk/src/xmtp/AztecPaymentRequestCodec.ts`) — a
`kind`-discriminated `request` / `request-fulfilled` / `request-declined` union (JSON payload,
mirroring `aztec-send-transfer` / `connect-back`), with generic per-kind fallbacks to avoid leaking
request details to non-Obsidion clients. Link requests encode the request in the URL fragment
as integer-keyed CBOR (`packages/front-core/src/core/paymentRequest/requestInlineCodec.ts`) — same
fail-closed ≤512-byte posture as the paylink codec, with the amount as a 16-byte u128; expiry is
checked **soft at the UI**, never in decode. The encoder emits **wire format v3** (v1/v2 remain decode-only): the `requestId` is a 254-bit BN254 field carried as 32 raw bytes (minted via
`Fr.random()`, hex-stringified in stores and XMTP signals — sized to ride a future transfer-log
`reference` field so a payment can one day link back to its request on-chain), the requested token
is identified by its required L2 `tokenAddress` (the env tuple's one L1↔L2 pair makes the L1
counterpart derivable; this is also what fulfilment verification compares), an optional
`requesterAddress` lets the payer pin the recipient against tag re-registration, and an optional 20-byte `sipaAddress` is the requester's self-broadcast L1 SIPA so an accountless payer can paint the deposit QR from the fragment. Web mint derives a fresh SIPA, sponsors `broadcast_sipa_with_proof`, and **does not persist or reveal the URL until `sendTx` returns** — the link is a bearer document that leaves the device, unlike Receive which can publish in the background. Mobile mint still emits v3 without `sipaAddress` (no on-device self-broadcast rail yet). A packet with an embedded SIPA fulfils from L1 by transferring to that address (the relayer already watches published SIPAs with no listen timeout); packets without one still CCIP-resolve a fresh SIPA from the embedded tag at consume time. The SIPA is the L1 payee: a later tag re-registration is a warning on the accountless surface, not a gate.
**Payer-side v3 enforcement** is uniform across mobile and web: the packet's `networkId` compares against the live **rollup address** (never the `aztec-<network>` label the XMTP signals use), a present `tokenAddress` must equal the wallet's asserted token (mobile: the oxide tuple's `l2Token` via `loadOxideManifestTuple` in the link-open gate; web: `tuple.l2Token` in `validateRequestPacket`), and a present `requesterAddress` is pinned at the send-time tag resolution — the one place funds are aimed (mobile: `usePaymentFlow`'s `expectedRecipientRef` right after `resolveResult.l2Address`; web: `sendToContact`'s `expectedL2Address` arg) — with a mismatch aborting the send. v1/v2 links (no addresses) are tolerated in with-account flows and rejected on the accountless web surface, where the token pairing would be unverifiable. Declines stay unpinned — a declined signal to a re-registered tag moves no funds. The orchestration lives in front-core
(`RequestBroadcaster.announce/signalFulfilled/signalDeclined`, `RequestReceiver` over an injected
`RequestStoreWrites` port); the shared `XmtpInboxReceiverDriver`
(`packages/front-core/src/xmtp/inboxDriver.ts`, consuming the platform XMTP client behind the
`XmtpClientManagerLike` port in `xmtp/types.ts`) dispatches inbound `payment-request` messages to
the receiver, and `RequestDelivery.announce` (a no-op stub in `requestStorage.ts`) is reassigned at
bootstrap to the real `RequestBroadcaster` interface. The payer uses the **RequestPay
review sheet** (`NativeRequestPayView` on `PaymentLandingScreen`), opened for both a fixed-amount
link (`?openRequest`) and a stored incoming request (`?openRequestId`, from the Home card / pending
/ activity rows). Send invokes `usePaymentFlow` (arming the confirm gate on open, re-arming if a
proving cancel returns to review), and Decline updates the stored row via `useDeclineRequest` (or,
for a link with no local row, resolves the requester and signals directly) before showing the
declined step. When a fulfilling send confirms, the payer signals `request-fulfilled` back; on the
requester's side that signal is **binding- and verification-gated, never trusted alone**. Sender
binding (`RequestTagBindingResolver`, configured on web via `verifyTag` and on mobile via
`resolveTagViaRegistry`): the DM peer must own the Registry's published XMTP binding for the tag it
claims — the wire `requesterTag` on an announcement and the stored row's `contactTag` on an update — with a
mismatch skipped and a resolver transport failure deferred. Fulfilment verification
(a `TransactionStorage.findByTxHash` lookup + the store's `findById`/`recordFulfillmentClaim`): the
receiver looks the cited tx hash up among verified `action:"receive"` rows (written only after the
transfer verifier proved the on-chain `TransferEvent`) and updates the row from `pending` to `fulfilled` (chat bubble →
Received) only when the verified transfer's token + amount satisfy the request; if the transfer
hasn't verified yet, the signal only records the claimed hash on the still-pending row and
`requestFulfillmentReconciler` (`packages/front-core/src/xmtp/requestFulfillmentReconciler.ts`,
subscribed to `globalEventEmitter.incomingTransfer`, which fires from both the driver and the
pending-hint-poller ingest paths) completes the join when it lands. A claimed SIPA deposit is the L1 twin: `sipaRequestFulfillment` (`packages/front-core/src/core/paymentRequest/sipaRequestFulfillment.ts`) matches `SIPADepositStore` records to outgoing rows by mint-time `sipaAddress` (net ≥ requested; any-amount on first claim) and completes the same `applyStatus(fulfilled)` join — web arms it from `useSipaDeposits`, independent of XMTP. Mint already published that SIPA, so note discovery (`broadcast`) is not payment. Packets without `sipaAddress` (mobile mint / CCIP consume-time resolve) still have no L1 join. Verification also lets an
unbindable link row (`contactTag: ""`) accept fulfilment from any peer — the on-chain check
replaces the binding there — and only ever applies to `direction:"outgoing"` rows (the payer flips
their own incoming row locally). A decline signals `request-declined` (→ Declined); declines have
no on-chain verification, so they remain strictly binding-gated. The confirming send also **adds the requester as a contact automatically**
(`PaymentLandingScreen` stores `packet.requesterTag` when the link is active, and on send
confirmation resolves it via `resolveTagViaRegistry` + writes it to `ContactStorage`, mirroring the
QR-scan contact add) — the request packet always includes the requester tag, so a request link's
sender is always known. The escrow `/claim#` link does not include a creator tag, so a claim has no sender
to auto-add. **Single-fulfilment:** the first _verified_ fulfilment for a link's `requestId` closes
the one row under a monotonic status guard; later payers still transfer on-chain but aren't linked
to the closed request. "Any amount" links store amount 0 and fulfil on the first payment. No backend
and no new contract — the `paylinkStorage` API host stays untouched. (Out of scope for now: a no-app web landing page, and multi/donation links.)

**Paylink conversion analytics.** L2 hides paylink activity, so the app reports events to measure where users stop and how long links remain unclaimed. The reporting model limits the data exposed. The web wallet emits two consent-gated events — `created` from the creator's device and `claimed` from the claimant's — to zkmoney-api's `/paylink-events`. Each event includes only a stage, the `flavor` field, an amount **range**, an app version, and a join key. Exact amounts, precise timestamps, addresses, tags, and every bearer value (`secret`, the link URL/fragment) stay on the device. Failures use the closed `FailureCode` enum and never include error text. Emission occurs outside the create or claim transaction's `try/catch` and handles its own failures without rethrowing, so an analytics failure cannot fail a settled payment.

The join key is derived in two stages because there is no safe public paylink identifier. The link fragment is a bearer secret, and the only value both parties share is the public on-chain `initHash`. The device sends `paylink_ph = SHA-256("zkm/paylink-analytics/v1" || initHash)` and the service stores `paylink_pid = truncate(HMAC-SHA256(ANALYTICS_PEPPER, paylink_ph), 64 bits)`. The client hash keeps the raw field out of the request, but any chain observer can recompute it because the domain prefix is included in the bundle. **Only the server-held pepper prevents mapping the stored key back to the paylink.** The route therefore logs zod issue paths and PostgreSQL error codes but never request bodies, and access logging is disabled for the distribution. A logged `paylink_ph` combined with an IP address and a precise arrival time would expose the correlation that the stored data removes. Rotating the pepper without a transition window is destructive: a link created under one pepper and claimed under the next produces two pids that do not join and appears as a false expiry increase. Rotation therefore requires a dual-pepper window at least as long as the 30-day claim window. The `pepper_version` column keeps data for different versions separate.

**Tx timing analytics.** The web wallet also reports the duration of each transaction lifecycle phase. The sdk's benchmark registry correlates the two measurement sources for a transaction by operation id: the TEE measurement (the `enclave` phase, which is the oxide TEE signing period inside the staged-execution finalizer and is captured by both the account-entrypoint and ClaimFPC-sponsored builders) and the proving measurement (`sync`, `simulation`, `userWitgen`, `kernelWitgen`, and `proving`, from `sendTx` after submission). It emits one sample per completed transaction. The web wallet binds the sdk capture flag to the current analytics consent setting through a runtime predicate override because the browser has no build-time environment variable for the mobile benchmark flag. When analytics is disabled, no timing measurements run. A change to the consent setting takes effect on the next transaction. Each sample is sent as a `tx_timing` event to `/events`, and emission checks consent again. The event includes the flow kind (`send`, `withdraw`, `paylink-create`, or `paylink-claim`), status, rounded phase durations in milliseconds, and the number of notes the transaction nullifies (`notes_used`). It includes the count only, never values or owners. The count comes from the TEE measurement's collected effects and supports analysis of the relationship between duration and note count. The event contains no payment data, so it uses the ordinary session-scoped events table instead of `/paylink-events`. Web flows create the operation id at the call site for paylink creation, paylink claims, and contact sends. A flow that does not pass an operation id produces no sample.

**SIPA deposit analytics.** The web wallet also reports consent-gated Add Funds events on `/events`: the screen opening; address resolution starting, succeeding, or failing, including the duration and whether the unpublished-derivation cache supplied the address; each stage duration, including the ZK resolution proof duration; publication succeeding or failing, including the proof and sponsored broadcast duration; the sender-side funding send, including its duration and amount range; and each sweep becoming visible in the balance, including the discovery-to-claim duration. Events never include the deposit address, tag, or exact amount. Failures use the closed `FailureCode` enum.

**Withdrawal analytics.** The web wallet reports consent-gated withdrawal events on `/events`: the screen opening, confirmation, and submission, including the confirmation-to-L2-mine duration and amount range. The sponsored send resolves only after the L2 receipt, so submission and mining coincide. It then reports the L1 stages from the persisted withdrawal record's timestamps: finalization readiness, including the confirmation-to-ready duration, and finalization, including the ready-to-release and total durations. The L1 reporter compares record phases with a `localStorage` map keyed by the withdrawal's random local id. If the L1 wait continues after the tab closes, it is reported once after the next mount. Events do not include the recipient, exact amount, or any transaction hash.

**Contact-send event.** The web wallet reports each settled contact transfer as a consent-gated `send_submitted` event on `/events`. The event includes the confirmation-to-mine duration and amount range. Failures emit the closed-enum `action_failed`. Events do not include the tag, recipient, or exact amount. Per-phase proving durations use the transaction timing pipeline.

Ingest is append-only with no unique constraint because `paylink_ph` can be derived from chain data. An idempotency key would allow an observer to insert a fabricated row before the genuine row and permanently displace it. Duplicates are removed at read time instead. `DISTINCT ON` selects the earliest row per pid and stage, so the reported bucket and hour come from the same row. `CHECK` constraints enforce the closed enums at the schema level as well as in the route validator. `rds-bootstrap.sh` creates the `zkmoney_reporting` group role in the master database rather than in the migration because the per-service login role that runs migrations has no `CREATEROLE`. A local PostgreSQL instance does not have this role, so the migration warns instead of failing. Membership in that group gives analysts access to the paylink reporting views. `ts_hour` is set to `date_trunc('hour', now())` at insertion and is the only time column, so there is no precise timestamp to correlate with an L2 transaction. The views compute all derived values, including time-to-claim buckets, expiry after 30 days without a claim or refund sibling, and k-anonymity. All views aggregate by ISO week and suppress groups with fewer than five distinct pids. The reporting role has access only to those views. Three remaining cases are reported: the fastest time-to-claim bucket is named `same_hour` because hour truncation gives ±1 hour resolution; an orphan-claims view counts claims whose creator did not consent, because the two-device workflow has two independent opt-in decisions; and a conflicts view counts pid and stage pairs with contradictory amount buckets. The unauthenticated route allows a chain observer to insert a fabricated row that earliest-row deduplication then selects. This is an accepted risk for internal analytics, and the conflicts view reports it. In v1 only the web wallet emits events, so every row has `flavor: "direct"`. `refunded` is reserved in the schema because the web wallet has no refund UI and the analytics wrapper is web-only.

### 2.4 L1↔L2 token bridge

zk.money uses Oxide for SIPA deposits and L2→L1 withdrawals. This section covers the wallet's submission, persistence, discovery, and tracking behavior. Oxide maintains the bridge protocol, contracts, proofs, and production processing.

#### 2.4.1 SIPA deposits

SIPA is the live L1→L2 deposit flow. A sender funds a fresh counterfactual L1 address. The recipient wallet discovers the corresponding private L2 note, stores a `SIPADepositRecord`, watches the deposit until its L1→L2 message settles, and runs `store_deposit` in the recipient PXE. `store_deposit` is a local utility simulation, not a claim transaction; the token contract consumes the stored deposit during a later transfer or withdrawal.

Self-initiated deposits may record `resolved`, `funding`, and `funded` before note discovery. A normal third-party deposit starts at `broadcast`. The wallet requires a fresh non-zero address, retains the note inputs needed for recovery, and retries incomplete funding, sweep, and settlement reads without blocking other deposits.

The [zk.money SIPA guide](docs/bridge/sipa-deposits.md) documents wallet storage, synchronization, recovery, and UI behavior. Oxide defines the address derivation, proof, contract, fee, and bridge mechanics in its [SIPA design](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/engineering-design-docs/sipa.md).

#### 2.4.2 Withdrawals

**Submission.** `TokenService.exitToL1Private` authorizes and submits the private L2 burn. The current wallet sets `processorTip` and `proverTip` to zero, so the L1 recipient receives the requested amount. A future withdrawal-fee policy is not implemented.

**The sponsored burn (web).** The web wallet has no fee service, so its exit uses ClaimFPC:
`TokenService.exitToL1PrivateSponsored` wraps the same withdrawal operation in a `NO_FROM` FPC
batch — `[authorize_intents, withdraw, publish_da]`, inside the FPC's 4-call budget — with the user
authorizing `{caller: FPC, action: withdraw}` as an intent (one passkey signature; the fresh
`authwit_nonce` keeps repeat identical withdrawals from colliding on the authwit nullifier).
`withdraw` is a `ByAddress` entry on the ClaimFPC whitelist (`claimFpcConfig.ts`; deploy-time
immutable, so enabling it was a redeploy). The published log and everything downstream are identical
to the self-paid path.

**Persistence and tracking.** The submitting front end creates a local `WithdrawalRecord` in `WithdrawalStorage` before signing, proving, or submitting. Once the burn is mined, `WithdrawalTrackingService` advances the record through `submitting → l2_mined → awaiting_proven → finalizing_l1 → done`. It derives the finalization key from the mined burn effect and the active deployment context, waits for a proven or finalized L2 receipt, and asks an injected SDK `WithdrawalFinalizationReader` whether the L1 release completed. Resolving the L1 transaction hash is best-effort and does not block `done`. Mobile and web construct the reader at startup and use `resolveWithdrawalWiring` for deployment-specific context, so front-core performs no contract calls. The `RecordStorage`-backed record also feeds `BridgeActivityFeed` (§3.3).

**Oxide boundary.** Oxide defines the upstream withdrawal protocol, including its published withdrawal data, proofs, Pool, Portal, production processor, caps, freeze behavior, and refund mechanics. zk.money does not run a production withdrawal relayer and does not restate those upstream rules here. See [Oxide's withdrawal design](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/engineering-design-docs/oxide.md#withdrawal). The local runner exists only for sandbox integration.

**Failure vs delay.** Terminal `failed` is used only for a definitive pre-mine local error, such as validation, signing, or burn submission failure. A post-mine stall is a derived, non-terminal `delayed` state. "Check again" polls the existing record; it never submits another burn. Slow proof publication, processing, indexing, or RPC responses change the completion time, not the validity of the mined withdrawal. The [zk.money withdrawal guide](docs/bridge/withdrawals.md) documents the phase machine and retry rules.

**Phase display.** Both clients derive the displayed steps from front-core's `WITHDRAWAL_STEPS` and `withdrawalStepIndex` in `core/services/bridge/withdrawalSteps.ts`. Mobile renders the transaction-detail step list through `platform/bridge/txDetail.ts`. Web renders `WithdrawalDetailModal` with the shared `StageProgress` component and keys the open modal by `localId`, so changes to the record remain visible while the modal is open. Web also shows the derived `delayed` state and a "Check again" action. The step list appears only while the withdrawal is in progress. Terminal rows show the burn and release transactions instead of the step list. A `failed` withdrawal remains at its current step because the record does not store the last completed step.

### 2.5 Tag resolution (L2 path)

All tag operations use Oxide's on-chain Registry. `validateTag` normalizes the accepted handle, `composeWireNameHash` hashes `<tag>.<ensDomain>` for the active environment, and `RegistryTagResolver` combines that hash with the SDK's `readUserByNameHash` read. A zero account is `notFound`, a rollup-version mismatch is `staleRollup`, and an RPC or transport error remains retryable.

In-app sends, contact creation, QR verification, incoming-transfer checks, and onboarding availability checks use this resolver. Onboarding registers the tag through `userSignup` (§3.4.3). A resolved account may also expose its signed XMTP binding; an absent or invalid binding returns no XMTP address without making the tag unresolved (§3.3).

Tag rename is disabled because account-service sponsors `userSignup` and `updateUserL2Address`, but not `updateUserNameHash`. Own-tag recovery uses the local profile store, the synced Keychain identity map, and a profile form. The user enters the remembered tag, the wallet resolves it through the Registry, confirms that it maps to the current address, and restores it in local profile storage. The Registry stores only the one-way `nameHash`, so it cannot recover a forgotten plaintext tag or perform reverse address-to-tag lookup. The on-chain account and funds are unaffected.

### 2.6 Trust model summary

This table covers services that zk.money operates or directly depends on. Oxide owns the upstream resolver, bridge contracts, proof systems, processors, caps, freeze behavior, refunds, and their trust assumptions. See Oxide's [SIPA design](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/engineering-design-docs/sipa.md) and [withdrawal design](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/engineering-design-docs/oxide.md#withdrawal).

| Component | Can learn | Can block or change | Cannot |
| --- | --- | --- | --- |
| email/OIDC registry | Email proof events and the configured issuers, clients, and keys. | Delay JWK or audience updates and prevent email paylink claims. | Forge a Google- or Apple-signed JWT. |
| account-service | Tag-claim requests, including `nameHash` and `keyId`. | Refuse sponsorship and block onboarding. | Change the signed name or sign a browser claim for a name other than the verified X handle. |
| Pimlico L1 paymaster and bundler | Sponsored UserOps, including sender, calldata, and gas. | Refuse sponsorship or bundling and block onboarding. | Redirect an operation because the client retains the operation fields and the account signs them. |
| ObsidionFPC operator | FPC accounting and configured trust roots and verification keys. | Pause sponsorship or rotate trusted roots and verification keys. | Forge a proof accepted by the current configuration. |
| Apple App Attest root | Device attestations. | Forge device identity if Apple's root is compromised. | Forge zk.money's backend signature. |

**zk.money invariant.** No zk.money backend receives a user's signing keys. A service can observe, delay, or refuse a request, but the client or account signature binds the user-selected operation. ClaimFPC and paylink proofs are checked on-chain. Oxide documents the bridge proofs and rules that prevent fund redirection at the links above.

**XMTP binding is public and permanent.** The Registry publishes `{tag ↔ account ↔ L2}`. An account's published XMTP binding (§3.3) adds `{xmtpAddress ↔ account}` and emits an on-chain `DataChanged` log filterable by the pinned key. An unsponsored self-call can replace the current value but cannot erase its history. This is an accepted tradeoff: tags are public, and the wallet protects transaction privacy rather than handle unlinkability. The wallet publishes the binding during onboarding (§3.4.3), and its signature proves control of the published XMTP inbox.

**Deployment identity.** The Oxide manifest overlay (§3.2.1) updates Oxide-owned addresses at runtime, while the vendored Noir and Solidity artifacts are pinned to one deployed version for class-ID and VK parity (§5.5). A deployment whose contract sources differ from the pin would cause the two to become inconsistent. A deployment on a different but **interface-identical** version, with the same contract sources and class IDs or VKs, does not. One pin can therefore support several such deployments, and it can differ from a live deployment's `expectedGitSha`. The wallet reports actual drift with a non-blocking **startup `gitSha` warning**. When the active environment profile sets `expectedGitSha` (both `dev` and `staging` do), `OxideEnvRegistryClient` logs a warning if the applied tuple has a different non-empty `gitSha`. The operator must update the pin before relying on a smoke test. `expectedGitSha` tracks the deployment version, not the `vendor/oxide` pin. A contract update can advance `vendor/oxide` to a newer interface-identical version shared by other deployments, while a profile SHA changes only when its deployment is redeployed (§5.5). The warning therefore appears when a deployment no longer matches the SHA in its profile. If a profile SHA is updated before an upcoming deployment, the warning remains until that deployment completes. The warning does not prevent the tuple from being applied, and no warning is emitted when `expectedGitSha` is unset.

### 2.7 QR / link contact handshake (serverless, Mode 1)

Two users become mutual contacts (and can then pay each other) by one scanning the other's QR. The
handshake is **fully serverless and unencrypted by design**: there is no upload, no blob store, and
no party that can revoke a code. Alice's app builds a self-contained packet, encodes it inline into
the link fragment, and renders the QR offline; Bob's app reads it with no network call.

**Link.** `{name}.zk.money/connect#<base64url-cbor>`. The whole packet is included in the **hash fragment**, so it is never sent to any web server; the route (`/connect`) distinguishes a handshake link from a bare `{tag}.zk.money` user link. The `{name}` host is the sharer's tag and is **required for a registered, discoverable user**: the scanner uses it for the registry cross-check (`verifyTag`), and the no-app web fallback resolves `{name}.zk.money/connect` to a fresh SIPA address (web page + AASA/universal links are a deferred unit, but the name is included now so they can be added without a format change). Only a non-discoverable or forward-compatible sharer with no tag omits it (`zk.money/connect#…`); that link includes its receivable target in the packet's `stealthAddress`/`l2Address` instead, and skips the registry guard.

**Packet (codec in `@obsidion/front-core` — `handshakeInlineCodec.ts`).** CBOR with **integer map
keys** + raw byte strings, base64url'd. Fields: `version` (`{format}:{chain}`, split into pinned
`FORMAT_TO_CBOR`/`CHAIN_TO_CBOR` ints, independent of the `Network` enum order), `kind`
(`"handshake"` today; `payment-request`/`privacy` reserved), `xmtpHandle` (20B), `uuid` (UUID v4
string at the TypeScript/API boundary, encoded as 16B on the wire), optional `stealthAddress` (20B),
`l2Address` (32B), `time`. Decode is **fail-closed**: bad base64url/CBOR, an unknown
format/chain/kind int, an unknown map key, a wrong byte length, a missing required field, or a
malformed/zero address all collapse to one opaque reject — the codec is the single enforcement
point, so the mobile scan hook and the `xmtp-bot` mirror share the same guarantee. A committed
golden vector (`packages/front-core/test/handshake/fixtures/inline-golden-vector.json`) is read by
both the front-core codec test and the bot's mirror test to lock the wire format.

**Shared cores.** The link builder/parser and the scan and share coordination are front-core modules
beside the codec (`core/handshake/` — `connectLink.ts`, `scanCore.ts`, `shareCore.ts`, platform-free
with injected deps); the platform hooks (`useQRHandshakeScan`/`useQRHandshakeShare`) wrap them with
React state, storage, XMTP, and navigation integration. `scanCore` is split into `previewQRHandshake`
(decode → version gate → self-scan → registry cross-check; the self-scan predicate is injected per
platform) and `commitQRHandshake` (contact add and connect-back). It sends without waiting when an XMTP
sender is configured and otherwise adds the message to the retry queue. Mobile's `runQRHandshakeScan` runs both
steps in one operation, while the web's `previewConnect` and `confirmConnect` run the two steps around the explicit
user confirmation. `buildHandshakeLink(host, name, packet)` takes the base host explicitly
(`HANDSHAKE_LINK_HOST = "zk.money"` for a scannable link). `parseConnectLink` accepts only
`zk.money`; host validation prevents spoofing.

**Flow.** (1) Alice creates the packet, calls `encodeInline`, renders the QR code, and records the `uuid` locally in `IssuedConnectStorage` (the per-uuid ledger, `{ createdAt }`, pruned after 7 days). (2) Bob scans → `decodeInline` (offline) → if the link includes a `name`, cross-check it against the registry (`verifyTag`) — a discoverable tag whose claimed address contradicts the registry is rejected as a spoof; a name-less link has no such guard (lower-trust, accepted) → add Alice as a `qr-scan` contact when an L2 address is known, or as a non-routable `pending-handshake` row keyed by her XMTP handle when only XMTP is known, then send a connect-back over XMTP containing the `uuid`. (3) Alice's `ConnectBackReceiver` matches the `uuid` against her ledger. The current protocol has no reverse lookup from an XMTP handle to a Registry account or tag, so Bob is stored as a `pending-handshake` row and the receiver removes the `uuid` (single-use). A later real-L2 add under the same tag/name upgrades the pending row. There is **no stored server object to revoke**. Both platforms run this sharer-side receive path: mobile's driver mount and the web wallet's leader-tab XMTP mount (§3.8) use the same `ConnectBackReceiver` and process the same `PendingConnectBackStorage` outbox.

**Offline robustness.** A recipient being offline is handled by XMTP store-and-forward to their
mailbox. A _failed send_ (Bob offline at scan) is persisted to a `PendingConnectBackStorage` outbox
and resent on the next connectivity/foreground transition; resends are idempotent (Alice's match →
add → remove no-ops a duplicate).

**Trade-off (accepted).** Because the packet is inline, unencrypted, and unrevocable, a Mode-1 link
that includes `l2Address` **leaks Alice's L2 address permanently** to anyone who ever sees the QR —
as a public receive address does. A link or connect-back that only yields an XMTP handle
is stored as `pending-handshake` and must not be used for payment routing until a real L2 address
arrives. The connect-back also includes no authenticated Bob identity, so a Mode-1 auto-added contact
is unverified and must not be trusted for payment routing. A planned **Mode 2** will use an interactive
one-time claim and reveal financial details only after Alice consents. It is not implemented.

**Transfer receive auto-add (temporary).** Verified XMTP payment receives still keep a development
auto-add path: after `TransferReceiver` forward-resolves the sender tag, verifies the transfer
event, and confirms `event.from === claims.sender`, the mobile `ContactsByL2.registerL2` adapter
best-effort writes
`{ name: tag, tag, address: event.from, addressKind: "aztec-l2", verified: true }` into
`ContactStorage` so first-time bot/test payments render with a tag instead of a raw L2 address.
The receiver ignores duplicate or name conflicts, and the transaction uses raw-address
attribution. This is not the consented product flow; the QR/link handshake remains the intended
contact-add path.

---

## 3. Code Architecture

### 3.1 Six-layer model

CLAUDE.md defines this model. The short rule is:

```
core → contracts → sdk → front-core → wallet-mobile/src
                                   │    │
                                   │    └── platform/ (iOS-specific adapters)
                                   └── web-wallet/src
                                        └── platform/ (browser adapters)
backend/* depend on sdk and contracts; not on front-core or the apps.
```

A new piece of code belongs in the lowest numbered layer that fits:

- Pure types/constants with no runtime → **core**.
- Uses `.nr` / artifact codegen / `ContractService` → **contracts**.
- Calls `contract.methods.X()` → **sdk** (note: node RPC alone is _not_ sdk).
- Persists state, talks HTTP, transforms data without contract calls → **front-core**.
- Imports `react-native`, `expo*`, JSI bindings, mounts SwiftUI → **wallet-mobile**.
- Browser-only (WebAuthn operations, localStorage/OPFS, Vite/DOM integration code) → **web-wallet**; its
  `src/platform/` mirrors mobile's adapter pattern (storage adapter, auth service, contract-service
  storage) over the same front-core seams, and nothing imports from it.

`@obsidion/core` lets backend services typecheck without first building Noir
artifacts. It has zero workspace deps and pulls `@aztec/*` through `peerDependencies` only. It also
exports the sandbox local-config schema (`LocalConfig`, `LOCAL_CONFIG_DEFAULTS`,
`CONFIG_STORAGE_KEY_PREFIX`, §3.3): the schema is defined in core so future remote-config values
(endpoints, contract addresses) stay readable from sdk-layer code that cannot import front-core.

**Artifact loading is lazy and registration is guarded.** Contract artifacts are multi-megabyte JSON files, so `@obsidion/contracts` does not load them eagerly. `getHardcodedArtifact` and the standalone getters (`getSimulatedAlphaAccountArtifact` and `getSipaBroadcasterArtifact`, both async and promise-cached per process) dynamically import a wrapper for each artifact from `src/artifacts/lazy/`. Each wrapper contains the static `import ... with { type: "json" }` import for its JSON file. This indirection is required because Node ESM requires the attribute on JSON imports, but bundlers such as Vite and Rolldown rewrite only plain dynamic imports. If a dynamic import in a prebuilt distribution includes attributes, the bundler leaves it unchanged. The browser then fetches the raw relative path and receives a 404, while Node unit tests, sdk integration tests, and backend code still pass against the filesystem. Do not put import attributes on a dynamic import that a bundler must rewrite. Under Vite, each wrapper becomes a separate lazy chunk and the web entry chunk includes no artifacts. Under Metro, the wrapper is inlined but is still parsed only on first use. The same rule applies to the upstream `@aztec/noir-contracts.js` artifacts (`SponsoredFPC` and `FeeJuice` are dynamically imported at their sdk call sites) and to the web wallet's `sipa_user_resolution` circuit through lazy `getSipaResolutionCircuit`. For registration, `pxe.registerContractClass` recomputes the full contract class, including the artifact hash and each function's VK hash, on every call before its deduplication cache can be used. `registerContractInPXE` therefore checks the PXE for the instance's class id first and skips class registration or the whole call when it is already registered. `ensureContractRegisteredInPXE` also checks for the instance first, avoiding the node request and artifact load. Per-transaction FPC registrations such as `registerSponsorFpc`, the contact-send sponsor path, and the paylink escrow class do nothing after their first use. Callers use these helpers or `ContractService.registerContractWithName`. Do not call `wallet.registerContract` or `pxe.registerContractClass` directly on frequently used paths because doing so repeats the class computation.

### 3.2 SDK — direct contract callers

`packages/sdk/src/`:

| Class                                                   | Calls                                                                                                                                                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ObsidionAccount`, `ObsidionAccountContractManager`     | Account state management.                                                                                                                                            |
| `ObsidionAccountEntrypoint` (`obsidion/alpha/account/`) | Builds `TxExecutionRequest`, signs via `authProvider.getSignature()`, and calls `entrypoint_contract.methods.execute`. Supports `isSetup`, `cancellable`, intent variants. |
| `ProvenTx`, `proveTxWithProgress`                       | Wraps proving with `proving-progress` event emission.                                                                                                                   |
| `TokenService`                                          | `transfer`, mint, event extraction; the ClaimFPC-sponsored `sendTokenSponsored`; L2 bridge side (`exitToL1Private`/withdraw + the ClaimFPC-sponsored `exitToL1PrivateSponsored`, `deployBridge`). |
| `PaylinkService`                                        | `EmailPaylinkProcessor` and `DirectPaylinkProcessor`; `sync_notes` (direct) wraps PaylinkDirect `sync_note()` for PXE note discovery.                                  |
| `ClientFeeService`                                      | Quotes and configures `AppAttestFeePaymentMethod` / `ZKAppAttestFeePaymentMethod`.                                                                                      |
| `OidcKeyRegistryService`                                | `OidcKeyRegistry` JWKS/aud checks — issuer-scoped `is_valid_jwk(h_iss, jwk_id)`, `is_aud_allowed` (pre-validate cached zkJWT proofs before reuse).                      |

Every `waitForTx` call site (`ObsidionWallet.sendTx`, `ProvenTx.send`, and `ServiceBase`) merges the wallet instance's `defaultWaitOpts` with the caller options. The product `ObsidionWallet` uses `DEFAULT_WAIT_OPTS` (`utils/constants.ts`, `waitForStatus: PROPOSED`), so transaction waits resolve when the transaction is included in a proposed L2 block instead of using aztec.js' CHECKPOINTED default. PROPOSED is already an included tier for the wallet (front-core `INCLUDED_TIERS`), and the reorg monitor handles later tier upgrades and rollbacks. `ObsidionWalletTest` and `ObsidionWalletBackend` override the value with `{}` and use CHECKPOINTED. Sandbox integration tests and deployment tools send their L1 writes from the same Anvil account 0 that the local-network sequencer uses to publish checkpoints. Waiting for CHECKPOINTED keeps those writes out of the publisher's in-flight nonce window. Callers can still pass an explicit `waitForStatus`.

`registryUserResolver` (`readUserByNameHash`) is the forward tag-resolution read primitive: it
composes the Registry's `userByNameHash` (nameHash → account address) and `getUser` (account → User
struct) into the recipient's on-chain record, returning `null` only for an unregistered name (a
zero-address read) and letting any RPC/transport failure throw. front-core's `RegistryTagResolver`
(§3.3) wraps it; the resolved `sipaStealthPublicKey` is the recipient's secp256k1 SIPA deposit key
(`K1Point` x‖y), not the legacy Aztec `masterTaggingPublicKey`.

`obsidion/alpha/auth/mskPrf.ts` is the canonical PRF→MSK derivation module: the frozen v1 salt
(`SHA-256("obsidion.wallet.msk.prf.salt.v1")`), the WebAuthn-L3 contextualization `K(x)`, the
fail-closed AAGUID→PRF-slot pick, and the PRF-output decoder (details in
`docs/account/secret-key.md`). The web wallet consumes it from the sdk barrel. `wallet-mobile` keeps
a realm-local copy (`src/platform/passkey/mskPrf.ts`) because the mobile wrapper/module-realm split
makes cross-workspace runtime sharing impractical; both copies — and the web consumer — are pinned
to one golden fixture (`packages/sdk/scripts/fixtures/mskPrfParity.json`) asserted by the sdk,
wallet-mobile, and web-wallet suites, the same drift discipline as the account-service
preimage-parity pin (§3.4.3).

#### 3.2.1 Oxide env-registry manifest overlay

Oxide publishes an env-registry manifest for each hosted environment (`dev.json`, `staging.json`). Local sandbox exposes the same interface at `address-registry`'s `/oxide/sandbox.json`. zk.money selects a manifest URL and pinned version through `OXIDE_ENV_PROFILES` / `resolveOxideEnvProfile`; mobile can select the local manifest with `EXPO_PUBLIC_OXIDE_ENV=local|sandbox`. The mobile release checks use that same selected URL (§3.4, §5.5). `extractOxideEnvTuple` in the dependency-free `@obsidion/core/oxide` package is the shared parser.

zk.money reads these manifest fields:

- **Deployment selection and ordering:** `schemaVersion`, the pinned `versions` entry, and its `current.version`, `gitSha`, `timestamp`, and `rollupVersion`. The client uses `timestamp` to reject an older response after a newer tuple has been applied.
- **Token and TEE connection:** `token`, `portal`, `l2Token`, `enclaveUrl`, and `pcr0`. A consumer takes `enclaveUrl`, `portal`, and `pcr0` from one `current` tuple and never combines values from different responses.
- **Account setup and tag resolution:** `accountRegistry` (`registry` in schema v2), `accountFactory`, `entryPoint`, and `ensDomain`.
- **Deposits and withdrawals:** `depositFeeStore`, `resolverGatewayUrl`, `pool`, and `l2SipaBroadcaster`. The local oxide-relayer wrapper also reads `depositSubsidyManager` and `withdrawalSubsidyManager`. Local sandbox startup reads `nitroValidator` to reject a stale deployment manifest.

The parser accepts schema v2 and v3. It accepts the v2 names `registry` and `subsidyManager` as aliases for `accountRegistry` and `depositSubsidyManager`; the vendored relayer accepts v3 only. `token`, the account and tag fields, `depositFeeStore`, and `resolverGatewayUrl` are read from `shared` first and then `current` for manifests that still use the flat layout. Deployment-specific values, including the TEE connection, `pool`, `l2SipaBroadcaster`, and the subsidy managers, come only from the pinned version's `current` block.

`OxideEnvRegistryClient` applies the manifest at read time. `ContractService` substitutes `token`, `portal`, and `l2Token` for the registry values while leaving the stored registry document unchanged; the factory and resolver remain registry values. Other callers receive the same validated tuple for account setup, tag resolution, deposits, and withdrawals.

For every network, the parser requires a supported schema, the pinned version's `current` block, a parseable timestamp, well-formed `token`, `portal`, and `l2Token` addresses, and an HTTP or HTTPS `enclaveUrl`. The client restores a valid cached tuple before fetching the live manifest. It applies live tuples in timestamp order and keeps the last valid tuple when a fetch or validation fails. Without a cached tuple, testnet and sandbox use the raw registry values and retry the manifest fetch. A pinned version that is missing or malformed is reported as an incompatible manifest.

Mainnet adds stricter checks. `rollupVersion` must be numeric; `accountRegistry`, `pool`, `depositFeeStore`, `l2SipaBroadcaster`, `token`, `portal`, and `l2Token` must be present, well formed, and non-zero; `resolverGatewayUrl` must use HTTP or HTTPS; and `gitSha` must match the configured value. The same non-zero address checks protect the `ContractService` raw-registry fallback and account-service operator configuration. Cached mainnet tuples pass the same checks before use. If an incompatible mainnet manifest leaves no valid tuple, wallet startup fails. `accountFactory`, `entryPoint`, and `ensDomain` are not required from the mainnet manifest: the app uses the canonical EntryPoint and `zk.money` domain and reads the self-deployed factory from the registry (§5.3). Mainnet receives its profile through `EXPO_PUBLIC_OXIDE_*_MAINNET` instead of a predefined `OXIDE_ENV_PROFILES` entry (§3.4, §5.7). On testnet and staging, a `gitSha` mismatch remains a non-blocking warning (§5.5).

`address-registry` keeps two compatibility paths. `sync-from-oxide` extracts only `token`, `portal`, and `l2Token` into `deployed-contracts.json` for older deployed readers; both parsers share a fixture to detect drift. The local `/oxide/sandbox.json` endpoint reads `packages/backend/address-registry/sandbox.json` or `OXIDE_SANDBOX_MANIFEST_PATH` and serves the v3 manifest written and validated by `deploySandboxOxide.ts`. That script also writes the local service `.env.sandbox` files, including the account-service self-mode paymaster and development signer and bundler keys, and patches legacy registry fallback values.

**Token decimals are 18 on every network, not a manifest field.** The manifest supplies the token
address. Its decimal base comes from `tokenDecimalsForNetwork` (`@obsidion/core`), which returns 18
for every network. Every environment uses an 18-decimal stablecoin: upstream `TestERC20` on
sandbox and testnet, and Liquity BOLD on mainnet. This value is passed to amount parsing and display.
The resolver and its validation remain so a future token with different decimals requires one
change. The `web-faucet` also reads the current `decimals()` value on-chain before
scaling each mint. Fixed raw-integer amounts provided with the token (e.g. the `OxidePortal`
Caps) are in that same base, so a stale 6-dec assumption on an 18-dec token would mis-scale them by
10¹². Shareable request links (`encodeRequestInline`) include the decimal exponent they were created
with, so a link stays self-describing across a decimals change; pre-v2 links without the field
decode as 6.

### 3.3 front-core — persistence + non-contract logic

`packages/front-core/src/core/`:

- **Storage:** `IStorageAdapter` interface plus `AccountStorage`, `TransactionStorage`,
  `BalanceStorage`, `TokenStorage`, `TokenPriceStorage`, `ContactStorage`, `SIPADepositStore`,
  `WithdrawalStorage` (which also owns `newWithdrawalLocalId`, the `wdraw_*` record-key generator),
  `TxRaceStorage`, `PendingTxStore`, `RequestStorage` (the `IStorageAdapter`-backed payment-request
  store, using the same `static get(storage?, lock?)` singleton convention as its siblings —
  web initializes it at app startup; mobile still reaches it through a wrapper in
  `wallet-mobile/src/utils/requestStorage.ts` over the AsyncStorage adapter, and also
  imports the `PaymentRequest` type family from here). `EncryptedStorageAdapter` wraps any adapter
  with derived-key encryption. `IStorageAdapter` has an optional `subscribe(key, cb)`
  callback for cross-context write notifications, and `ContactStorage.get` accepts an optional injected
  `StorageLock`: with a lock, every read-modify-write runs inside it and re-reads the persisted
  book first, and `subscribe` events invalidate the in-memory cache — web supplies a
  `navigator.locks` mutex plus a `storage`-event subscription so two tabs' contact writes never
  overwrite each other; mobile supplies neither and writes run directly on the cached book. (The legacy `DepositStorage` was removed with the stealth-deposit
  decommission; `WithdrawalStorage` has been restored using the shared `RecordStorage` base for L1
  withdrawal finalization, §2.4.2.)
- **NetworkStorage** is special: it calls `createAztecNodeClient` to validate a node URL via RPC.
  That is node RPC, not contract interaction, so it stays here. Its `activeNetwork` config is the
  sole writer of the per-entry `current` flag — there is no runtime network switcher — so
  `syncStoredConfigsWithRuntime` re-points `current` on every load, alongside the active entry's
  `nodeUrl`/`l1RpcUrl`. Without that a persisted map outlives the build that wrote it and pins
  `getNetwork()` to the wrong network: two builds sharing an origin (a web-wallet sandbox run, then
  a testnet one, both on `localhost:5173`) leave the testnet build dialling the sandbox row's
  localhost node and L1 RPC. Deployed origins never showed it — each gets its own storage.
- **LocalConfigStore** (`core/config/`): observable persisted app settings shared by mobile and web —
  `devMode` (no behavioral effect yet), plus the analytics pair `analyticsConsent` (the opt-in gate;
  false sends nothing) and `analyticsAsked` (whether the one-time prompt has been answered, so a
  decline persists rather than re-prompting). One gate covers both event families: the disclosure
  copy (`ANALYTICS_CONSENT_COPY` / `ANALYTICS_SETTINGS_COPY`, exported from the wallet's analytics
  module so the modal and the Settings caption cannot differ) names the paylink analytics amount
  ranges, since bucketed amounts would otherwise contradict a promise never to send amounts. Both are booleans because a key's stored value is
  validated against `typeof LOCAL_CONFIG_DEFAULTS[key]`. One JSON-encoded entry per setting under
  `obsidion_config:<key>`; a missing, malformed, or type-mismatched entry resolves to
  `LOCAL_CONFIG_DEFAULTS` for that key only. Immutable snapshot + `subscribe` contract shaped for
  `useSyncExternalStore`; `IStorageAdapter` is constructor-injected (sqlite on mobile, localStorage
  on web), deliberately not the `.get()` first-call-injection singleton the other storages use (see
  [LocalConfigStore implementation](packages/front-core/src/core/config/LocalConfigStore.ts)). The adapter interface gains an optional
  `watch(prefix, onChange)` capability so another context's writes invalidate the snapshot live
  (web: the browser `storage` event, so a toggle in one tab updates the others). `reset()`
  enumerates known keys and never calls `adapter.clear()`. The React binding is defined with the other
  front-core hooks: `ConfigProvider`/`useLocalConfigStore` plus `useConfig`/`useConfigValue`/
  `useDevMode`. The composition root constructs the one instance and awaits `init()` before first
  render; `init()` never rejects (hydration failures fall back to defaults), so a dead storage
  backend costs the persisted overrides and does not delay startup.
- **Services:** `BridgeActivityFeed`, `TxLifecycleService`, `WithdrawalTrackingService`,
  `RegistryTagResolver`, `MasterKeyVault`, `TestAlphaAuthService`, `GlobalEventEmitter`. (The legacy
  `DepositTrackingService` poller died with its backend; `WithdrawalTrackingService` is back but
  re-pointed from relayer-HTTP-polling to on-chain watching (§2.4.2), taking an injected sdk
  `WithdrawalFinalizationReader` so it originates no contract call. SIPA tracking is client-driven
  in the mobile flow hook.) `resolveWithdrawalWiring` — the pure, unit-pinned tuple → portal-context
  mapping every tracker startup shares (§2.4.2) — is defined with the bridge stores.
- **L1 address screening:** `PredicateScreeningService` (`core/services/screening/`) — a Predicate `/v2/attestation` client behind the `AddressScreener` interface, config (`apiKey`/`verificationHash`/`chain`, optional `baseUrl` for Predicate's staging tier) constructor-injected, no env reads. It mirrors the screener oxide's relayer runs against the same managed policy at deposit-sweep and withdrawal-batching time, so the client verdict is a pre-flight of the relayer's, never a second policy. Verdicts cache per lowercased address until the attestation expires (blocked ones briefly); a transport failure throws — callers treat that as "verdict unknown" and fail closed, never as a pass. `passThroughScreener` is used where screening is unconfigured (sandbox). `useAddressScreening` (hooks) runs a screener with stale-response discard — the caller debounces and gates on `compliant`, not "not blocked" — and `ScreeningProvider` and `useScreener` provide the app's single screener instance and its verdict cache.
- **Contact-chat assembly:** `core/paymentsChat.ts` — `buildChatMessages` / `buildContactPayload`, a
  pure presenter merging transfers, requests, paylinks, and bridge records (SIPA deposits + L1
  withdrawals) into neutral `ChatMessage` / `ContactChatPayload` shapes, with the explorer-URL
  builder injected. Mobile's `utils/paymentsChat.ts` binds the L2 explorer and re-types the output
  to the structurally-identical SwiftUI DTOs; web passes its own sources.
- **Forward tag resolution** runs entirely in front-core: `composeWireNameHash` (relocated here from
  the mobile workspace to keep the resolver layer-legal — it raw-`namehash`es
  `<bareTag>.<ensDomain>` off the wire domain `tuple.ensDomain`: `oxidestaging.eth` on testnet,
  `zk.money` on mainnet, where the app overlays it since prod.json leaves it empty) builds the node,
  and `RegistryTagResolver.resolveTag` composes it with the sdk `readUserByNameHash` primitive
  (§3.2), returning a discriminated `resolved | notFound | staleRollup`. What counts as a tag at all
  is one rule in front-core's `validateTag` (`normalizeTag.ts`), shared by the resolver and by every
  handle input in the web onboarding: 1–32 chars of the X handle alphabet (`A-Za-z0-9_`, lowercased
  on normalization) plus `-`, which may not lead or trail because a tag renders as the
  `<tag>.zk.money` subdomain label in QR and handshake links. The charset is a strict superset of
  X's because the web claim process names an account after the signed-in X handle — enforced
  server-side: the x-session stores the verified handle from `/2/users/me` and `/domain/sign`
  refuses any other nameHash (§3.4.3, §3.5) — a handle we cannot spell is a user we cannot
  onboard — while the wallet's own generated tags ("honk-goose"), claimed under App Attest with no
  handle binding, supply the hyphen. The `rollupVersion` guard (`staleRollup` on mismatch) restores the legacy
  server-side rollup-scoping 404, a zero-address read is a permanent `notFound`, and a transport
  failure throws (retryable) — preserving the `ITagForwardResolver` null-is-permanent /
  throw-is-deferred contract callers depend on (front-core's `createTagForwardResolver` factory
  performs that narrowing once; platforms supply only their resolver binding). Every recipient-side call site now reads through
  this resolver — send-to-tag, add-contact, QR-handshake
  verify, and the XMTP incoming-transfer sender check on mobile all consume it through the shared
  front-core `resolveTagViaRegistry` / `isTagRegisteredOnRegistry` helpers, which load the manifest
  through `loadOxideManifestTuple` (which applies the mainnet production check and the
  `entryPoint`/`ensDomain` overlay) — or take a caller-supplied pre-loaded tuple that skips the
  fetch — and take the L1 client + chain as config; mobile passes its Expo config through a
  platform shim (always fetching), web's binder (`features/contacts/registryResolution.ts`) passes
  the process-cached `getOxideTuple` for debounced type-ahead and omits it on the commit path
  (add-contact confirm, handshake `verifyTag`) so a manifest rotated between resolution and commit
  is re-read rather than persisted stale, and onboarding's tag-availability probe reads through the
  same helpers — so the ens-gateway `resolveL2`/`lookupTag` routes are no longer called at runtime
  (the `TagService` client is deleted along with the gateway package). Tag-initiated XMTP
  sender/note discovery is restored on a **per-account on-chain binding** in place of the absent
  gateway `xmtpAddress`: each account may publish a signed envelope (packed
  `version‖xmtpAddress‖sig`, 86 bytes) into its own `OxideAccount` KV slot (§3.6) under a pinned key
  (`XMTP_KV_KEY = keccak256("OBSIDION_XMTP_BINDING")`, a precomputed literal in
  `@obsidion/core/oxide`), where `sig` is the account's deterministic XMTP EOA (§3.2) signing
  `OBSIDION_XMTP_BINDING:<version>:<chainId>:<account>`. `RegistryTagResolver` reads the recipient's
  slot after resolving their record (sdk `readXmtpBinding` → `OxideAccount.getData` → recover the
  signer and accept only if it equals the bound address — defeating a foreign-inbox publish and
  cross-account / cross-chain replay), returning `xmtpAddress` so the intact `TransferBroadcaster`
  pipeline resumes sending `AztecSendTransfer` DMs; the read degrades to `null` on any absence /
  verification / transport failure so a resolvable tag never stops resolving. This is the
  **forward** (sender-discovery) direction only — the receiver still identifies the sender from the
  in-band `senderTag` verified against the on-chain `TransferEvent` (§2.7), needing no reverse
  lookup. The binding is auto-published as a trailing `setData` call in the onboarding batch
  (§3.4.3). It is included in the same sponsored operation, without a popup or separate authentication step. Every account claimed
  after this change supports forward resolution without more setup. Still pending: a sponsored migration operation that
  publishes the binding for accounts claimed _before_ this change (until one is published, such an account's
  forward `xmtpAddress` resolves `null` and the broadcast skips), and the **reverse** direction
  (labeling a claim-less inbound DM by `xmtpAddress → account`).
- **SIPA deposits** use a dedicated additive store: `SIPADepositStore` (keyed by the counterfactual
  SIPA address; phases
  `resolved / funding / funded / broadcast / sweeping / pendingClaim / claimed / failed / recoverable / recovered`,
  terminal = `{claimed, failed, recovered}` with `endTime` stamping). In the primary third-party
  flow a record is created at `broadcast` — note discovery is the recipient's first observable
  signal; `resolved`/`funding`/`funded` occur only when this device is also the sender (`funding` =
  L1 transfer broadcast with a hash, awaiting receipt — the legacy `l1_pending` equivalent, and the
  phase that makes the pending card visible the moment the user returns from their wallet). The record also carries the on-chain funding attribution (`fundingTxHash` / `fundingFromAddress`, first `Transfer(to = sipa)` observed — see §3.4.4), which backfills the sender-wallet display identity (`walletAddress` and friends) on third-party deposits.
  `BridgeActivityFeed` projects it as one of two bridge sources — alongside restored L2→L1
  withdrawals (§2.4.2), each an additive store the feed unions at read time (the legacy
  CREATE2-deposit store is gone; persisted terminal legacy records are no longer rendered) —
  and `groupBridgeHistory` keys SIPA items under the recipient's own identity (`sipa:<recipientL2>`,
  provenance `sipa-recipient`, labeled by the newest resolved name) rather than a linked-wallet
  `provider:address` thread.
- **React hooks:** wrappers over storage and services that are used by any React client.
  `useCachedRecords` is the cache-first read method for any `RecordStorage`-backed store through the
  `CachedRecordSource` contract (`load`, `list`, and `onListChanged`). It first renders the current
  store contents, then loads persisted data. A `list()` call before `load()` returns an empty list,
  so the hook ensures that loading occurs. It reports `hydrated` so a screen can distinguish an
  incomplete cache read from an empty result. A failed load also sets `hydrated`, allowing the
  screen to show an empty list instead of an unresolved placeholder.
- **Logging:** app code never calls `console` directly, because on iOS console output reaches the
  globally-readable system log (os_log, sysdiagnose, debug-cable capture), a log that must never
  contain key material. front-core logs through its `logger` (`front-core/src/utils/logger.ts`, exported
  from the package root); wallet-mobile logs through a local twin with the identical contract
  (`wallet-mobile/src/utils/logger.ts`, imported as `@/utils/logger`) rather than the front-core
  export — mobile tests mock `@obsidion/front-core` with per-file factories that enumerate exports,
  and importing the barrel from every logging call site both breaks those mocks and drags the whole
  package graph into leaf modules (config, notifications, benchmarks) that need none of it. Both
  loggers gate `log/info/debug/warn` behind a runtime flag defaulting to `__DEV__` (silent in RN
  release bundles, on under web/node/vitest; `setLoggingEnabled` overrides); `logger.error` always
  emits so real failures reach release crash logs — release-facing alarms (e.g. the `config.ts`
  timing-benchmark-in-Release check) must use `error` for exactly that reason. Defense in depth:
  release Metro bundles strip remaining `console.*` calls — ours or a dependency's — via
  `babel-plugin-transform-remove-console` (`error` excluded) in `wallet-mobile/babel.config.js`, so
  a future stray `console.log` cannot be included in a release. `wallet-mobile/src/polyfills.ts` is the one deliberate
  exception (it patches `console` itself before anything loads).
- **Paylink create-result contract:** `usePaylink.createDirectPaylink` /
  `usePaylinkEmail.createEmailPaylink` include submission evidence on the generic-failure path. A
  _post-submit_ create failure (the deploy tx is already on-chain because `createPaylinkContract`
  returned a `txHash`, but a later patch / link-generation step throws) returns
  `submittedTrackingFailed: true` and leaves the synth row in its pre-mining state for the polling
  loop to reconcile — it is **not** mis-written `FAILED`. A true _pre-submit_ failure (the tx never
  submitted) keeps the bare `{ success: false, error }` shape and writes the `FAILED` state. This generalizes
  the flag the `SubmittedPendingRecordPersistError` path already raised, so callers can treat any
  submit-evidence result as a non-retryable submitted state (re-tapping would double-escrow) and
  reserve retry affordances for the genuinely pre-submit case.

### 3.4 Mobile

`packages/mobile/` is a nested pnpm workspace with its own lockfile and a `pnpm.overrides` block
that swaps Aztec packages for the JSI forks at install time.

**Forks (`packages/mobile/aztec/`, `packages/mobile/noir/`):**

| Package                 | Forked? | Why                                                      |
| ----------------------- | ------- | -------------------------------------------------------- |
| `@aztec/foundation`     | yes     | Not parameterizable; sync/async mismatch.                |
| `@aztec/bb.js`          | yes     | WASM → JSI Rust → C++ Barretenberg.                      |
| `@aztec/noir-acvm_js`   | yes     | WASM → JSI.                                              |
| `@aztec/noir-noirc_abi` | yes     | WASM → JSI.                                              |
| `@aztec/simulator`      | yes     | Not parameterizable.                                     |
| `@aztec/pxe`            | **no**  | Used upstream; injected with our prover/simulator/store. |

The `@aztec/foundation` fork keeps the upstream public API shape even where the implementation swaps
WASM for JSI; in particular it exports `curves/bn254`'s `BaseFr` so upstream `@aztec/stdlib` branded
field subtypes such as `BlockHash` can extend the unbranded scalar base during Metro evaluation, and
it re-exports the `serialize` sink API (`BufferSink`, `serializeToSink`, `serializeArrayToSink`)
used by v5 stdlib `toBuffer(sink?)` callers.

**Overrides (`packages/mobile/package.json`):**

- `@aztec/{foundation,noir-acvm_js,noir-noirc_abi,bb.js}` → workspace forks.
- `@obsidion/front-core` → `front-core-mobile` wrapper.
- `@obsidion/sdk` → `sdk-mobile` wrapper.
- `@oxide/l1-contracts` → `l1-contracts-mobile` wrapper (the `userSignup` encoders + `OxideAccount`
  reads for the a1 path, §3.4.3).
- `@obsidion/core`, `@obsidion/contracts`, `@obsidion/proving-progress` are consumed directly (no
  env-specific code).

**Wrappers** (`packages/mobile/obsidion/*`) re-export the corresponding upstream package after the
overrides have re-pointed `@aztec/*` to forks — which is what gives the upstream code
mobile-compatible deps without source modification.

**Metro resolution** aliases `@obsidion/core/types` and `@obsidion/core/constants` to source files
so Metro does not resolve the compiled `dist/` paths.

**App settings** persist through `SqliteStorageAdapter` (`wallet-mobile/src/platform/adapters/`), a
generic op-sqlite KV adapter (one row per key) with its own `obsidion_config.sqlite` DB file, kept
separate from the PXE store so PXE wipes and re-syncs never clear settings. `_layout.tsx`
constructs the `LocalConfigStore` (§3.3) at module scope, awaits `init()` inside `PXEInitializer`
before the gated tree renders, and mounts `ConfigProvider` above `ObsidionCoreProvider`. The
Profile tab's Dev Mode toggle binds to `useDevMode()` through the `NativeProfileTab` bridge. The
`resetApp` wipe (log out and full reset) clears the config store through the live service
connection, since deleting the file under an open connection risks the same SIGABRT as a second
PXE connection.

**Generation coexistence (v4 frozen alongside canonical v5).** To include both rollup generations in
one binary during migration, the frozen v4 JS stack is generated under
`packages/mobile/generations/v4/` and resolves independently of the live v5 workspace. The pieces:

- **`generationV4Resolver.js`** rewrites the version-specific scopes (`@aztec/*`, `@obsidion/*`,
  `@oxide/*`) into `generations/v4/node_modules/` for any module whose origin path is under the v4
  root or the `sdk-mobile-v4` wrapper — transitively, so the frozen stack never leaks onto the
  shared v5 forks. Other scopes (react, react-native, polyfills) stay shared.
- **The snapshot** is built v4 dists (the `@obsidion` packages, the `@oxide` closure, the refund
  circuit artifacts, the `syncContractNotes` PXE patch) plus `SNAPSHOT.json` provenance. It is
  frozen build output — never rebuilt in this tree by hand, since a v4 recompile would change
  contract class IDs. It is **reproduced, not committed**: `scripts/snapshot-v4.sh` is the factory
  (cut from an alpha-pinned worktree, running oxide's own `bootstrap.sh`), and the built dists plus
  `node_modules/` are gitignored and regenerated with the cut + `npm ci` (a postinstall re-applies
  the PXE patch via `patch -p1`, since npm has no patch mechanism). Only the reproduction inputs
  (manifest, apply-patch helper, README) are committed. See
  `packages/mobile/generations/v4/README.md`.
- **`obsidion/sdk-mobile-v4`** is the v4 sibling of `sdk-mobile` — it re-exports the snapshot's
  `@obsidion/sdk-impl-v4` and is imported only by the v4 generation adapter, so the shared app keeps
  resolving `@obsidion/sdk` → `sdk-mobile` (v5). It is deliberately absent from `pnpm.overrides`.

The v4 migration tests run in-repo against the snapshot (`generations/v4/tests`, driven by
`packages/sdk/test/migration/run-migration-tests.sh`), so the dual-rollup e2e needs no separate v4
worktree checkout.

**The `GenerationStack` interface.** Code above the JS and native forks accesses every generation through one
version-independent DTO interface (`GenerationStack` in `@obsidion/core/types`) so higher-level code does not
branch on version. The interface is used only for migration. Current sends do not use it; they run
through the canonical generation's own service layer, which front-core reaches via the
`setTokenServiceFactory` and `setPaylinkServiceFactory` interfaces that a v4-canonical device registers at
startup. `packages/front-core/src/core/migration/` contains the single adapter, `makeV4GenerationStack`
(the frozen generation — `syncToFreeze`/`enumerateFrozenNotes`/`buildExitProof`), built from
injected structural deps so no `@aztec/*` types cross the boundary (the v4 deps are constructed
mobile-side from `sdk-mobile-v4`). The canonical generation needs no adapter: it has nothing frozen
to enumerate or exit. `MigrationService` also treats the portal wrapper structurally: the v4 exit
path receives the frozen portal from the caller instead of importing the current v5 wrapper at
module load, and reclaim-side portal construction resolves the constructor from whichever oxide
package is active. `MigrationService` supports four exit types: the account's own notes
(`buildExitProof`), unclaimed paylink escrows (`exitPaylinkEscrow`, injected owner/resolver/notes),
swept-but-never-claimed deposits (`exitFrozenDeposit` — a deposit that never became a PXE note is
invisible to both note enumerators; its refund proof shows the L1→L2 message in the freeze archive's
message tree and its claim nullifier absent, second-factor-signed under the recipient's `tsk_m` with
the TEE co-signature; both oxide pins include the same refund-era deposit API, so unlike frozen notes
there is no compatibility check for this API), and deposits whose message was never absorbed into
proven history at the freeze (`exitUnprocessedDeposit` — the circuit proves the message slot lies
beyond the frozen tree's absorption boundary, so there is no message-tree inclusion witness; the L1
submission instead includes the message's L1 inbox membership path, and when a `messageKey` is supplied a
cheap pre-proof guard rejects proven-absorbed messages — those belong to the frozen-deposit exit type —
before the minutes-long proof). Front-core implements refundable-deposit enumeration
(`refundableDeposits.ts`): it derives per-deposit inputs from persisted `SIPADepositRecord`s
(`messageSecret`) plus durable L1 `Sweep` and `Deposit` log reads for each record and unclaimed sweep index,
deduplicated against `claimedInboxIndexes`. It never uses L2 broadcaster notes, which may be stored
in unproven blocks exactly when the portal freezes. The enumerator does not classify frozen-deposit
vs unprocessed-deposit eligibility (that needs the freeze archive), so its output is a superset —
classification is based on attempts (`exitDepositWithFallback`): try frozen first, then try
unprocessed only on the exact message-membership-witness failure, mirroring oxide's own epoch-proof
race fallback. Both deposit exit paths separate proof construction from submission (`buildDepositRefundProof` /
`buildUnprocessedRefundProof` / `buildDepositExitWithFallback` — proof material only, no L1 writes),
and proof-build failures classify through `DepositExitError`
(`reason: "already-claimed" | "transient"`; the message is a fixed sanitized string, the raw error
only on `cause`). `already-claimed` is a permanent write-off, so it demands positive evidence: the
oxide message shape alone is never enough — the claim nullifier must be confirmed present at the
freeze anchor, and an unconfirmed or failed check stays `transient` so the deposit is retried rather
than silently abandoned. The unprocessed exit type's inbox membership path comes from sdk's
`buildInboxSiblingPath` — a bounded L1 `MessageSent` scan anchored on the sweep's block. Deposit
refunds also need TEE APIs that the note path does not use: finalization is co-signed via the
frozen enclave's `signFrozenDepositRefundFinalization` / `signUnprocessedDepositRefundFinalization`
RPCs, and the dual-rollup e2e proves that round-trip through an in-process enclave behind
`RemoteTeeSigner`. Migration-time callers additionally opt into the enumerator's
`includeLocallyClaimed` mode, which demotes the `claimedInboxIndexes` dedup to advisory: at freeze
local claim state can be wrong. A claim consumed only in unproven history is erased on-chain, leaving
the deposit refundable while the record says claimed. Migration mode likewise removes the local phase
gate. A sweep in progress or a record whose phase has not advanced is refundable when the L1 `Sweep` log shows it, so
the log read, not the record phase, determines eligibility. The dual-rollup end-to-end test creates every residual
category that oxide's testnet orchestrator enumerates: unspent notes, unclaimed escrow, swept-unclaimed,
claim-erased, and unprocessed. It uses a proof limit in the vendored harness driver
(`packages/sdk/test/migration/harness/` — oxide deleted its local dual-rollup harness upstream in
favor of a testnet-only nightly, so this repo owns the local full-cutover reproduction): the driver
limits `markAsProven` to a state-file checkpoint and does not release it on failure, so a
crashed exit cannot change the unproven window that contains the claim-erased and unprocessed categories.
`getGenerationStack(version)` is the sole version branch and wraps every adapter's `buildExitProof`
output through the fail-closed exit-bundle codec — the frozen adapter is old, pinned code and its
output is untrusted. `MigrationService` is the only consumer that instantiates a non-canonical
stack. `detectGenerations` resolves canonicity from the node's `rollupVersion` (optionally
cross-checked against the on-chain rollup registry via an injected `verifyCanonical` so a node
cannot spoof a cutover — the registry read is injected to keep this module contract-call-free) and
reports the migratable frozen set; `migrationCtaState` maps that to the prompt state, keeping a
probe failure a distinct re-checkable `unknown` rather than folding it into "nothing to migrate".
The migration uses a resumable state machine (`migrationFlow.ts` — `advanceMigration`) that
continues after process termination during the long L1 stages. It persists only progress markers (phase, freeze
block, amount, the withdrawal tx ref, a per-`(unitKey, batch)` operation entry — id, broadcast
block, nullifiers, state — plus named deposit residuals and per-deposit-key attempt counts) — never
portal/recipient/L1-asset (re-derived from chain on resume). Double-execution is bounded by the
on-chain nullifier guard, not by client bookkeeping: two live operations for one batch can coexist,
and the second reverts in the relayer's own profitability call. A chain reconcile still runs before
publishing so a resumed process does not rebroadcast an operation already included on-chain. This saves a fee but does not
provide the safety guarantee. In production, `persist` uses the same `RecordStorage` implementation as the bridge
`WithdrawalStorage`. Frozen swept-deposit units use the same state machine. The host step layer processes
the realm's per-unit outcomes with fail-closed validation. The frozen realm is not trusted, so only an exact
match to the closed kind, outcome, and reason enum is accepted. An `empty` or `already-claimed` deposit is
the only non-error omission and is excluded from the amount. Any unrecognized value stops the run for retry and is not
omitted or marked done. A `transient` failure — a masked deposit, or an escrow unit whose in-realm build
failed (the runtime reports it as `empty`/`transient` instead of omitting it, so sibling units
cannot set the record to `done` while that paylink remains frozen) — increments the attempt count and
stops the current run. At `MAX_DEPOSIT_ATTEMPTS`, the next run converts that unit to a named record
residual (`{sipaAddress, reason}`; an escrow residual stores its row txHash in that slot) and
proceeds. The persisted record shows completion with a residual; it is not recorded only in logs. Enumeration
residuals (`missing-message-secret` and `message-key-unreadable`) are stored there in the same way. The residual
filter ignores local phase exactly as migration-mode candidate enumeration does, so every enumerated
record is either a candidate or a named residual. `depositExitDeps.ts` configures
front-core's `enumerateDepositExitCandidates` over the frozen generation's portal and a viem Inbox
`MessageSent` reader using the inbox address from the frozen node information. One configured source supplies both
consumers: candidates go to v4 prover startup, and the full enumeration goes to `createMigrationSteps`. Candidates
cross the host→realm boundary as hex descriptors
(`{sipaAddress, messageSecret, messageKey, messageLeafIndex, amount, inboxSiblingPath}`) on the same
`DeviceV4ProverDeps` field used by the escrow descriptors (`getDepositCandidates`). Both descriptor sets
are resolved again and passed to the resident runtime before every enumeration through `setDescriptors`.
The runtime remains active between runs because it maintains the store's single SQLite connection, so a retry reads
current rows and sweeps instead of the startup snapshot. Escrow eligibility (front-core
`eligibleEscrowRows`) deliberately ignores local `isClaimed`/`isRefunded` flags — a pending-chain
claim can be demoted at cutover, so spentness is decided in-realm against frozen chain state —
excluding only migrated and refund-in-flight rows; the exit-bundle envelope is unchanged — each
non-benign deposit unit folds into `noteCount` as 1. In-realm, `buildDepositUnit` mirrors the escrow
unit: frozen-deposit refund first, then the unprocessed fallback on the exact membership-witness miss. Execution
evidence is the pre-proof `computeClaimMessageNullifier` checked against the portal's
`isRefundNullifierSpent`. Classification is typed in-realm — the sole benign class is the
frozen-avenue claim-nullifier non-inclusion miss (either pin's message wording), everything else
transient. A benign unit is reported as empty and is excluded from every
execution, submission, aggregation, and state-update check. The dual-rollup harness
(`run-migration-tests.sh`) tests the `sdk-mobile-v4`-backed exit through this interface with the real v4 UltraHonk
proof and `makeV4GenerationStack`. The migration components under `wallet-mobile/src/migration/` are
`MigrationFlowProvider`, `useMigrationDetection`, `MigrationProgressOverlay`, and the SwiftUI
`NativeMigrationPrompt` screen. They wrap `advanceMigration` and `detectGenerations` and mount
alongside `RefundFlowProvider`. They also supply the exit interface: `createMigrationSteps`
registers the frozen v4 stack (`makeV4GenerationStack` over the mobile-built `v4StackDeps`) and
runs `buildExit` as sync-to-freeze → enumerate → `buildExitProof`, producing the exit proof on the
device as an `ExitBundleResult`. **The app has no L1 signer during this process.** The frozen exit
runtime's only L1 client is read-only and handles freeze archive, TEE binding, and spent-nullifier
checks. A third party submits the refund operation to L1. SIPA claims, recovery, and Registry
registration require `deriveStealthKey`, but it never pays L1 gas.

The frozen generation's L1 addresses are pinned on its `GENERATIONS` entry rather than read from the oxide
manifest: `portalAddress`, and `exitSubsidyManager` — the exit-flow SubsidyManager the Atlatl Pool
requires as a `processWithdrawals` argument, since a migration exit tips zero and the executor is
paid from the subsidy instead. The frozen generation's schema-v2 manifest publishes only the
**deposit**-flow manager (named `subsidyManager` on the manifest tuple), so the exit-flow
value is SSM-only and stays pinned until it appears there; the two are distinct contracts, and
using the deposit manager in an exit payload produces a zero payout, so the operation is never
executed. Both are unbound calldata rather than proof-bound public inputs, so a wrong value cannot
misdirect funds — it makes the operation permanently unexecutable, which is indistinguishable from a
relayer that never processes it. Sepolia also has a second v4 portal at the same
`ROLLUP_VERSION` over the same underlying but a different Pool, so the portal and manager must be
sourced together and checked against each other. `PORTAL()` on the manager must equal the pinned
portal. In addition to the proof, the v4 runtime emits an
**L1-operation payload** — `nextExitPayload` returns one
`{unitKey, batch, target, payoutToken, calldata, nullifiers, amount}` per call, where `calldata` is
an ABI-encoded `Pool.processWithdrawals` naming the frozen portal, the exit SubsidyManager, a single
request, and zeroed reward floors. Routing through the Pool is mandatory rather than a choice: the
portal's `processWithdrawal` requires `msg.sender == POOL`, and a direct portal call is forced to tip
zero, which leaves an executor's payout at zero, so an executor will not process it. Returning one payload per call
allows the caller to fill a transaction batch through repeated calls with an accumulating unit-skip
set. Only payloads that will be broadcast in the current round are proved. This avoids v4 TEE work
and single-use SIPA resolution for a payload that will be discarded.
`batch` indexes
the note-slice being refunded, derived from on-chain nullifier spentness over
`MAX_FROZEN_NOTES_PER_REFUND` rather than counted client-side, so retrying an unexecuted batch reuses
its index while an executed one advances it, with no bookkeeping to survive a restart. Batch sequencing
belongs to the caller because the frozen realm cannot read v5 broadcast records. An
in-flight batch's notes are still unspent, so the caller tells the runtime which units are blocked and the runtime rebuilds
from an explicit persisted nullifier set rather than creating the slices again. The payload crosses the device boundary
(`MobileV4Prover.nextExitPayload`) as hex and primitives only, like every other value on that
boundary. The recipient is resolved for each payload instead of reusing the value from runtime startup.
A resolved SIPA address is single-use, so each operation uses its own address and repeats the resolver's
canonical-rollup, is-self, and post-update consistency checks.

The state machine tracks the period between publication and execution. During `withdrawing`, each
invocation fills up to four distinct-unit payloads. This is the account entrypoint's five-slot `AppPayload` minus the sponsor-FPC fee call. It broadcasts them as one v5 `BatchCall` transaction (`MAX_EXIT_CALLS_PER_TX`) after processing stale rebuilds. A batch has at most one slice per unit. A unit's round index comes from the on-chain spent count, which advances only after inclusion. If proof generation fails while filling a batch, the step stops adding payloads, broadcasts the completed proofs, and reports the failure after persisting those entries as `broadcast-many` with `entries` and `failure`. A retry therefore does not discard or rebroadcast an active operation. If the first payload fails, no broadcast occurs. Batching reduces cost but reduces privacy: up to four single-use SIPA payout addresses are included in one public transaction and are correlated as one migration. Separate transactions would not create that correlation. The accepted benefit is one fee and one inclusion wait per batch. The machine stays in `withdrawing` while payloads remain. When none remain, the record enters
**`awaitingExecution`** — persisted, non-terminal, and non-self-advancing, because completion is a
third party's L1 transaction. `advanceMigration` returns instead of looping.
`MigrationFlowProvider` runs it again on mount and when `AppState` becomes active, using the same triggers as the paylink
reconciler. There is no timer because a pending migration must not keep the app
active while waiting for another party. Operations have a `broadcast → executed | stale` lifecycle:
`executed` once that batch's own nullifiers read spent, `stale` once the broadcast L2 transaction
finalized with them still unspent, meaning the node no longer serves the payload and no new relayer
can discover it. `stale` permits a rebuild but does not prove that the original operation cannot execute. A delayed
relayer may still execute it. Repeating `stale → broadcast` is allowed because a retry limit could
leave a record incomplete after the second missed payload. Finality is determined by comparing the node's finalized block
with the broadcast block. There is no time-based fallback because an early retry would publish an
unnecessary additional operation. A batch that is included while its unit has further slices re-enters
`withdrawing` rather than advancing.

The record stores the canonical L2 account at exit start and checks it on every resume. Every
operation uses a newly resolved SIPA address checked against the _current_ account. Without the
stored account, a rebuild after the active account changed would pass those checks for a different
account. The first operation could execute and pay account A while discovery for account B would not
find the note. The pinned value is an L2 identity, not an L1 recipient, so the rule that the record
never stores the portal, recipient, or L1 asset still applies. Because the wait is unbounded, the migration
overlay renders nothing during `awaitingExecution` — the phase suppresses it even while detection
still reports a migratable balance, since the v4 notes stay unspent until L1 execution. The exit
continues in the background and completes without user action. The user retains access to balance, send, and
receive. The app should show settlement status in a non-blocking banner or activity row, not in this
full-screen modal.

**Two toolchain windows.** One exit invocation uses both native forks. The payload is built with the
frozen generation selected. `setHonkGeneration` and related functions change module-level globals,
so the selected fork is process state. A mismatch produces an incorrect proof without an error. The
canonical fork is restored before broadcasting the ordinary v5 transaction, which is proved on the
v5 stack. `withdrawing` therefore uses both forks. Wrapping the whole step in the frozen guard would
incorrectly prove the v5 broadcast on the v4 fork. `generationToolchain` uses a lease to prevent
canonical jobs from running during the complete frozen interval. Code already inside a lease uses
an unlocked binding path so re-entry cannot deadlock.

**Liveness dependency.** Execution requires a third party running an
`l1-operations` relayer, and there is no fallback by design. The app publishes an operation and
cannot compel anyone to execute it; a relayer that never polls, an exit SubsidyManager that runs
dry, and one that under-quotes the executor's break-even are indistinguishable from the client's
side. All three leave the record in `awaitingExecution` without a status signal. No funds are lost in that
state (the funds remain refundable and the payload rebuildable), but nothing completes either.
`processorTip` is zero because a forced migration should not cost the user. This choice creates the
dependency. A nonzero tip would let the exit fund its own execution but would charge the user. This
requires a configuration change and a new proof, not a protocol redesign,
since the proof shape is identical either way.

**Generation retention.** Deprecating a generation means deleting its `GENERATIONS` entry, so an app
update can remove a user's ability to exit a generation they never migrated. Supporting exits from a frozen generation
requires a bundled native fork, a frozen SDK snapshot, a funded exit SubsidyManager, and a v4
enclave and node that can co-sign and serve reads for a rebuild. It does not require a
per-generation relayer. The broadcast channel is opaque, so a v6 relayer can execute a v4 refund
without interpreting it. A user who migrates two generations late is limited by
the first retained dependency that becomes unavailable. The retention period is a product decision, not a
technical one. The mapped result is stamped with the exit-bundle codec's **wire** `protocolVersion`
(4, per the golden vector; the codec declares the literal rather than importing one, to stay
dependency-free). The v4 proving runtime is the `mobileV4Prover`
device-gated interface, and the `ExitBundleRequest` DTO matches the test harness (raw keys for the SDK
exit-runner's ECDSA test accounts) so its key fields do not all map to a production account: only
the Aztec `secretKey` is device-held (it decrypts the frozen notes); account authorization for the
enumeration simulation uses the on-device passkey/WebAuthn signer (a raw ECDSA `signingKey` exists
only in test mode); and the TEE co-signature is **remote** — a `RemoteTeeSigner` bound to the
enclave, never a device `teeSecretKey`. That runtime logic is factored into injected, unit-tested
helpers. In `v4ProverRuntime`, `selectV4AuthMode` selects the signer by account mode,
`connectFrozenTeeSigner` binds the RemoteTeeSigner to the frozen portal at the shared manifest
enclaveUrl, and `buildV4ProofMaterial` assembles the refund-proof output. The device adapter
uses these helpers with the production dependencies. Only that integration and the native v4 bb probe are
device-gated. Until the native v4 toolchain and runtime are implemented, selecting migrate returns an
actionable error instead of doing nothing. The post-migration registry update after a successful exit
is the sponsored `updateUserL2Address` op (§3.4.3).

**Oxide env selector.** `EXPO_PUBLIC_OXIDE_ENV` (`staging` default, plus `dev`, `local`, or
`sandbox`) selects which oxide manifest (§3.2.1) the wallet resolves at runtime, with no source edit;
`EXPO_PUBLIC_OXIDE_VERSION` can select a different version but accepts only the parity-verified
`{v4}` value. Any other value fails during config loading because the vendored artifacts match one
deployed bytecode version. `local` and `sandbox` use `EXPO_PUBLIC_OXIDE_MANIFEST_URL` or default to
`http://localhost:8082/oxide/sandbox.json`, passed through the physical-device
`EXPO_PUBLIC_DEV_MACHINE_IP` rewrite like the other local service URLs.
`wallet-mobile/src/config.ts` converts the selection into one `OXIDE_ENV_OVERRIDE` profile and passes
that value to both the release checks through the `resolveOxideEnvProfile` override argument and
the runtime `ContractService` (set on `contractServiceOptions.oxideEnvProfile` in
`app/_layout.tsx`), so the guarded URL and the fetched URL can never diverge. `dev.json` and local
`sandbox.json` are blocked from a release binary unless the local smoke-test override
`EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set (§5.4). On **mainnet** the profile is
supplied through environment variables rather than defaulted (Design B):
`EXPO_PUBLIC_OXIDE_{MANIFEST_URL,VERSION,EXPECTED_GIT_SHA}_MAINNET` supplies the same override path, and
the manifest is validated against the strict prod schema with a fatal same-sha `gitSha` (§3.2.1) — a
wrong or partial mainnet manifest fails closed at startup instead of returning empty rows for real
funds. `EXPO_PUBLIC_NETWORK` selects the build network, and mainnet also
requires `EXPO_PUBLIC_ENABLE_MAINNET=true`. A testnet build includes all mainnet code but disables
it (§5.7).

#### 3.4.1 On-device PXE bootstrap

`packages/mobile/wallet-mobile/app/_layout.tsx` (RootLayout → PXEInitializer):

```ts
const { simulator, prover } = getGenerationToolchain(manifestCanonicalVersion()) // JSI Rust → Barretenberg C++
const store = await createStore("pxe_data", { dataDirectory }) // SQLite (op-sqlite)
await initializePXE({ prover, store, simulator, pendingTxStore, masterKeyProvider })
```

The native `{simulator, prover}` come from `generationToolchain.ts`'s registry, which binds the real
JSI classes to each generation marked `GENERATIONS[].nativeRuntime` — reading that entry's
`nativeHandles` to select the correct per-generation native image — and registers a stub that throws a clear error
for any generation without a packaged fork. Both v4 and v5 are now `nativeRuntime` (their forks are packaged
together; see the native packaging below), so each `getGenerationToolchain(version)` binds its
own image; a future generation added without a fork would throw a clear "not packaged" error at the
toolchain lookup instead of returning classes for the wrong version and failing later during PXE initialization
with an unclear node RPC mismatch (`aztec_getL1ContractAddresses` on a 4.3.0 `node_*` node). The v4
PXE is built by using the v4-origin `sdk-mobile-v4` creation path (whose `@aztec/pxe` resolves to
4.3.0 via `generationV4Resolver`) — front-core's `@aztec/pxe` import is type-only.

**Dual-runtime native packaging.** Each of the three native tools is packaged as two distinct dynamic
frameworks — `BBRN_v4/v5`, `ACVMRN_v4/v5`, `NoircAbiRN_v4/v5` — built by each package's
`Scripts/build-generations.sh`. They have distinct install names (`@rpath/ACVMRN_v4.framework/…` vs
`…_v5…`) and **v-suffixed C symbols** (`bb_circuit_prove_v4` / `_v5`, all 50 bb exports), so both
generations link into one binary with no symbol collision. The Podfile links them as six pods:
acvm/noirc are one TurboModule pod per generation (`acvm-rn-v4`, `acvm-rn-v5`, `noirc-abi-rn-v4`,
`noirc-abi-rn-v5`), each installing a JSI global (`__acvmnativeV4/V5`, `__noircabinativeV4/V5`); bb
is a single Nitro module (`bb-rn`) hosting exactly two proving HybridObjects, `BBRNV4` and `BBRNV5`
— `nitro.json` registers no unsuffixed object. The generation-independent default is implemented in JavaScript:
`bb-rn.js` stores a process-wide handle name (`BBRNV5` by default) that `setBbGeneration` updates, and any
consumer constructing `Barretenberg` without an explicit name binds to whichever generation is
currently active. This indirection is required because upstream `@aztec/pxe`, `@aztec/stdlib`, and the
foundation fork call bb through `BarretenbergNative.initSingleton()` without generation context.
poseidon2/pedersen/schnorr are generation-agnostic, but `vkAsFieldsMegaHonk` (the MegaHonk
VK-to-fields step in kernel proving) is **not**: its VK size differs per bb version, so a v4 VK must
be hashed on v4 bb. The toolchain lease is what keeps that binding stable for the duration of a job
rather than only at its start. The pod vendors both frameworks. No unsuffixed single-runtime pods
remain. The old static-library `-force_load` `post_install` workaround is not needed because dynamic
`vendored_frameworks` link+embed automatically. The bb variants are generated from one
`HybridBBRN.{hpp,mm}` template by `native/Scripts/gen-generation-hybrids.sh` (run in `codegen`
before nitrogen): each variant's alias header (`bbrn_alias_v{4,5}.h`) redirects the unsuffixed
`bb_*` calls to that generation's suffixed exports, so the shared implementation compiles twice,
once per framework. Each `GENERATIONS` entry's `nativeHandles`
(`{ bb: "BBRNV4", acvm: "__acvmnativeV4", noirc: "__noircabinativeV4" }`, and the v5 analogue) is
what the toolchain + `setHonkGeneration` read to bind both proving paths to that generation's fork.

The kernel/IVC ("chonk") path is one of **two** native proving paths that must track the same
generation. The other is the standalone-circuit ("honk") UltraHonk path in `modules/noir-prover`
(App Attest cert-chain proof, the frozen-notes exit proof, zkJWT/sponsor circuits). It previously
hardcoded the single-runtime handles (`BarretenbergApiNative` default `'BBRN'`,
`executeProtocolCircuit`'s default `__acvmnative`), so once dual native forks are packaged it would
still prove on the wrong generation. `makeNativeToolchain` now also calls `noir-prover`'s
`setHonkGeneration({ bb, acvm })` from the same `nativeHandles`, binding the honk path's bb
HybridObject + acvm JSI handle to the toolchain's generation (noirc stays ambient via
`setNoircGeneration`, which `abiEncode` reads). So both proving paths follow one generation's fork —
the same `nativeHandles` that select the chonk image select the honk one.

PXE stores are keyed by generation×network (`dataDirectory = v{version}_{network}`, via front-core's
`generationStorePrefix`). Before opening the active store, startup renames without copying a
pre-generation-prefix `${network}_pxe_data` store to the **pre-prefix lineage** generation's prefix
— the oldest `GENERATIONS` entry (`prePrefixLineageVersion`), which post-cutover is the frozen
generation — so an update from a pre-prefixing build makes the store available to migration detection instead of the
canonical PXE. Migration detection (`makeHasLocalState`) probes the prefixed store and, for the
lineage generation, falls back to the unprefixed name; probes are existence-checked before any
SQLite open, since op-sqlite creates missing databases and a file created by the probe would permanently trigger the
adoption no-op guard.

The encrypted `PendingTxStore` and `TxRaceStorage` use `EncryptedStorageAdapter` +
`MskDerivedCryptoProvider`, which derives the storage key from the unlocked master secret key.
`TxLifecycleService.attach` connects `provingProgress` events to the React UI and resumes any pending
transactions and races from the previous session.

In test mode the auth service is `TestAlphaAuthService` + `TestModeAsyncStorageMasterKeyVault`
(plain AsyncStorage, ECDSA K256). In production it's `MobileAlphaAuthService` → `SecureKeys.*` JSI
bindings → iOS Keychain (Face-ID-gated, device-passcode fallback).

`PXEInitializer` preloads the master-secret cache. After the auth-service singleton is
constructed, and after the cross-mode test-residue check, it calls
`authService.getSecretKey()`, gated on `AccountStorage.hasAccount()`. Reading the
`[.biometryAny, .or, .devicePasscode]`-protected MSK Keychain slot is what triggers the unlock
prompt (Face ID, or device passcode as fallback), so this read displays the unlock prompt at
the **start** of the loading screen — concurrently with the slow `createStore` / `initializePXE`
work. The call is not awaited. Previously, `useAccount` called `getAccountContract` and then `getSecretKey`
after PXE initialization, which caused the prompt to appear near the end of startup. This early read is safe
because `MobileAlphaAuthService.get()` returns the same process-wide singleton that
`useAuthenticator` later provides to `useAccount`, and `getSecretKey()` caches the MSK and deduplicates
in-flight reads — so the later `useAccount` read (and any encrypted-store consumer that races it)
uses the same Keychain read and does not prompt again. The initializer calls the singleton
directly, not through the `useAuthenticator` React hook, to preserve the FIX-CRIT1 protection against an
authentication, wallet, and PXE startup deadlock. The `hasAccount()` check prevents the prompt on a new installation or during onboarding.
If the user cancels Face ID or passcode entry, `getSecretKey()` resolves to `undefined` and does not throw,
leaving the cache empty so the existing `useAccount.retryUnlock` path prompts again.

#### 3.4.2 SwiftUI native screens via Expo Modules

UI is SwiftUI hosted by Expo Modules, not React Native components. Each screen is five files:

```
ios/Bridge/Native<Name>Module.swift         // props + events DSL
ios/Bridge/Native<Name>ExpoView.swift       // instantiates VM, hosts UIHostingController
ios/Screens/<Section>/<Name>ViewModel.swift // ObservableObject, colocated with ContentView
ios/Screens/<Section>/<Name>ContentView.swift // SwiftUI view + #Preview blocks
index.ts                                    // requireNativeViewManager + TS interface
```

ViewModels must not be defined inside ExpoView files. This lets
`modules/native-ui/PreviewApp/` compile screens for Xcode SwiftUI Previews without pulling in
`ExpoModulesCore` (which would crash the preview respawner). A migration helper exists; the
convention is not enforced by tooling. The same Expo-free boundary lets
`modules/native-ui/Package.swift` expose those five folders as the `NativeUIKit` SPM library
(resources via `Bundle.module`, production podspec untouched), consumed by
`modules/native-ui/StorybookApp/`, a StorybookKit catalogue app that auto-collects the module's
named `#Preview` declarations at runtime; see `modules/native-ui/README.md`.

Screens are layered with `StyleSheet.absoluteFill` in tab pages; React manages navigation state,
rendering is in SwiftUI.

The bottom tab bar is Expo `expo-router` **`NativeTabs`** (the native iOS tab bar — the liquid-glass
pill renders natively on iOS 26+). Its glass material follows the trait collection, not the
`blurEffect` prop, so the app is pinned dark app-wide (`UIUserInterfaceStyle=Dark` / Expo
`userInterfaceStyle: "dark"`) — that keeps the bar, and every other system UI element (keyboards,
alerts, share sheets), dark under a light-mode device; the app's own colours are all hard-coded dark
regardless. It shows four tabs that each navigate to a real screen: **Home** (`index`), **Send**
(`payments`, the existing "New payment" landing), **Receive** (`receive`, the new "Receive money"
page), and **Activity** (`activity`, added as a tab after the 2026-07-16 UI review; the Home header's history icon remains as a shortcut). This replaced an earlier custom
SwiftUI glass-pill overlay (`NativeTabBarView` → `TabBarContentView`/`TabBarShell`, mounted over a
JS `Tabs` navigator with `tabBar={() => null}`) once Send and Receive became real pages instead of
modal launchers. The custom bar was used only to reproduce the iOS 26 appearance on earlier versions and to support
modal-launching tabs. Neither use remains. `NativeTabs` cannot host a hidden but navigable tab (a `hidden`
trigger throws on navigation), so **Profile and Settings are outside the `(tabs)` group and in
the root `app/_layout.tsx` Stack**. They are shown over the tabs and are reached from the Home header:
avatar → Profile and bell → Notifications. `UserProfileProvider` and `BottomSheetProvider` are
in the root layout so those screens can still read them. Profile now has a navigation-bar back
chevron (a new native `onBack` event → `router.back()`) now that it no longer relies on the overlay
bar to exit. Activity is implemented at `app/(tabs)/activity.tsx` (its ViewModel now split into
`Screens/Activity/ActivityViewModel.swift` per the ExpoView convention), hides its nav back chevron
as a tab (`showBack: false`), and now has pull-to-refresh with a visible native spinner: the shared
`PullToRefreshAnchor` + `isRefreshing`/`onRefresh` bridge props, following Home's pattern. The
unfunded Home displays a "Get your first funds in / Receive funds" card that navigates to the
Receive page; the funded Home shows the transactions list. The Send and Receive pages are one shared
React screen, **`PaymentLandingScreen`** (`src/components/`), parameterised by a
`variant: "send" | "receive"` prop passed to `NewPaymentContentView` (a new native `variant`
prop): the contact picker — search + recent contacts + "view all contacts" (`NativeContactsView`) +
tap → `NativeContactDetailView` chat — is identical, and the variant only switches the title ("Send
money" vs "Receive money") and the bottom section. Receive shows an "Other ways to receive money"
pair (each icon in a 48pt purple→cyan gradient circle): "From an Ethereum address" → the onchain
(stealth) deposit flow, and "Via payment link" → the **Receive-money-via-link flow** (below — a
requester-side payment-link screen, not the send-side escrow paylink); Send mirrors it with an
"Other ways to send" pair with the same gradient-circle style — "Via payment link" → the redesigned
**Send-money-via-link** escrow flow directly (the create form, §3.4 send-paylink paragraph below)
and "To an Ethereum address" (the `icon-wallet-line` glyph) → the L2→L1 withdraw flow directly (the
recipient picker, §3.4 withdraw paragraph below) — after removing the legacy "Claim payment link"
card and the "Coming soon" (Bank transfer / Pay to email) section; the search placeholder is "Search
@tag" in both variants. Across the receive flow contacts share one identity treatment: a per-tag
colored gradient initial avatar (`AvatarPalette`, a Swift mirror of `avatarColorsForTag` so a
contact's colour matches across screens), the bold `@handle`, and a muted `.zk.money` / `zk.money`
line (headers split the full `@<tag>.zk.money` the way `HomeTopBar` splits the user's own handle).
This style is used by the contact rows (`ContactRowView`, shared by Receive recents and the Contacts list), the
contact-detail and request-amount headers, and the "Request from" identity cards. The Contacts list
adds a top-right purple→cyan gradient QR-code button (the exact Figma `icon-qr-code-line` glyph,
`onShowMyCode`), uses the placeholder "Search @tag", and the recents link reads "View all contacts".
Both the Send/Receive picker and the full Contacts list resolve an unsaved @tag the same way: when
the search query has no exact local-contact match they debounce a `resolveTagViaRegistry` lookup
(`useInlineAddContact`, `onResolveTagRequest`) and render an inline panel that steps "Looking up
@tag…" → "Add @tag as a new contact" (on a hit; tap saves the cached address and opens the new
contact's chat) → "No user found for @tag" (on a miss). The two screens run independent
`useInlineAddContact` instances since both native views are mounted at once. `useContactsDirectory`,
`useAddContactSheet`, and `useInlineAddContact` are front-core shared hooks (Registry tag resolution
injected per platform; the add pipeline rejects duplicates and the user's own tag); the mobile
wrappers add tab-focus refresh, the SwiftUI `contactsJson` derivation, and the app's Registry
binding. Both amount screens (`NativeContactAmountFlowView`) are now the same single glass card — a
pill over a signless amount ("$0" muted → typed value white) under the stacked contact header:
`FlowMode='request'` shows a mirrored "Request" pill, and `'send'` shows a non-mirrored "Send ↗"
pill with a `Balance: $X` / `MAX` row above the card. Overspend validation uses a `balanceLoaded`
bridge prop. It indicates that `useBalance` finished fetching assets, so a zero-balance account is
still validated. While the balance is unknown, the CTA stays active and a
tap uses the send-readiness wait below. After loading, any amount above the balance makes the
amount pink, shows a "You don't have enough balance." helper leading-aligned beneath the balance
row and disables the CTA. The CTAs read "Request money" and "Send money". On both screens, the bottom
action area containing the CTA and quick-fill chips uses a solid panel with rounded top corners
(`AppTheme.background`). It is shown only while the amount field is focused and appears above the keyboard.
When the field is unfocused, the panel fades out and the CTA remains on the screen with no panel
behind it. The chips are flat (non-glass) pills, and the amount keeps the same 50pt size whether or
not the field is focused (the focused `TextField` omits `minimumScaleFactor` so it no longer shrinks
below the unfocused `Text`). The legacy Receive-options sheet (`NativeAddFundsSheet`) is retained as
transitional code — it still supports the Home "Deposit" quick-action. The custom `NativeTabBarView`
bridge was removed in the unused-screen cleanup, but its `TabBarShell`/`TabBarContentView` SwiftUI
views are kept because several screens' `#Preview` blocks still reference them to reproduce the
overlay at preview time. The request-funds chain reuses the Payments-route screens
(`NativeContactsView` → `NativeContactDetailView` chat → `NativeContactAmountFlowView` request,
`FlowMode='request'`). Both confirm sheets (`ContactConfirmationSheet`) now share one layout (a
circular back-chevron pinned leading + a centered "Confirm request" / "Confirm details" title + a
"Request from" / "Send to" `@tag.zk.money` row wrapped in a purple→cyan gradient border + a
Date/Fees/Estimated-time/[divider]/Amount table + a "Confirm & request" / "Confirm & send" CTA), via
the shared `sheetHeader` / `confirmBody` / `recipientCardBackground`. The old send From/To
party-card layout and its centered "Transaction confirmation" header were removed. The modal is a
floating custom overlay (a `sheetSurface` card with 24pt corners over a dimmed scrim — the
onboarding look) drawn in `ContactAmountFlowContentView`, not a system `.sheet` (see the
sheet-chrome paragraph below for why iOS 26 forces this). Because a custom overlay has no built-in
swipe-to-dismiss, the card re-implements it: a downward drag follows the finger (the scrim lightens
as it moves) and dismisses past a distance or velocity threshold; otherwise it returns to its original position.
Drag dismissal is enabled only during the confirm step, so it cannot dismiss the modal during proving. Amounts render without a sign and
decimal-trimmed ("$10", not "$10.00"). Tapping "Confirm & request" persists the request and returns
to the chat immediately — no undo window, no success screen: `usePaymentFlow` calls
`addOutgoingRequest` and the "Requested" bubble appears, while the confirmation sheet dismisses
(only the send flow uses the `.sending` step). The request is requester-side/local; delivery to the
requestee over XMTP (`RequestDelivery.announce` → `RequestBroadcaster`) runs in the background,
independent of the local row. Tapping the resulting "Requested" chat bubble opens the request-detail
sheet (the `ContactChatDetailSheet` `.outgoingRequest` variant): a "Requested" pill + the signless
amount + a "Request from @tag.zk.money" card with a purple→cyan gradient border + a Date / Fees /
Transaction ID / Status (Pending, gold dot) card + a "Cancel request" destructive action. The four
request/transfer detail variants (`.outgoingRequest`, `.receivedTransfer`, `.sentTransfer`,
`.declined`) now share one unified body — the large in-sheet avatar was removed in favour of a
gradient-bordered identity card (labelled "Request from" / "Receive from" / "Send to"), and the
Transaction ID row (with an external-link icon) is shown across all of them. The chat renders the
request lifecycle: an outgoing request is a purple→cyan gradient "Requested" bubble while `pending`,
becomes a "Received" bubble when `fulfilled` (the contact paid → the requester received the funds,
mapped to `received-confirmed`) or a strikethrough "Declined" bubble (a red "✕ Declined" pill) when
`declined` (the `declinedRequest` role). These terminal states are driven by the local
`RequestStorage` status, now transitioned by the delivery layer (§2.3 payment-request paragraph):
when the requestee pays, the payer signals `request-fulfilled` and the requester's row changes to
Received; a decline signals `request-declined` and renders the Declined bubble. The payment also
arrives as the transfer itself (same tx hash — §2.3): once that incoming transaction renders in the
chat, `buildChatMessages` omits the fulfilled request row (matched on `fulfillmentTxHash`) so the
payment shows once. Until the transfer is included, the request bubble is the temporary "Received" record.
The declined bubble is now tappable and opens a declined-detail sheet (the new `.declined` variant:
a red-tinted "Requested" pill + strikethrough amount + the "Request from" card + Date / Fees /
Transaction ID / Status (red "✕ Declined", an X glyph rather than a status dot) + a "See all N
transactions" footer). Tapping a "Received" bubble opens the received-transfer detail (the
`ContactChatDetailSheet` `.receivedTransfer` variant — onchain deposits keep the legacy From/To
layout via `.transfer`): "Received" pill + the signless amount + the gradient-bordered "Request
from" card + a Date / Fees / Transaction ID / Status (Completed, green dot) card + a "See all N
transactions" footer that navigates to Activity (the `onSeeAllTransactions` bridge event).

**Send readiness (ULT-391 screen 21).** `startSend` does not show a generic service-unavailable alert.
Its only immediate failure condition is `!flowContact`, which returns to the amount step. Missing account or token
services are treated as still initializing. `startSend` creates its attempt token first, then polls a
current reference to `{obsidionAccount, tokenService, sendToken}` every 250 ms for up to 15 seconds. It stops
without an error if the user cancels the attempt. On timeout, it sets the confirm sheet's existing
`failed` state with a retryable message ("Your wallet is still getting ready. Please try again in a
moment."). The pipeline also has no dependency on a loaded `boldAsset`: token identity comes from
`resolveAssetConstants(NETWORK).BOLD` plus `tokenService.tokenAddress`. The lazy-start
speculative preparation no longer depends on the balance. The asset component of the preparation cache key
is the constant `"BOLD"`, so a slow balance fetch does not block preparation. Upstream,
front-core `useAsset` retries failed initialization with exponential backoff, starting at 4 seconds and doubling to a 60-second limit. It
restarts the first asset load on retry, so one initialization failure cannot leave `tokenService` or the
balance empty for the rest of the session; a failed asset refresh keeps the last known assets
instead of creating an empty list. `BalanceStorage` also handles startup without cached process state. It
is a `RecordStorage`-backed store of `{scope, tokenAddress, balance}` records (it migrates the
legacy flat `{ "scope:token": raw }` object once on first load). `useAsset` loads it through
the shared `useCachedRecords` read (§3.3), and a fill-only effect converts the cached records into
assets (account read from `AccountStorage` — no wallet/PXE needed, re-running when the network
loads so no init ordering can skip it). A returning user sees their previous balance instead of $0
while the first on-chain fetch is in flight; cached values only fill an empty asset state and the
fetch is the only current writer and always overwrites them. A fresh install with no cached data keeps the
loading state rather than showing a fabricated $0. Records are scoped
`${network}:${account}` per token so a build using another environment or account change cannot display another
scope's balance (the contract-reset flow that clears stale state is user-confirmation-gated, so
hydration can't rely on it having run). Cached values are display-only: `useBalance().assetsLoaded`
reflects `liveAssetsLoaded` — set only by a successful on-chain fetch — so overspend gating treats
a loaded cached balance as unknown, and the initialization retry continues until a current fetch
succeeds. `useBalance().balanceKnown` (`assets !== null`, cached or current) controls display, so a
loading placeholder does not cover an available cached balance. The background TEE-signer connection uses the same retry behavior:
each attempt is bounded by a 60s watchdog and a failure self-retries on the same backoff curve. The
oxide manifest's `subscribe` callback runs only when the tuple changes, so on a static manifest
(sandbox or end-to-end tests) one temporary enclave or L1 error would otherwise leave the signer and every
sponsored flow CTA at "Connecting…" until the app restarts.

The **transaction list** — the Home recent-activity card (`HomeTransactionsCard`) and the
full-screen `ActivityView`, both rendering one shared `ActivityListRow` — was redesigned to the
Figma designs 7645-4203 Home Transactions, 7645-4792 Home Pending, and 7649-5548 Activity. This change is
visual only. It supports the existing sent, received, paylink-send, deposit, and withdrawal transaction kinds
and prepares the row and Pending structures for money requests. Request aggregation is still deferred; requests are stored only in the per-contact chat (§2.3) and are not yet included
in the feed. The per-row **kind chip** (the old `TransactionKindChip` "Received / You sent /
Deposit / Withdrawal" capsule under the amount) was removed: direction is now conveyed by amount
colour alone (sign-driven — incoming `+` is `accentGreen`, outgoing `−` is `primaryText`, so the
colour remains correct for every kind, including requests) plus the avatar. It was replaced by a **trailing
status badge** rendered only on unsettled or actionable rows: a `colour@3%` pill with the
Figma clock glyph (`ClockIconShape`): gold (`accentGold`) for a money request's "Owes you" / "You
owe", orange (`#EE9B4E`) for a generic "Pending", and text-only `accentPink` "Failed" / grey
"Cancelled" / "Replaced" for terminal non-success states. The row's secondary line is now **always
the timestamp** (the old phase-indicator subline moved into the badge). Avatars now include two
**brand-gradient glyph** variants (`HomeTransactionAvatar.linkGlyph` / `.walletGlyph`, decoded from
new `"linkGlyph"` / `"walletGlyph"` DTO avatar types): paylink rows render the `ChainLinkIconShape`,
bridge deposit / withdraw rows the `icon-wallet-line` glyph (white in the purple→cyan circle),
replacing the prior contact-letter / blank-gradient avatars — and a deposit's counterparty is now
the linked wallet name (e.g. "Rainbow", falling back to "Stealth deposit"). Paylink rows are titled
**"Sent via link" / "Received via link" / "Refunded via link"** (create / claim / refund — replacing
the old paylink-type labels, per Figma 7693-7508), and a created-but-unclaimed paylink includes
the orange **"Pending"** badge (and is included under the Pending tab / filter) until it is claimed
or refunded. Every row now shows a **signed fiat** amount (`transformTransactions` formats receives
as `+$…` too, falling back to a 1:1 USD rate when `tx.token.price` is unset, the same assumption the
bridge rows make); a received row with no resolvable sender is labelled **"Private Money"** (a new
`resolveReceiveCounterparty`) with a matching letter avatar rather than a bare address, and a
received row whose sender is the **zero address** (a token mint) is labelled **"Faucet"** with its
own letter avatar. A zero-address check at the start of `resolveReceiveCounterparty` (and the
parallel `displayFrom` in `TransferReceiveNotificationProducer`) catches both the 64-hex Aztec zero
and the 40-hex Ethereum-style zero via the shared `isZeroAddress` helper (`@obsidion/front-core`),
so a mint never appears as `0x000…` on the row, in the transaction-detail sheet (which passes the row's
`counterparty` through), or in the receive notification. The `ActivityView` filter chips are
**Received / Sent / Requests / Links / Pending** — deposits are included in Received and withdrawals in
Sent; **Requests** matches contact money requests (`incomingRequest` / non-link `outgoingRequest`)
and **Links** matches paylinks and link-shared requests (`outgoingLink` plus any row with the
chain-link glyph — the discriminator that splits a link-shared request from a contact one, since
both project to `outgoingRequest`). The Home card's **"Pending" tab** was broadened from
bridge deposits only to **all unsettled items** (pending P2P transfers from the merged feed plus current
deposits and withdrawals in progress; request and paylink-awaiting-claim rows will be included after integration) and
keeps its count badge. The two Home tabs are **mutually exclusive**: a pure helper
`splitHomeTransactions(merged, inFlightDeposits, inFlightWithdrawals)` (in `app/activity.tsx`)
partitions the merged feed so the **"Transactions"** tab shows **settled rows only** (capped to the
most-recent few via a `settledLimit` arg, default 5) — it excludes any merged row whose `id` appears
in the pending list (pending transfers and in-flight bridge rows share their `id` with the merged
feed). This prevents a pending transaction from appearing under both tabs. During the
in-flight transformer's approximately 1.5-second terminal display period, a completed bridge row remains under Pending
and reappears under Transactions after that period ends. A funded user with no settled history
yet (e.g. only an in-flight deposit) now sees a "No transactions yet" empty state on the
Transactions tab rather than a blank list. The inline two-button action row (`Cancel` + `Remind` /
`Send` / `Share`, styled per Figma) is connected through the native bridge:
`NativeHomeTransactionDTO.actions?: NativeTransactionRowActionDTO[]`
(`{id, title, style: "neutral" | "gradient", icon?: "share"}`) decodes
(`NativeHomeTransactionMapper`) into `TransactionRowAction` (an optional `ShareActionIconShape`
leading glyph — traced from the Figma `share-forward-2-line` vector — renders for `icon: "share"`),
and a tap calls `onTransactionAction({id, actionId})` on both `NativeHomeView` and
`NativeActivityView`; a new `outgoingRequest` kind (a money request the user sent, projecting to
`transferSent` in the detail-sheet kind maps and folding into the Pending filter alongside
`incomingRequest`) uses the same DTO. The row has no actions until a later
change populates `actions` at runtime. This change defines only the wire format. The
per-transaction **detail sheet is unchanged** this round (it keeps its own kind-driven status pill —
see the sheet-chrome paragraph below).

The Receive page's "From an Ethereum address" card opens a dedicated
**Receive-from-an-Ethereum-address flow.** This redesign changes the order of the existing on-chain deposit
flow and reuses the existing SIPA backend (`useWalletConnect` → Reown AppKit / Coinbase MWP /
viem / EIP-681, `resolveSipaAddress`'s fresh single-use SIPA address, and `SIPADepositStore` phase
tracking advanced by the always-mounted Home `useSIPADepositFlow` sync loop). Its screens match Figma. It is **additive** (product decision, 2026-06-18): the new screens are connected
only to this Receive entry, and the legacy deposit flow (`useDepositFlow` on Home —
`NativeConnectWallet` / `NativeWalletDetail` / `NativeManualTransfer`, reached from the Home
"Deposit" quick-action and the Home `useDepositFlow` wallet-thread "Deposit again" CTA) remains
unchanged, so the two Ethereum deposit interfaces coexist until they are combined. The first screen,
**`NativeReceiveEthAddress`** (frame 7406-7052), inverts the old ordering so the one-time-address
screen is the entry and the wallet picker becomes a card on it (not the entry): a purple→cyan
"Private by default" gradient card (a bundled shield-eye illustration + "this address can't be
linked to your @tag"), a card showing the fresh single-use SIPA address (truncated first 8 + `...` +
last 6) beside an inline copy button (a real button using the same first-tap warning as the main
Copy button) and a regenerate button (`onRefreshTap`, which resolves a new single-use address through the
existing CCIP path; the deposit synchronization loop continues to monitor the previous record), with Token
(BOLD) + Network (Ethereum) rows, a glass **Share** + gradient **Copy** pair, an "or" divider, a
"Connect your mobile wallet" card (→ the wallet picker), and an "Additional information" section.
The three one-time-address warnings (Risk of loss / changes every time / keep single use) are defined in
one reusable `OneTimeAddressInfoCard` shared between this section and the first-tap warning sheet
(frame 7458-8078, `OneTimeAddressWarningSheet`). That warning sheet — an alert glyph + "This is a
unique one-time address" + the shared info card + a "Got it!" CTA, presented through the homogeneous
`floatingSheet` style — is controlled natively inside the screen. The first Copy, Share, or Connect tap opens
it (once per screen session) and the originally-tapped action proceeds on "Got it!" (the seen-once
flag is in-memory, not yet persisted across launches). There is **no 5-second undo window** in this
flow (a second product decision): an L1 transfer signed in the external wallet broadcasts
immediately and cannot be aborted, so "Confirm & Send" opens the wallet at once. Frame
7585-11244 (Cancel 5s) and the in-progress "Cancel transaction" control are removed, while the
received-transfer detail still shows an in-progress (gold spinner) → completed (green) status. The
wallet picker (frame 7522-5521) is a dedicated `NativeReceiveWalletPicker` — it reuses the shared
`WalletItem` model + the real WalletConnect / EIP-681 connect backend, but renders gold "Recent"
badges, lists WalletConnect as a normal row, and omits the "Transfer manually" button, so the legacy
deposit-flow `NativeConnectWallet` picker remains unchanged. The amount-entry screen (frames
7585-11042/11092) is a dedicated `NativeReceiveEthAmount` — it reuses the deposit flow's
`AmountChipRow` + balance parsing from `WalletDetail` but with the Figma receive layout: a
connected-wallet nav header ("Rainbow" + truncated address + a gradient wallet badge), a Balance/MAX
row, a small "Receive" `LiquidGlassPill` over a signless amount (`$` white, digits dimmed at zero),
the Token/Network card, and a "Send money" CTA + flat quick-amount chips. Amount entry uses the iOS
**decimal-pad keyboard** (the `TextField` + `@FocusState` focused/unfocused overlay shared with the
L2 `ContactAmountFlow` send screen) instead of the custom `NumpadView`, so the two amount screens
behave the same. The CTA and chips use a rounded-top `AppTheme.background` panel that appears above the
keyboard and fades when it is dismissed. All SwiftUI amount inputs accept both `.` and `,` decimal
separators — the decimal-pad keyboard inserts the device locale's separator, and `NumpadView`'s
decimal key shows/inserts it. Shared helpers in `NumpadView.swift` (`parseAmount` /
`canonicalAmountText`) do the parsing, and every amount string emitted across the bridge to JS is
dot-canonical. The Confirm-details sheet (frame 7585-11142) is `ReceiveConfirmSheet`, presented
inline on the amount module via `floatingSheet`: a back-chevron + centered "Confirm details" header,
a purple→cyan-bordered "Receive from `<addr>`" row, a Date/Fees/Estimated-time/[divider]/Amount
table, the Token/Network card, and a "Confirm & Send" CTA that opens the external wallet
immediately (no 5s window). The received-transfer detail (frames 7585-11350/11455) is a dedicated
`ReceiveDetailSheet` (hosted by `NativeReceiveDetail` as a scrim + bottom-anchored card): a
"Received" pill + the amount + the "Receive from `<addr>`" card + a
Date/Fees/Estimated-time/[divider]/Status row + the Token/Network card. The Status shows an
in-progress gold spinner with a remaining-time string, resolving to a green "Completed" — or a red
"Failed" on a `failed`/`recoverable`/`recovered` deposit (none of which complete the receive on
their own) — driven by the shared `SIPADepositStore` record's phase (`claimed` → completed); per the
skip-5-second decision, there is no "Cancel transaction" button. `useReceiveFromEth` implements the flow.
It is an additive sibling of `useSIPADepositFlow` and reuses the existing SIPA backend:
`resolveSipaAddress`, WalletConnect `connect` / `sendErc20Transfer`, the Coinbase EIP-681 deeplink,
and `SIPADepositStore` — in an address-first order, resolving a fresh single-use SIPA address on
open and storing it in hook-local state (`sipaAddress` + ref), then passing it **explicitly as the
recipient** to `sendErc20Transfer` / the EIP-681 URI so a wallet-switch disconnect or the concurrent
Home flow can't misroute or fail the deposit. It enforces the same `depositFee` floor before
sending, writes a `resolved` record on resolution, and changes it to `funding` on send. The WalletConnect receipt
then confirms `funded` or `failed`. It does not run a separate discovery or sync loop. Instead, it
uses the always-mounted Home `useSIPADepositFlow` loop to advance the shared record through
`broadcast` → `sweeping` → `claimed`. A `ReceiveFromEthNative` wrapper contains the four
native screens in an `address → picker → amount → detail` state machine with a `visible` /
`onClose` interface (matching `SendFundsLinkNative`). The wrapper renders the steps as a push/pop
navigation stack rather than a single visible screen. Each `ModalContainerView` screen remains mounted
in place beneath the ones above it (strictly increasing `zIndex`, only the top screen interactive),
so a forward step slides the new screen in over the current one and a back step pops the top screen
off to the right to reveal the previous mounted screen. This avoids unmounting the current screen,
showing the Receive page, and then animating the previous screen. That sequence caused the Receive
page to appear for one frame. Back navigation updates the React step immediately and uses
`ModalContainerView.isVisible` for the slide instead of having each screen
run a manual self-dismiss delay. The flow has two entry points. Both call
`setReceiveEthVisible(true)` and mount the wrapper: `PaymentLandingScreen`'s
`onPaymentMethodTap("ethereum-address")` (the Receive page's "From an Ethereum address" card) and
the `NativeContactDetailView` "Deposit" button (`onDeposit={handleContactDeposit}`, shown for a
saved `ethereum-l1` contact beside "Withdraw"); the Home SIPA deposit flow (`useSIPADepositFlow`)
and its entry points (the Home "Deposit" quick-action and the wallet-thread "Deposit again" CTA) are
unchanged. This flow is on the **non-default Receive tab**. An external wallet
returns the app to the foreground through the bare `zkmoney://` redirect, which expo-router would otherwise
resolve to the default Home tab and close the flow. The legacy flow did not expose this bug because
it is on Home. The WalletConnect connection and the send can each return the wallet to the foreground.
They set a module-global flag (`src/wallet/pendingReceiveEthReturn.ts`).
`app/+native-intent.tsx` reads the flag without clearing it during its TTL. One send sequence produces
several `zkmoney://` returns for session approval, chain switching, and transfer signing, so
clearing the flag after one use would handle only the first. The handler redirects those returns to `/receive`, where the
mounted overlay resumes at the amount or detail step. Only this flow uses the flag. It
is cleared when the flow opens, reopens, or closes, and when the Home deposit flow opens. This prevents a stale flag,
for example after the user cancels in the wallet and returns through the iOS app switcher, which
does not send a deep link to clear it, from redirecting the Home flow's identical `zkmoney://` return.
The TTL provides a final limit, so the Home deposit flow still returns to Home. New bundled assets follow
the exact-Figma rule: template SVG glyphs
`icon-{file-copy,coins,reset-left,question,alert,share-forward-2,shield-check}-line` plus rasters
`privacy-shield-eye` / `eth-network-icon` / `wallet-walletconnect` / `wallet-coinbase`. `WalletItem`
includes an optional `logoName` (a bundled asset-catalog name): when set the picker row renders that
asset instead of fetching the remote `imageUrl` — used for the synthetic WalletConnect row and for
Coinbase, whose WalletConnect-CDN logo is a solid-blue placeholder square rather than the brand
mark.

The Receive page's "Via payment link" card opens a dedicated **Receive-money-via-link flow** (frames
7406-7050 form / 7406-7051 result). This requester-side payment-link interface creates a shareable link that
lets anyone pay the user's `@tag`, with an optional amount and note and an expiry selected from
7/30-day presets, a development-only "~5 min (test)" row, or a "Custom…" sheet taking 1 to 365 days. This differs from
the send-side escrow paylink (§2.3, `SendFundsLinkNative` → `usePaylink` /
`PaylinkService`, where the _sender_ locks funds for a recipient to _claim_); a receive link locks
no funds and deploys no contract — the fragment IS the whole request. "Create link"
(`useReceiveMoneyLink` → the pure `mintRequestLink` in `packages/front-core/src/core/paymentRequest/requestLinkMint.ts`) mints a
self-contained **v3 fragment** (`https://paylink.zk.money/request#<CBOR>`, §2.3 codec paragraph — mobile has no self-broadcast rail yet, so it omits `sipaAddress`; accountless web payers of a mobile-minted link still CCIP-resolve at consume time):
the mint is gated on the **raw registered tag** (the "you"/handle display fallback never reaches the
packet — an unregistered account gets a blocking Alert, the same posture as the SIPA
deposit-address flow) and on a hydrated network + token context (`rollupAddress`, the
`assertedToken` address via `ContractService`), with every failure — invalid amount, missing
context, encode error, storage write — surfaced as an Alert instead of a dead button. The outgoing
`kind:"link"` row (id = the `Fr.random()` requestId, `tokenAddress`, mint-time `requesterTag` +
`requesterAddress` stamped) is **awaited into `RequestStorage` before the result step reveals the
link**, since that row is the join key the verification-gated fulfilled signal flips — a link
without its row could never show as paid. Home/Activity's Share action re-mints the URL from the
stored row (`buildRequestShareUrl`), preferring the stamped `requesterTag` so a tag rename doesn't
drift a re-share away from the original link; rows the v3 encoder can't represent (legacy text ids,
no tokenAddress) re-mint as null and the action no-ops. Payer-side open-routing lives on
`PaymentLandingScreen` (`?openRequest`, §2.3). The flow is one native view, **`NativeReceiveMoneyLink`**, with an internal
`form` / `result` step (a single screen whose content swaps, not a multi-screen stack — the
`ScreenNavBar` ("Request money by paylink", the app's first user-facing "paylink", paired with the
send side's "Send money by paylink") and privacy banner remain visible in both states. The screen is wrapped in
`ModalContainerView` and controlled by the `useReceiveMoneyLink` state machine and a
`ReceiveMoneyLinkNative` wrapper mounted on `PaymentLandingScreen` as an absoluteFill sibling (a
`useOverlayVisibility` entry added to both tab-bar aggregate lists, matching
`ReceiveFromEthNative`). The **form** (7406-7050) shows a shared `OnchainPrivacyBanner` (a
purple→cyan gradient card reusing the `privacy-shield-eye` illustration + "Private by default" /
"This is a one-time unique address. It can't be linked to your zk.money @tag."), a "New payment
link" card (Your address `<tag>.zk.money` / Token BOLD / Network Ethereum (ERC20)), an optional
amount
($10/$25/$50 quick chips + a custom `$`field), an optional note, and a "Link expiration" selector (plain `Int`days, no longer the shared`PaymentLinkExpiration`enum: 7/30-day preset rows, a "~5 min (test)" row gated by a`showTestExpiryOption` bridge prop exactly like the send side since the 0-day sentinel only maps to a real 5-min window in dev builds, and a "Custom…" row opening a small docked sheet with a numberPad "Number of days" field clamped to 1...365) — over a Back / gradient "Create link" pair. The form's amount/note/expiry are entered natively and emitted via the`onCreateLink`bridge event; the hook formats them from the minted row (amount → grouped "$N.00" or "Any amount"; `mintRequestLink` itself carries no display labels — `$` / en-US is a platform concern; expiry → the coarsest fitting unit with correct plurals: "N day(s)" at a day or more, "N hour(s)" below a day, "N min(s)" below an hour) and flips to the result. The **result** (7406-7051) shows the same banner, a "Share link to get paid" header with the truncated underlined link (the`ChainLinkIconShape`glyph), the gradient-masked QR (the shared`QRCodeCard`, given a new `showLabel:
false`option so the link sits above the code per Figma instead of in the card footer), a details card (Amount / Note / Expiry duration), a glass **Share** + gradient **Copy link** pair, and no separate info section (the result fits one viewport per ULT-391 screen 14; the expiry explainer moved into the details card as an `icon-question-line` disclosure on the Expiry row that expands inline); Copy runs through the expiring secure clipboard (`setSecureClipboardString`, send-side parity) and Share hands the URL to React Native `Share`. Nav-back pops result → form (edit & regenerate) then form → close. Switching tabs away closes the flow (a `useFocusEffect`blur cleanup in`PaymentLandingScreen`resets the receive-link overlay), so returning always lands on a fresh form. New bundled assets follow the exact-Figma rule: template SVG glyphs`icon-{shield-user,calendar-close,arrow-down-s}-line`(the banner shield reuses the existing`privacy-shield-eye`
raster).

The Send page's "Via payment link" card opens the redesigned **Send-money-via-link flow** (frames
7585-10551/10671 create form / 7585-11728 result) — the send-side escrow paylink (§2.3,
`SendFundsLinkNative` → `usePaylink` / `usePaylinkEmail` / `PaylinkService`, which locks the
sender's BOLD for a recipient to claim, with optional email protection and refunds) now uses the
same styles as the receive-money-link flow above. Its
`ScreenNavBar` title is "Send money by paylink" on both the form and success steps, the terminology
pair of the receive side's "Request money by paylink". A product decision on 2026-06-19 confirmed that this uses the **real escrow paylink**, not a request link. The escrow
logic, the cancel and refund logic (`useInFlowCancel` ×2 + the symbol-guarded pre-mint windows),
and the transition to proving in `SendFundsLinkNative.tsx` are unchanged. Only the native UI was
redesigned. The card opens the full-screen flow **directly** (`setSendLinkVisible(true)`); the
former `NativePaymentLinkIntroSheet` "Send payment" bottom-sheet has been **removed**, and the
Add Funds sheet's `?openPaylink` deep link now also opens the create flow directly. Both previously
opened the intro sheet. The flow is **form → proving → result**. There is no confirm step
(`PaymentLinkConfirmSheet` / `PaymentLinkDraft` were removed with it). The create form
(`PaymentLinkAmountView`) shows the shared `OnchainPrivacyBanner`, a "Create your payment link" card
(Your address `<tag>.zk.money` / Token BOLD / Network Ethereum (ERC20)), a **required** amount
($10, $25, and $50 chips and a custom `$` field). The Figma "(optional)" label is omitted because an escrow cannot lock $0, so the CTA requires an amount greater than 0. The form also has an optional note, the shared `PaymentLinkExpiration` 7-, 15-, 30-, and 60-day dropdown, and a **Protect payment → Require email to claim** toggle with an email field. Email is the only protection option; the X-handle binding is hidden. Back and gradient "Create link" buttons appear below the form. "Create link" calls `onSendTap(amount,
note, expirationDays, protectionEnabled, "email",
email)` and then `createDirectPaylink` or `createEmailPaylink` directly. This flow has no confirm state, so it does not start speculative preparation. The shared `useLazyPrepare` hook uses its eager path: `resolveConfirm()` returns an already resolved SDK confirmation gate. Creation starts on tap, and the hook's single-flight check prevents concurrent runs. The result (`PaymentLinkSuccessStep`, rewritten from the old `ActivityTransactionDetailSheet` wrapper) shows the banner; a "Share link to send payment" header with the link, `ChainLinkIconShape`, and copy glyph; and the gradient-masked QR (`QRCodeCard`, `showLabel:
false`), a details card for Amount face value, Note, Expiry duration, and the bound email under Validation when protection is enabled; glass **Share** and gradient **Copy link** buttons; and an "Additional information" section for *Link expiry*. The send-specific *About the link* item was removed. The screen has no reclaim or refund action. The escrow permits `refund_pre_claim` and `refund_post_claim` only after the claim window, and the create flow sets `from_claimable = creation`. A newly created link is still active, so refund actions are available from the transaction detail sheet instead. The note is display only. `onSendTap` passes the `note` field to `successDetail`; it is not written on-chain. A new `userAddress` bridge prop from `PaymentLandingScreen.currentUserTag` supplies the "Your address" row, and `successDetail` adds `note` and `expiryDuration`. `PaymentLandingScreen.useOverlayVisibility` already hides the tab bar because `sendLinkVisible` is in its aggregate state. **Proving and success animations (2026-06-26, frames 8208-6529 create-loading and 8208-6746 link-ready):** the `sending` and `success` states use two bottom-sheet overlays over the dimmed native `SendFundsLinkContentView` form instead of a full-screen circular spinner. The `step` state and TypeScript abort and refund behavior are unchanged. The old per-second `provingElapsed` value is not shown because the Cancel button now displays the countdown. During proving, a **"Creating link…"** sheet shows a scaled white `ProgressView` and a gradient **"Cancel (Ns)"** button with one leading spinner. The looping ZK-proof Lottie was removed after the 2026-07-16 UI review. The button uses the Figma Remix `loader-4-line` glyph, a 270-degree open ring bundled as `icon-loader-4-line` and rotated continuously, instead of the system `ProgressView`. Tapping it calls `onBack` and starts cancellation. `PaylinkProvingSheet` defines the fixed 40-second estimate with a `@State` `Timer.publish`; the label becomes "Cancel" at 0. The timer pauses while the native passkey or WebAuthn modal is open so user interaction time is not counted. `MobileAlphaAuthService.createSignFn` emits `provingProgress.emitSigningStart()` and `emitSigningEnd()` events named `signing-start` and `signing-end` around the assertion in a `try/finally`. `SendFundsLinkNative` passes them through a `signing` bridge prop read by the sheet as `paused`. Test-account ECDSA signing does not use this passkey path, so its countdown continues. On success, the **"Link ready"** `transaction-sent` Lottie plays once and then changes to `PaymentLinkSuccessStep` through its completion callback. A 3.5-second timer handles a missing completion callback. It runs only for an actual `sending → success` transition, so returning to `success` after a refund does not replay it. The success animation is included in `NativeUI.bundle` as `Animations/*.json` through `NativeUI.podspec` and is drawn with a `lottie-ios` dependency. It is compiled under `#if canImport(Lottie)`, so the standalone PreviewApp, which does not link Lottie, still compiles each sheet with a static gradient placeholder. This requires no `generate.rb` run or new `.swift` file. **Refund proving:** the `refunding` state is now reached only from the transaction detail sheet's reclaim flow through `RefundFlowProvider`; the create result no longer shows a reclaim CTA. Refund proving uses the same `PaylinkProvingSheet` component over the dimmed screen, with a "Cancelling link…" title, the plain spinner, and the "Cancel (Ns)" button. The legacy full-screen `refundingView` circular spinner was removed. `PaylinkProvingSheet` accepts a `title` and cancel accessibility id so create and refund share one component. **Animation setting:** `PaylinkAnimationSheet.animationName` is optional. Every proving sheet passes `nil` and renders the plain spinner. When set, the name selects a bundled Lottie in the 160×164 card. A `contentFillsFrame` flag removes the sheet's card and inset for assets that include their own. **Success animation:** the `transaction-sent` Lottie includes its own rounded `white@10%` card without an opaque full-canvas background, so its bundled copy is trimmed to that card (`354×380
→
201×207` and recentered through the single root null). `PaylinkLinkReadySheet` passes `contentFillsFrame: true`. The "Link ready" and "Money received" checkmark fills its `160×164` area instead of appearing small inside two cards. The designer's untrimmed `354×380` file defines the original asset. Only the copy in `NativeUI.bundle` is trimmed, matching the proving asset.

A paylink the recipient opens through a deep link or the manual **"Claim a link"** entry shows the
redesigned **claim confirmation sheet** (`ClaimPaylinkNative` → `ClaimPaylinkContentView`'s new
`confirm` step, frame 8155-6506): a floating `SheetSurface` card over a dimmed scrim (Home shows
through) with a back arrow, a gold **"Owes you"** pill, the amount, a purple→cyan-bordered **"Sent
from"** card, a Date / **● Pending** (gold) details card, and **Close / Accept**. This
replaces the old paste-parsed `Payment Details` card and the separate Claim, Apple, and Google buttons for each type.
The URL-paste `input` step is kept only for manual entry. On a successful parse, it advances to
`confirm`; a deeplink shows a loading view and then `confirm`; a parse failure renders inline in the
sheet. **Accept selects the flow based on the paylink type**, and the existing claim behavior is unchanged. A `Direct` link
(or a matched cached zkJWT proof) claims immediately via `claimDirectPaylink` / the cached path,
while an email/ZK link reveals an Apple/Google choice (`onClaimWithApple` / `onClaimWithGoogle`) →
OAuth → prove → claim. Both use the same `useInFlowCancel` symbol-guarded cancel/proving
cancellation logic as before. **Close** is the leading button. It was renamed from "Decline" on 2026-06-29 because
closing does not decline a paylink. It dismisses the sheet through `onBack` and
`handleBack`. A closed link is not remembered. The front-core `PaylinkDismissalStore`, its
`onDecline` → `handleDecline` handler, the `DISMISSED_PAYLINKS_STORAGE_KEY`, and the
`paylinkHashFromUrl` deduplication helper were removed on 2026-07-01 because declining a paylink is not a
meaningful concept, so reopening the same deep link shows the sheet again. The claim overlay
was moved from the Send tab to a global root mount. `PaylinkClaimMount` reads a new
`PaylinkClaimProvider` and is next to the `Stack` in `app/_layout.tsx`, inside `BottomSheetProvider`
(for tab-bar hiding) and `ObsidionAppProvider` (for the claim hooks), so a deeplink can present the
sheet over **Home**, not only inside the Send landing; `PaymentLandingScreen`'s `claim-paylink` card
now calls `usePaylinkClaim().openClaimManual()` instead of a local `useOverlayVisibility` entry.
**Deep links** are handled by `usePaylinkDeeplink` through `Linking.getInitialURL` at startup and an
`addEventListener("url")` subscription while running. It recognizes `zkmoney://claim/#<payload>` (custom
scheme — registered **only** in the native `Info.plist` `CFBundleURLTypes`, testable without a
verified AASA) and `https://paylink.zk.money/claim#<payload>` (universal link —
`applinks:paylink.zk.money` / `applinks:paylink.test.zk.money` in `app.json` + the iOS entitlements,
served by `packages/paylink-web`'s AASA), normalises a **claim** link to the canonical https form
(`src/utils/paylinkUrl.ts`, which rewrites the custom scheme before parsing because React Native's `URL` is
unreliable for non-special schemes) and calls `openClaim`. `paylinkKind` classifies the `/claim` and
`/request` path and `canonicalPaylinkUrl` returns null for a request link, so an opened `/request`
link is ignored because its routing is deferred. The `zkmoney` scheme is registered only natively
through `Info.plist` `CFBundleURLTypes` and is omitted from the `app.json` `scheme`. Expo Router still
extracts a route path from any incoming deep link, removing the scheme and
**removing the `#<payload>` fragment**. It then renders its built-in **"Unmatched Route"** screen for
the unmatched `claim`/`request` path. The fix is **`app/+native-intent.tsx`**: its
`redirectSystemPath` returns `null`, meaning no redirection, for any paylink deep link (`zkmoney://` /
`paylink.zk.money/` / a `claim/…` or `request/…` path), for both the startup URL and
later `url` events, so the router leaves the current screen unchanged. The same hook also redirects a
**pending Receive-from-Eth WalletConnect return** — a bare `zkmoney://` — to `/receive` instead of
passing it through to the default Home tab; see §3.4's Receive-from-an-Ethereum-address flow for the
`pendingReceiveEthReturn` flag that limits this behavior to that flow. The claim uses
`usePaylinkDeeplink`'s raw React Native `Linking.getInitialURL` and `addEventListener("url")`. This path
is independent of the Expo Router hook, so it still receives the full URL with the fragment intact.
**Missing data:** `PaylinkService.parsePaylinkUrl` returns only the amount and `flavor` field, not the sender or creation
date, so **"Sent from"** defaults to **"Someone"** (a prop a future claim-from-contact-chat path
can fill) and **Date** shows the open time; the gold **"Owes you"** badge matches the Figma
verbatim. **Share behavior:** every way to share a paylink — copy, share, and the QR
payload — uses the `https://paylink.zk.money/claim#<payload>` universal link **directly** (the
earlier temporary `zkmoney://` emission and its `deeplinkPaylinkUrl` / Swift `paylinkDeeplink` helpers
were removed once the AASA was deployed). Copy and share run at all three paylink-detail locations: the send
success screen (`SendFundsLinkNative`, including automatic copying after creation) and the Activity and Home
tab paylink tx-details (`handlePaylinkCopy` / `handlePaylinkShare`) — and the QR at
`PaymentLinkSuccessStep` encodes `detail.claimURL` (the same string shown above it) as-is. The
`zkmoney://` scheme remains registered in `Info.plist` as an accepted **inbound** entry (useful
for testing deeplinks without a verified AASA), but nothing emits it anymore.

**Inline claim (2026-06-29).** The claim remains in the modal instead of opening a full-screen Aurora
view. Tapping **Accept** replaces the confirm sheet with a dedicated **loading view that matches the
link-creation proving sheet** — the send flow's `PaylinkProvingSheet` (a plain white spinner + a
gradient **Cancel** button with the shared `PaylinkSpinner` and a `Cancel (Ns)` countdown that
**pauses while the passkey or WebAuthn modal is open**), titled "Claiming…". The countdown and spinner are defined
entirely in that shared sheet; the confirm step's **Close / Accept** buttons are unchanged (no
disabled or spinner state). The countdown pause is connected like the send flow: `ClaimPaylinkNative`
subscribes to `provingProgress` `signing-start`/`signing-end` (gated on `step === "claiming"`) → a
new `signing` state → a new `signing` native prop → `ClaimPaylinkViewModel.signing` → the proving
sheet's `paused`. The proving sheet's Cancel button calls the existing `onCancelClaim` →
`handleCancelClaim` (the `useInFlowCancel` symbol-guarded cancel path, unchanged). When the claim
reaches Mining, the modal shows the **"Money received"** checkmark animation once (Figma 8233-8023).
This uses the send flow's `PaylinkLinkReadySheet` over the `transaction-sent` Lottie. The sheet now accepts a
`title` parameter and calls `onFinished` once, and `PaylinkSpinner` is no longer private so it can be reused.
The modal closes when the animation completes, replacing the old "Claimed!" page with a Done button. A failed claim
appears inline in the confirm sheet (`claimErrorBody`: Retry / Close) instead of the removed
full-screen error step. `body_` now maps `confirm` and `error` to the confirm sheet,
`claiming`/`cleaning-up` → the proving sheet, `success` → the "Money received" sheet, and `input` →
the manual-paste Aurora screen; the former full-screen `claiming`/`success`/`error`/`cleaning-up`
step views were removed. `provingStage` and `provingElapsed` are now unused by the native view (the
properties and fields remain).

**Claim sheet text and provider CTAs (2026-06-29).** The ready `confirm` sheet adds the
Figma **"Claim your payment"** heading and a state-specific subtitle (Figma 8296-8419 direct /
8296-8607 email): in the initial Close / Accept state it reads _"Accept to receive money in your
account"_, and once **Accept** reveals the provider choice for an email/ZK link it switches to
_"Verify your identity to receive funds securely to your account."_ (driven by the existing
`showingProviders` reveal state, no new VM field). The revealed Apple/Google choice was **rearranged
to match Figma 8296-8607**: both are now purple→cyan **gradient** capsules with **Google on top** —
the real multicolor mark from a new `google-logo` imageset in `native-ui/ios/Assets.xcassets`, drawn
via `Image("google-logo", bundle: NativeUIBundle.bundle)` as required for bundled assets, and **Apple
below** (the `apple.logo` SF Symbol, the codebase's canonical Apple glyph), separated by an **"or"**
divider and relabelled **"Claim with Google" / "Claim with Apple"** (was an Apple-primary-gradient /
Google-glass stack reading "Continue with …"). The amount / note / expiry-duration detail rows the
Figma shows remain omitted because `parsePaylinkUrl` returns neither value (the same missing data as the §3.4
unclaimed-paylink history detail, 2026-06-26). The Figma's wrong-email banner (8296-9158, _"This
payment was sent to a different email."_) is **deferred** (decision 2026-06-29): the banner UI is
not connected. A mismatch still uses `claimErrorBody`, but the sdk now provides the required signal. Its
pre-proof `assertJwtEmailMatchesCommitment` check (§2.2.3 email claim) throws a dedicated
locked-to-a-different-email error, so implementing the banner requires matching that error instead of an
opaque circuit failure.

The **send-to-an-existing-zk.money-user flow** (frames 7402-2313 home → 7304-7588 "Send money"
landing → 7458-2456/2516/2626 Contacts → 7458-5514 chat → 7458-5577/5629/5701 amount → 7458-5857
confirm → 7458-6101 sending → 7458-6198 chat "Sending..." → 7458-6276 sent-detail pending →
7458-6393 chat completed → 7458-6488 sent-detail completed → 7585-7142 sent-detail canceled) reuses
the existing send pipeline (`usePaymentFlow`, `FlowMode='send'`) without changes. This update
(2026-06-19) changes `FlowMode='send'` to use the same single-card amount screen, unified
confirm sheet, and unified detail-sheet body that the request flow already uses. Two behaviors
are new. **(1) The in-flow Cancel button and transition after signature** (frame 7458-6101,
reworked 2026-06-30): the send `sending` step removes its 5-second undo window and uses the
paylink create/claim + withdraw cancel model (§3.4) — `onConfirmTap` calls `handleConfirmSend`
directly (no `startSendWithWindow`), and the gradient "Cancel" capsule is a **SwiftUI-local fixed
20s proving estimate** in a private `SendProvingCancelButton` (mirroring `PaylinkProvingSheet` /
`WithdrawCancelButton`, but 20 seconds rather than their 40 seconds because the send sheet closes after signature, so
the countdown is only briefly visible), not the per-second `cancelCountdown` prop — it **pauses
while the native passkey or WebAuthn modal is open** (a new `signing` bridge prop relayed from
`provingProgress` `signing-start`/`signing-end`, read as `paused`) and **continues spinning after 0**
(the label changes to "Cancel"). The modal **changes to the chat when the signature
succeeds**, not after a timer. The passkey assertion is captured in `buildSendRequest`
before the wallet opens `withProvingScope`. The first proving `stage-start` indicates that the user
has signed. The `usePaymentFlow` stage-start handler sets `flowStep` to `handed-off` and calls
`onSendComplete()` when `flowStepRef === "sending"`. It runs once. `txHash` resolution is the fallback
transition. This also covers the `IS_TEST_ACCOUNT` ECDSA path, which emits no signing events but still
proves. This occurs earlier than the withdrawal flow's dismissal at submission. It implements the
2026-06-30 product decision that the send sheet closes after Face ID while proving, submission, and
mining continue in the background and are shown by the chat bubble and Activity row. Cancelling before
signing aborts off-chain. The Cancel action calls `cancel()` → `useInFlowCancel` →
`wallet.requestLocalCancel`, which covers cancellation after proving starts. It also updates a client-provided
`isCancelled` predicate passed with `confirmGate` through the service `sendAndWait` options to
`wallet.sendTx`. A check runs immediately before `createAuthWit`, so cancellation during the
confirm→sign window throws the marked pre-dispatch AbortError before the passkey sheet. Either path
writes the synthetic row as CANCELLED. A **declined** passkey is a pre-transition failure tracked by a new
`signedHandoffRef`. It keeps the user in the flow. The `handleConfirmSend` catch returns to the confirm
summary with inputs preserved and marks the synthetic row CANCELLED. A failure after the transition
writes the row as `FAILED` in the background. The sheet is already closed, so its `failed` step is unused.
Request mode is unchanged and keeps its 5-second `cancelCountdown` undo window
(`cancelWindowArea`, frame 7458-3457), since a request genuinely persists only at 0. **(2) No
full-screen success**: the send closes and shows the chat. The old
`success`/`SendSuccessView` step is unreachable on the current send path. The optimistic
outgoing bubble (`ContactChatBubble.outgoingSendBubble`) shows a white "Sending..." footer + spinner
on its purple→cyan gradient while `pending` (frame 7458-6198) and changes to a timestamp and green
double-check when the background mining wait writes `SUCCESS` and `refreshTransactions` recomputes the
chat (frame 7458-6393). Tapping a sent bubble opens the **sent-transfer detail** (the new
`ContactChatDetailSheet` `.sentTransfer(status:)` variant, mapped from the bubble's
`ContactChatMessage.Status` in `ContactDetailContentView.sentDetailStatus`): a "Send to"
gradient-bordered card + the unified Date/Fees/Transaction ID/Status body, with the Status row and
footer driven by status — `pending` shows an amber spinner + a "Cancel payment" destructive capsule
(frame 7458-6276), `completed` shows a green "Completed" + "See all N transactions" (frame
7458-6488), and `canceled`/`failed` show a pink "Canceled"/"Failed" with the amount struck through
and the pill tinted pink, no footer (frame 7585-7142). "Cancel payment" (`onCancelPayment` bridge
event → `paymentFlow.cancel()`) reuses the same off-chain abort: it cancels the send while it is
still proving, which is the expected window after the sheet closes at signature and proving continues
in the background. An already submitted transaction is handled from the Activity tab transaction detail through the existing
on-chain replacement-cancel controls, `useActivityRowRemediation`, and is not duplicated inline. The same
controls are also available directly from the Activity list: a pending outgoing send that
has remained pending past the `canShowCancel` visibility threshold (an unmined transaction reserves its note's nullifier
and blocks the account) renders a **Cancel** button on the row card itself (`transformTransactions`
emits a `"cancel-tx"` row action). Tapping it (`openCancelForRow`) opens the tx-detail sheet with
the cancel confirmation shown automatically. `autoPresentCancel` is passed through the DTO, and SwiftUI calls
`showCancelSheet` once when the view appears. The screen opens on "cancel this payment?" and reuses
the tested prove → race → terminal-pill flow. Onchain deposit/withdrawal bubbles keep the legacy
From/To detail layout (`.transfer(isSent:)`); only P2P sends use `.sentTransfer`.

The **send-to-an-Ethereum-address flow** (the L2→L1 withdraw, frames 7458-8318 recipient picker →
7585-8932/9344 address form → 7585-7386 connect-mobile-wallet picker → 7458-5366/7585-9149 amount →
7585-9420 confirm → 7585-9570 sending → 7585-9703 sent-detail pending → 7585-9891 sent-detail
completed; the two Rainbow frames 7585-7419/7425 illustrate the external wallet's own WalletConnect
handshake UI, which is now enabled (2026-06-30; see the connect-wallet picker below), though the app
renders no custom screens for it because the wallet app shows its own approval) reuses the existing
`useWithdrawFlow` pipeline (`initiate` → `goToConfirm` → `submit` → background mining wait +
`WithdrawalTrackingService`) without changes. This 2026-06-19 update is a SwiftUI and TypeScript redesign
of the three withdraw screens onto the send visual language, with the recipient an L1 address (not a
contact) and Token (BOLD) / Network (Ethereum ERC20) rows on the cards. The recipient screen
(`OnchainWithdrawContentView`, using `useWithdrawIntegration`) splits the legacy combined
picker and form: **`.recent`** (frame 02) is an introductory "Paste or type an address" gradient-circle card
(`icon-eth-line`) → the form, the recent named wallets list (the `recentWithdrawWallets` memo,
deduplicated from `l1WalletContacts` and past deposits; tapping the row body skips the form and opens the
amount step, and each row has a 16pt `icon-edit-line` pencil that opens **`.edit`** and a 16pt
`icon-delete-bin-line` bin in `accentPink` → the remove sheet), an "or" divider, and a "Connect your
mobile wallet" card (`icon-mobile-download-line`) → the picker; **`.form`** (frames 03/04, a
`startMode="form"` entry used by the chat-bubble Withdraw action and the connect-wallet action) is
"Paste or type an address" — a "Wallet name" field + an "Address" field (`icon-qr-scan-line` shown
as decoration, scanner deferred; `icon-file-copy-fill` pastes) with Back and Continue buttons and no
amount, network, or estimated time; **`.edit`** is the same form view retitled "Edit wallet" with a Save CTA,
prefilled from the selected row. Save calls
`onEditWallet(originalAddress, provider, provenance, address, alias)` → `updateSavedL1WalletContact`
→ `ContactStorage.updateL1WalletContact` (rewrites the saved contact in place, records an address
edit's prior address in `replacedAddresses`, or creates a fresh `saved-recipient` row when only
deposit history provided the edited row; a collision with another saved row throws an error that appears in an
alert) and returns to `.recent` without advancing to amount. The delete button opens a "Remove {name}?"
confirm sheet over the picker. The `floatingSheet` custom overlay has an `accentPink`-tinted bin badge,
read-only name and address fields, and Cancel and Remove buttons. Remove calls `onDeleteWallet(address, provider)` →
`deleteSavedL1WalletContact` → `ContactStorage.deleteL1WalletContact` and immediately changes to a
transient green-check "Address removed successfully" card (auto-dismissed after 2s). The removal is
a **soft delete**: the contact survives as a tombstone (`ContactL1Wallet.deletedAt`, created fresh
for a deposit-history-only row) because deposit records are immutable and independently supply the
recents. A hard delete would allow old deposits to recreate the row. `deriveRecentWithdrawWallets`
suppresses deposit-record copies of replaced addresses so an edited address does not reappear,
skips tombstoned contacts, and suppresses deposit copies at or before `deletedAt` (a newer deposit,
or a manual re-save/edit, via `mergeL1Contacts`' activity-newer-than-removal rule — legitimately
restores the wallet and retains its label). `isPaymentContactEntry` also hides tombstones from the contacts
directory. Hosts refresh the `recentWallets` prop through the `onRecentWalletsChanged` callback.
The edit-form save and named form-submit save also call this callback; previously, their changes reached the
list only after a deposit-triggered refresh. Changes between `.recent` and `.form` or `.edit` animate as a
horizontal nav-push — paired `.move(edge:)` slide transitions (recent from the leading edge, form
from the trailing edge) wrapped in the existing `withAnimation`, replacing the default
fade and resize so the transition matches the flow's other overlays. Continue calls
`onSubmit(address, alias, provenance)` → `initiate`, which opens the Withdraw Funds `amount` step. If
the user named the wallet, it also persists it through `upsertSavedL1WalletContact` (provenance
`saved-recipient`, provider `manual`) so it appears under "Recent" next time. Returning from the
`amount` step shows the recipient screen, which remains mounted under the opaque amount
overlay (`handleOnchainWithdrawSubmit` no longer hides `OnchainWithdraw` when advancing to
`amount`). `handleWithdrawBack` hides Withdraw Funds and shows the recipient screen without remounting it.
This avoids a slide from the right and a one-frame display of the Send page. `ModalContainerView`
animates on every false-to-true change, so remounting would slide the picker over the underlying page. It
retains its last view, either the recent picker or the typed or prefilled form, in SwiftUI `@State`,
and the prefill is not cleared on advance. The picker is hidden only when advancing past `amount` to
`confirm` (`handleWithdrawAmountEntered`), invisibly under the still-covering overlay, and re-shown
(also invisibly) when returning from `confirm` to `amount`. Completing the withdrawal through
`handleWithdrawDone` therefore shows the Send page without briefly showing the picker. The flow remains `active`
throughout, so the Send page does not appear during the flow. The "Connect your mobile wallet"
picker (frame 05) **reuses `NativeReceiveWalletPickerView` verbatim** (its title is already "Connect
your\nmobile wallet") and, as of 2026-06-30, runs the **live Reown/WalletConnect connect** on the
send side too. The removed stub only prefilled the wallet name in the manual form. Tapping a wallet
uses the same global `useWalletConnect` context as the deposit and Receive-from-Eth flows to open
the external wallet, read the connected account,
and use it as the withdrawal **recipient**: `handleWalletPickerTap` (mirroring
`useReceiveFromEth.handleWalletTap`) clears any stale session, sets the deep-link return flag, and
calls `connect(wallet)` without waiting. The synthetic "Wallet Connect" row opens the AppKit modal through
`connect()`. Selecting an already connected wallet, marked through `isConnected`, reuses its
cached address without another connection request. The picker remains visible while the external wallet is in the foreground
(no intermediate spinner, as in the deposit flow); a `prevConnectionStatus`-ref auto-navigate effect
in `useWithdrawIntegration` watches for the not-connected-to-connected transition. It applies only to the
instance identified by `connectInitiatedRef` and while the picker remains visible. When connected, it
opens `.form` with the address prefilled and provenance `deposit-attested`. It uses the same prop
order as the recent path: one update sets the prefill and hides the picker to show `OnchainWithdraw`,
and the next frame changes `startMode` from recent to form. Coinbase uses
AppKit's `CoinbaseConnector`, which returns an account like the WC-v2 wallets (the deposit flow's
EIP-681 path is a deposit-only amount-prefill choice, not an address-retrieval limitation). The
connection opens an external wallet that returns the app through the bare `zkmoney://`
redirect. Expo Router resolves this to the default Home tab, which would close the **Send tab** mount.
The Receive-from-Eth flow has the same issue. The connection sets a module-global flag
(`src/wallet/pendingWithdrawReturn.ts`) that stores the **target route**. After the Receive-from-Eth check,
`app/+native-intent.tsx` reads it during its TTL and redirects the return to that route:
`/payments` for the Send-landing mount (which passes `returnRoute="/payments"` to
`WithdrawFlowNative`); the Home-tab mount omits `returnRoute`, since its bare return already
resolves to Home. The out-of-React `redirectSystemPath` redirect is not sufficient by itself because
MetaMask does not reliably call it again when returning to the foreground. This left the user on the
default Home tab before the 2026-06-30 fix. The connection path also selects the tab from React.
`landConnectedRecipient` navigates to the explicit `(tabs)` group path (`/(tabs)/payments`, built
from `returnRoute`), not the bare `/payments`, which is the canonical URL the deep-link redirect
uses but does not programmatically select a NativeTab. The codebase selects tabs only through
`/(tabs)/…`. This navigation runs when the connected address arrives, which is also when the recipient
form opens, so the user returns to the flow's tab even if the deep-link redirect did not run. The
redirect remains for an immediate route change and for returns before the connection completes. The
flag is not cleared after its first use, matching `pendingReceiveEthReturn`, because one connection
can produce several `zkmoney://` foreground events. Clearing the first would send a later event to Home.
The flag is cleared when the withdrawal flow opens or closes and when the Home deposit flow opens.
`openDepositFlow` clears it with the Receive-from-Eth flag, so a stale withdrawal flag cannot redirect
the Home flow's identical `zkmoney://` return. The TTL provides a final limit. Opening withdrawal
also clears the Receive-from-Eth flag so a stale receive flag cannot redirect an active withdrawal.
The native-intent handler checks receive first, so the reverse case needs no additional clear.
`WithdrawFundsContentView` was rewritten to use the same layouts as the contact-send sheets. Its subviews
are copied into the Withdrawals folder rather than imported, so changes cannot affect the shared contact flow.
**amount** (08/09) is the single glass "Send ↗" card over an unsigned `$amount` and a `Balance: $X` /
`MAX` row + a Token/Network hairline card + `$10/$25/$50/$250` chips + the system decimal-pad + a
"Send money" CTA (overspend → pink amount + "You don't have enough balance." + no-op CTA);
**confirm** (10) is a floating sheet — "Confirm details" + back chevron, a "Send to"
gradient-bordered address card, a Date/Fees(Free)/Estimated time/Amount table, the Token/Network
card, and "Confirm & Send". Two behaviors match the send flow. **(1) The cancel countdown** (frame
11, reworked 2026-06-29): "Confirm & Send" calls `startWithdraw`, which starts `submit()`. It
synchronously changes to `sending` and shows the gradient "Cancel (Ns)" button. Using the paylink
create and claim cancel model (§3.4), the countdown is a **SwiftUI-local fixed 40-second proving
estimate** — a `@State` `Timer.publish` in a private `WithdrawCancelButton` (mirroring
`PaylinkProvingSheet`), not the old per-second `cancelCountdown` prop sent from TypeScript. It **pauses
while the native passkey or WebAuthn modal is open**. A new `signing` bridge prop passes the
`provingProgress` `signing-start` and `signing-end` events and is read as `paused`, so time spent on the manual
signature is not counted. The spinner continues after 0; the label changes to "Cancel", and the
`RotatingSpinnerIcon` continues turning. The countdown affects only the display. The modal
changes to the in-flow `detail` step only when the L2 burn is submitted. The
`stepRef`-checked `submit` transaction hash now changes to `detail` instead of the old dismiss-to-home `success` state.
The timer never changes the state. This replaces the earlier fixed 5-second window, which removed the cancel
button after 5 seconds regardless of actual proving time. Cancelling aborts proving off-chain through
`cancel()` (`useInFlowCancel` → `wallet.requestLocalCancel`). **(2) An in-flow sent detail**
(product decision: actively tracked, replacing the old return to Home; frames 12 and 13): the
`detail` step renders a sent-transfer sheet ("Sent ↗" pill + `$amount` + "Send to" card +
Date/Fees/Estimated time + Status + Token/Network) whose Status comes from the active
`WithdrawalRecord` via a `WithdrawalStorage.onListChanged` subscription in `useWithdrawIntegration`
— phase `done` → green "Completed", `failed` → "Failed", else an amber spinner + a best-effort ETA
(`etaText`, e.g. "~15 minutes"; there is no authoritative remaining-time source, so the precise "3
minutes…" countdown is not implemented). "Cancel transaction" (pending only) calls `withdrawFlow.cancel()`
in either `sending` or `detail`. It aborts off-chain if the burn has not been submitted.
Otherwise, it uses the existing `onTooLate` "already sent — view in Activity" path. On-chain replacement cancellation
is implemented in the Activity transaction detail through `useActivityRowRemediation`. The flow handles cancellation before submission,
and Activity handles it after submission. The Send page's "To an Ethereum address" card opens this
picker **in place** (`PaymentLandingScreen` mounts its own `WithdrawFlowNative` in the send variant
and calls `withdrawRef.openSendToL1()` directly), matching Figma frame 01 → 02. This in-page mount
(2026-06-30) replaced navigation through `router.navigate("/(tabs)/")`,
`onWithdrawFlowStart`, and the Home-tab `WithdrawFlowNative`. That path showed the withdrawal screens on
Home, so closing them returned to Home instead of Send and changed tabs instead of showing the flow within the page. The recents list is
shared via the extracted `deriveRecentWithdrawWallets(l1WalletContacts, sipaRecords)` helper
(`src/wallet/recentWithdrawWallets.ts`) so the Send-landing and Home mounts show an identical
"Recent" list. The card skips the legacy Deposit/Withdraw chooser sheet
(`NativeOnchainTransferSheetView`), which was obsolete on the send side (deposit is available from the
Receive landing's "From an Ethereum address" card) and has been **removed**; the bottom-sheet
`AddressEntrySheet` (mounted in `WithdrawFlowNative` but never opened by the current path) was also
removed in the unused-screen cleanup. The contact-chat "Withdraw" CTA on the Send and Receive pages
for an L1 wallet contact, `handleContactWithdraw`, still changes to the Home mount through
`onWithdrawFlowStartForLinkedWallet`; this update does not move it to an in-page mount. The bottom tab
bar is hidden over the whole flow by whichever screen hosts the active mount; `WithdrawFlowNative`
reports its open state through `onActiveChange` and does not call `setTabBarHidden` itself. A second
state writer previously ran concurrently with the host effect and left the bar visible over the withdrawal screens. On the Send
page, `withdrawActive` is included in `PaymentLandingScreen`'s
`paymentsOverlayHidesTabBar` effect alongside the other in-page overlays; Home keeps its own
`WithdrawFlowNative` (for the Home contact-chat Withdraw and the cross-tab Activity linked-wallet
entry `onWithdrawFlowStartForLinkedWallet`) and includes `withdrawFlowActive` in the Home
single-writer effect's `shouldHide` alongside the deposit / connect-wallet / top-overlay states.

**Linked-wallet contact identity + labels (2026-06-25).** An L1 (`ethereum-l1`) wallet contact is
the bridge counterparty shown on deposit/withdrawal rows, in the contacts list, and as a
contact-chat. Previously `ContactStorage` keyed L1 contacts by `(provider, addressLower)`
(`sameL1WalletIdentity`), so the same address saved manually for a withdrawal
(`upsertSavedL1WalletContact`, provider `manual`) and later attested by a deposit
(`upsertDepositL1WalletContact`, the real wallet slug or `unknown`) created **two** contacts: a
visible duplicate in the directory, and a deposit labelled "External Wallet" instead of the user's
saved name, while the withdrawal used `WithdrawalRecord.recipientAlias`. Now
`sameL1WalletIdentity` treats a **generic provider** (`unknown` / `manual` / empty) as a wildcard:
same-address rows merge when either side is generic, while two different real slugs
(rainbow vs metamask) still stay distinct. The shared `mergeL1Contacts` keeps the **user's saved
label** instead of an automatic provider name or the "External Wallet" placeholder (`mergeL1Name`), updates the
merged row to the real provider slug (`mergeProvider`, canonicalizing an all-generic pair to
`"unknown"` for a stable row id), and keeps the stronger provenance. A user-chosen label is stamped
`userLabeled: true` on `ContactL1Wallet` (by the withdraw-form save and the recents edit form),
which `mergeL1Name` uses as the user-label signal and `mergeL1Contacts` preserves
through merges — the provenance-only rule kept a label for exactly one deposit merge (the merge
updates the row to `deposit-attested`, after which the next deposit replaced the wallet name again). Rows
written before the flag keep the saved-recipient-provenance fallback. A user removal from the
withdraw picker soft-deletes the row (`ContactL1Wallet.deletedAt` tombstone — see the withdraw-flow
section for why); `mergeL1Contacts` clears the tombstone when the merged activity is newer than the
removal, and `updateL1WalletContact` treats only current rows as address collisions. An edit to
a tombstoned address merges the tombstone and inherits its `replacedAddresses` instead of
throwing. The provider-matching rule is factored into one `l1ProvidersMatch` helper shared by
`sameL1WalletIdentity` (dedup-on-write) **and** `matchesIdentity` (the `removeEntry`/`modifyEntry`
targeting): both wildcard generic providers, so a delete whose target provider came from the source
deposit record (often `"unknown"`) still finds the merged row after its provider changes to
a real slug. Without that symmetry, the delete silently does nothing. A one-time `doLoad` reconciliation
(`reconcileL1Duplicates`) merges any pre-existing duplicates on next launch (two
genuinely-different real providers survive it). On the display side a known wallet now shows its
**label** everywhere — the contacts list row (`ContactRowView`, label over the muted address; an
unknown wallet shows the truncated address + an "Ethereum wallet" subtitle), the contact-chat title
(`PaymentContact.handleName`/`handleSuffix`, gated on `hasUserLabel`), and the transaction-detail
identity card (`ActivityTransactionDetailSheet.identityValue`, which prefers `contact.name` for L1
over the raw-address `displayHandle`) — falling back to the raw address only for an **unknown**
wallet (no label, or the "External Wallet" placeholder). The deposit's row + detail
counterparty/Account now resolve the saved label by funding address
(`fundingFromAddress ?? walletAddress`) against the contacts directory — `enrichTxDetailWithContact`
overrides the deposit counterparty for a labelled L1 contact (and rewrites its detail rows to the
withdrawal layout — see "Simplified deposit tx-detail" below), and a `resolveWalletLabel` pass supplies
the activity/home list rows (`transformDeposits` / `transformInFlightDeposits`) — mirroring the
withdrawal's `recipientAlias`, so a deposit from a saved wallet reads with the user's label.
`isRealWalletLabel` (mobile) / `isUserLabel` (front-core) share the "not empty, not 'External
Wallet'" rule across both layers. `upsertDepositL1WalletContact` runs the funding wallet's reported
name through `normalizeWalletName` (mobile `wallets.ts`) before it becomes the label, stripping the
decorative emoji some wallets put in their WalletConnect peer name (Rainbow reports "🌈 Rainbow") so
the saved contact reads "Rainbow"; `walletProviderSlugByName` shares the same normalization so an
emoji-prefixed name still resolves to its real slug. **Mint-funded deposits → "Faucet"
(2026-06-25).** A deposit funded by a token mint uses the **zero address** as its
on-chain funder — the ENS-gateway Transfer scan reports the ERC-20 mint's `from`, which is `0x0`
(40-hex). The zero address passes viem's `isAddress`, so it previously persisted as an invalid
"External Wallet" L1 contact and appeared as "External Wallet" or a truncated "0x000…" on the deposit
row, tx-detail sheet, contacts list, and post-deposit wallet thread. Now the shared `isZeroAddress`
helper (`@obsidion/front-core`) is used everywhere the funder appears: `upsertDepositL1WalletContact`
/ `upsertSavedL1WalletContact` skip the write (no mint contact is ever stored),
`isPaymentContactEntry` filters any already-persisted zero contact out of the directory (and thus
out of `resolveWalletLabel` / contact resolution), the deposit row (`transformDeposits` /
`transformInFlightDeposits`), the deposit tx-detail (`buildDepositDetail` — counterparty + Account
read "Faucet", the zero "Address" row is omitted), and the post-deposit wallet thread
(`walletThreadContact`) all render **"Faucet"**, and `enrichTxDetailWithContact` short-circuits for
a zero-address counterparty so no stale contact can re-attach the placeholder. (Distinct from the
P2P-receive "Faucet" label on a zero-`from` `TokenTransaction`, which is handled in
`resolveReceiveCounterparty` — see the activity-feed paragraph above.) **Simplified deposit
tx-detail (2026-06-29).** The "Provider" row was removed from every deposit's tx-detail
(`buildDepositDetail`) — it duplicated the wallet name the "Account" row already shows. And a
deposit from a **known** (user-labelled) L1 wallet now renders the **same info rows as the matching
withdrawal-to-L1**: `enrichTxDetailWithContact` rewrites the labelled-deposit rows to
`Linked Wallet` (the saved label, replacing "Account") / `Address` / `Created on` /
`Transaction ID`, omitting the deposit-only "Status" row (the status badge at the bottom of the detail
card already conveys it). So a deposit from and a withdrawal to the same saved wallet read
identically (modulo the directional "Receive from" / "Send to" identity card). A deposit from an
_unknown_ wallet keeps its `Status` / `Account` ("External Wallet") / `Address` / `Created on` /
`Transaction ID` rows (only "Provider" is removed). **No brief "External Wallet"/$0 display on the
WalletConnect deposit (2026-06-30).** The receive-from-Ethereum flow pre-registers an
`awaiting_funds` placeholder (`registerAwaitingFundsDeposit`) the instant its stealth address is
generated — before a wallet is picked or an amount typed — so that record stores `walletName`
"External Wallet" and an empty amount. `DepositStorage.upsert(addr, patch, fallback)` only applies
`fallback` when it _creates_ a record, so the WC `sendDeposit` persist must include the authoritative
wallet metadata (`walletName` / `walletAddress` / `walletProvider` / `walletImageUrl` / the real
`l1TxHash` / `amount`) in the always-merged `patch` (2nd arg), not `fallback` — otherwise the
pre-existing placeholder kept "External Wallet"/"$0" the instant the deposit became visible
(`l1_pending`), only self-correcting seconds later once the gateway backfilled
`fundingAmount`/`fundingFromAddress` (resolved to the saved label via `resolveWalletLabel`).
`walletName`/`walletImageUrl` are added to the patch only when known so an undefined value never
overwrites the placeholder's; `fallback` is retained unchanged for the no-placeholder path (a deposit
never pre-registered).

The **Profile section** was redesigned (frames 7585-11951 screen / 7585-11952 QR sheet / 7585-11953
scanner) into the screen reached from the Home avatar. `ProfileTabContentView` moved the QR entry
out of the header into the **nav-bar trailing slot** (a 40pt purple→cyan gradient circle with the
exact Figma `icon-qr-code-line` glyph, gated on the user having a tag, → `onShowTagQR`; the old
in-header glass `qrcode` button is removed), the gradient avatar now renders the **handle's
initial** (falling back to the person glyph pre-claim) instead of `person.fill`, the support card
gained a **"More options"** section title (alongside the existing "Socials" card), and a destructive
**Log out** button (pink-tinted card, `AppTheme.accentPink` on `pinkSurface`) was added at the
bottom → the existing `onResetTap`, with a subdued **Full reset** text link beneath it → a new
`onFullResetTap`. **Log out reuses the reset machinery**: `resetApp()` (`src/utils/resetApp.ts`,
taking optional `{ title, message, confirmLabel, wipeIdentityMap }`) wipes AsyncStorage + the
master/Grumpkin Keychain slots + the PXE SQLite stores and reloads, but deliberately preserves the
passkey identity map and the iOS passkey, so the user signs back in with the **same passkey** (the
MSK is re-derived from the passkey PRF on next login) — Profile relabels the confirmation as "Log
out" / "You'll be signed out on this device…", while shake-to-reset and the boot-error screen keep
the default "Reset App" copy. **Full reset** calls the same `resetApp()` with
`wipeIdentityMap: true`, which additionally deletes the synced-Keychain passkey identity map (the
`credentialId → { usertag, l2Address }` user-tag map, via
`SecurePasskeyIdentityMap.deletePasskeyIdentityMap()`). This map is the only stored data that restores a
claimed @tag after a wipe, so its confirmation warns the user they may lose access to previously
claimed tags/accounts. It does **not** delete the iOS passkey credential itself (system-managed,
removable only from iOS Settings). The QR button opens the shared **"Share link to get paid" sheet**
(`QRCodeView`, hosted by `NativeQRView`), rewritten from the old full-screen avatar+QR+Share/Scan
screen into a **floating bottom-sheet custom overlay** — a dark scrim that dims the still-mounted
host behind it (Profile / Contacts / Home) plus a `SheetSurface` card (rounded on all corners,
floating above the bottom with side + bottom margins) that slides up and is drag-/scrim-dismissable,
mirroring the Receive-funds / onboarding sheets; its content is a "Share link to get paid" title +
"Scan to get paid by anyone, even if they are not on zk.money" subtitle, the `QRCodeCard` rendered
in its **inverted colorway** (a new `invert: true` option — **white** QR modules knocked out of the
brand gradient with the card's single gradient showing through behind both the QR and its footer,
matching Figma 7585-11952, vs the default gradient-modules-on-white card the paylink result screens
keep) at a coarser `correctionLevel: "M"` (the ~29-module grid the Figma shows, vs the default `"H"`
the paylink screens keep) plus an optional `onCopy` inline-copy affordance (default-off so the
receive/send paylink callers are unaffected), a glass **Share** + gradient **Copy link** pair (the
`icon-share-forward-2-line` / `icon-file-copy-line` styling from `PaymentLinkSuccessStep`), and a
**"Paying someone? Scan instead →"** CTA. **All three screens** (Home, Profile, and the Contacts
reuse on `PaymentLandingScreen`) now encode a **fresh single-use serverless handshake link**
(`{tag}.zk.money/connect#<packet>` — the §2.7 inline codec) generated for each display by
`useQRHandshakeShare`, which records the per-share `uuid` in `IssuedConnectStorage` for connect-back
matching (the alpha→redesign merge swapped the QR backend on Home + Profile; Contacts was migrated
to match, so the static `buildUserQRPayload` link is no longer rendered anywhere — that helper was
removed in the unused-screen cleanup). Copy/Share run in React via `expo-clipboard` / React Native
`Share`. The bridge (`NativeQRView`) removed the now-unused `userName` / `userHandle` props and the
`onHelp` / `onScan` events and gained `onCopy` (so alpha's handshake link is passed to the redesigned
card, with Copy copying the single-use link); `visible` controls the present/dismiss animation, but
all three mounts are now **conditionally rendered** — only when `useQRHandshakeShare`'s
`status === "ready"`, with a generation or error overlay (spinner or "Try again") covering the not-ready
state. The **same sheet is reused on Contacts**: the top-right QR button's `onShowMyCode` event
(previously declared in `ContactsView` but unused) is now passed through `NativeContactsModule` /
`NativeContactsExpoView` / `NativeContactsViewProps`, and `PaymentLandingScreen` mounts a
`NativeQRView` driven by its `currentUserTag`. The **scanner** (Figma 7585-11953 — the existing
`QRScannerView` AVFoundation scanner with torch + gradient corner brackets + animated scan line,
unchanged) is reached from the sheet's "Scan instead" CTA via `.fullScreenCover`; a scanned payload
on all three screens routes through `useQRHandshakeScan` (the §2.7 handshake `/connect#…` path
first, falling back to the bare-tag `openTag` handoff for a plain `*.zk.money` link). The lone
exact-icon exception is the small "Scan instead" arrow, which uses the SF Symbol `arrow.right` (no
`icon-arrow-right-line` asset exists yet).

All sheets use the same presentation style, based on one `AppTheme.sheetSurface` color
(`#212121`), a single drag-handle primitive (`SheetDragHandle`, a 64×4 white capsule at opacity
0.3), and a single 24pt corner radius across every presentation path. **Every product sheet floats**
— a bottom-anchored, all-corner-rounded card over a dimmed scrim with side + bottom margins; none
dock flush to the screen edge (product decision, 2026-06-23). Adoption paths, by how the sheet is
presented: **Floating overlays via `floatingSheet`**
(`Components/Modal/ConfirmationSheetParts.swift`) — the primary path for bottom sheets. The
`.floatingSheet(isPresented:dismissible:)` view modifier draws a dimmed scrim plus a bottom-anchored
`sheetSurface` card (24pt corners, 12pt side/bottom margins) with swipe-down-to-dismiss: a downward
drag past a distance/velocity threshold dismisses, else the card returns to its original position, and the scrim
lightens as it's pulled (`dismissible: false` freezes it, e.g. mid-proving). Content must hug its
height and must not self-draw a background — the modifier draws the card. Used by the
request/transfer detail sheets (`ContactChatDetailSheet`), the contact profile sheet, the paylink
confirm sheet, and the deposit confirm sheet; the request confirm modal uses the same pattern
implemented directly in `ContactAmountFlowContentView` (it predates the modifier and has extra
state-coupling). This path exists because iOS 26 cannot float a system `.sheet`: the OS keeps a
Liquid-Glass platter behind every `.sheet` that `presentationBackground(.clear)` only reveals (the
background composites in front of the glass, not instead of it — a `.red` background fills solid,
`.clear` shows the glass through). **Custom-overlay sheets via `SheetSurface`** (the onboarding
sheets, Receive, AddContact, OnchainTransfer, the QR-share sheet) wrap their content in the
`SheetSurface` base (`sheetSurface` card + 24pt corners + drop shadow; the slim handle is opt-in via
`showsHandle`, defaulted on but passed `false` by every sheet with no drag gesture, per the
ULT-391 review rule that a visible grab bar requires a drag gesture: the OnboardingV3 Welcome sheets, the
RequestPay review sheet, and the paylink-claim confirm sheet) and add side (12pt) + bottom
(`safeAreaInset + 12pt`) margins in their scrim/slide-up host so the card floats. Its `corners`
parameter is `.all` (the floating default) or `.top` (square bottom, for a flush-docked card) —
`.top` is no longer used by any product sheet now that all sheets float. **Docked system `.sheet`
via `appSheetPresentation(detentHeight:interactiveDismissDisabled:)`** (the delete-confirm,
CancelConfirm) — secondary confirmations nested _inside_ another floating sheet, presented at the
window level as docked sheets (`presentationBackground(sheetSurface)` + 24pt corners + hidden
indicator + own `SheetDragHandle`); they stay docked because floating them would require hoisting
their presentation out of the parent overlay. **Native-ExpoView-hosted sheets**: EditTag and
PaymentLink draw their own all-corner `sheetSurface` card and float it (their host body draws the
scrim + slide-up + side/bottom margins). ActivityTransactionDetail now wraps its content in
`SheetSurface` and floats it as a bottom-anchored card over its own scrim — a slide-up driven by
`onAppear` (it starts presented under Xcode Previews, gated on `XCODE_RUNNING_FOR_PREVIEWS`, since
the snapshot precedes the entrance animation), drag- and scrim-dismissable, using the same implementation as the
QR-share and Receive-detail sheets. The earlier full-height card with only its top corners clipped was removed.
Because a detail sheet's content has variable length, it also **limits its height and scrolls**: the card fits its
content up to `capHeight` (= screen − top/bottom safe areas − 32pt), measured via a
`ContentHeightKey` PreferenceKey + `.frame(height: min(content, cap))`; beyond the cap an inner
`ScrollView` displays the remaining content. An optional `topAccessory` (the back button) appears in a **blurred top
overlay** (`ultraThinMaterial`, gradient-masked to fade to clear at its bottom edge) drawn _over_
the `ScrollView` — not an opaque bar; the content is top-padded by `topInset` so it starts below the
button and scrolls _underneath_ the frosted strip, which keeps the button legible over whatever is
behind it. The blur is **scroll-triggered** — its opacity is 0 at the top (a clean, blur-free
initial state) and increases to 1 over the first ~16pt of scroll, so it appears only once content
moves under it. The inner scroll and the drag-to-dismiss are coordinated by sharing the
**same UIKit pan**: a small `UIViewRepresentable` (`SheetScrollDismissBridge`) placed in the scroll
content's background locates the backing `UIScrollView`, sets `bounces = false` for only that
one scroll view with no global side effect, adds a target to the scroll view's _own_
`panGestureRecognizer`, and observes `contentOffset` through KVO. This avoids SwiftUI's gesture and scroll
arbitration because `.simultaneousGesture` on a `ScrollView` is unreliable and the scroll view intercepts
it. With bounce disabled, a further downward pull at `contentOffset.y <= 0` moves the sheet
without a jump by using a translation starting point captured when dismissal begins. It dismisses past a distance
threshold or a **projected-end** threshold (`translation + 0.5·velocity > 200`, reproducing
SwiftUI's `predictedEndTranslation` so a normal flick dismisses); mid-content the same pan
scrolls. It works whether or not the content scrolls — the scroll view's own pan is inert when the
content fits, so the bridge uses its own pan. The KVO offset also determines the blur opacity. This whole
cap, scroll, blur, and dismissal interaction is implemented by the reusable **`ScrollableSheetBody<Content, TopAccessory>`** (in
`Components/Modal/ConfirmationSheetParts.swift`, next to `SheetSurface`). It remains there instead of in a
new file to avoid a `generate.rb` preview failure. Use it inside a `SheetSurface`, bind the
host's `dragOffset`, pass `onDismiss` (the host's `animateDismiss`) and an optional `topAccessory`;
the host still implements the scrim and slide-up animation. It is used by `ActivityTransactionDetailSheet` (with a
back-button accessory) and `AddContactSheet` (no accessory, through the `TopAccessory == EmptyView`
convenience initializer). This also fixed AddContact's unhandled inner-scroll and drag conflict and
made its card size to short content instead of always filling 92%. Other floating sheets size to their
content and don't need it; the `floatingSheet`-presented detail sheets would need their drag model
reconciled first. The transaction-detail sheet was additionally restructured onto the **unified
detail layout** shared with `ContactChatDetailSheet` / `WithdrawFunds.detailSheet` (frames 7585-9703
pending / 7585-9891 completed): a top-left back button, a kind-driven status pill ("Sent ↗" for
send/withdraw and outgoing paylinks, "Received ↙" for receive/deposit, gold "Requested" for incoming
requests), the signless amount (struck through on a cancelled/failed terminal), a gradient-bordered
identity card ("Send to" / "Receive from" / "Request from" — tappable → `onShowContact` when a
contact resolves; omitted for paylinks), a hairline Date / Fees / [Estimated time, bridges] /
[Transaction ID + explorer glyph] / Status card (Status = amber spinner + ETA while pending → green
"Completed" → pink "Failed"/"Cancelled"), a Token/Network card on bridge (deposit/withdrawal) kinds,
and a kind-driven bottom action (cancel-reclaim / cancel-request / accept-decline /
view-on-etherscan / in-flow remediation "Cancel transaction" pink capsule). The Transaction ID row
(on both this sheet and `ContactChatDetailSheet`) is a tappable block-explorer link matched to the
layer of the displayed hash — Aztec Scan (`tx-effects/<hash>`) for L2 txs, Etherscan for L1
(sweep/recovery/release) txs, via the NETWORK-aware resolvers in
`wallet-mobile/src/utils/explorer.ts`; the share glyph renders only when a link exists (rows whose
identifier is not an on-chain transaction, such as a request or pre-submit synthetic row, remain plain text). The link is included in the
wire format as a per-row `url` on the info-row DTO or `explorerUrl` on chat-message DTOs and passed to
React (`Linking.openURL`) through each interface's `onOpenExplorer` event. The old title header,
hero icon, information table, and multi-step L1↔L2 progress tracker were removed. Bridge progress is now
shown in the single Status row (product decision, 2026-06-23). The sheet previously used a
custom `#0D0B17` and purple radial-gradient background, but now uses `sheetSurface` like the other sheets. The `ActivityTxDetailHeader`, `ActivityTxInfoTable`,
`ActivityTxPaymentTracking`, the progress-ring/loading-bar, and the Pending/Successful/Failed status
pills were removed in the unused-screen cleanup because the sheet did not use them. The Cancelled and Replaced pills
are retained. **Sheet dismissal controls use one back-button
glyph** (product decision, 2026-06-29): every sheet's leading top-left control is the app-wide
back arrow — a `GlassCircleButton` wrapping `BackArrowShape` (13×11.25, white) with accessibility
label "Back". It replaces the previous mix of close (×) icons, so all sheets behave consistently even
where the control dismisses the sheet rather than returning to a previous step. `ConfirmationSheetHeader`
therefore moved its glyph from a trailing × to a leading back arrow and updated its consumers
(the contact-profile, deposit-confirm, paylink-confirm, and ContactChat-legacy sheets) in the same change;
the directly implemented top-left × buttons on `ContactChatDetailSheet` (unified),
`ActivityTransactionDetailSheet`, and `WithdrawFunds.detailSheet` were swapped to the back arrow,
and `ReceiveDetailSheet` (already a back arrow) had its stale "Close" label corrected to "Back".
Full-screen pages where "back" is semantically wrong (onboarding/story welcome + verify screens, the
QR scanner) keep their exit/close (×) affordance, and the `ActivityTxDetailHeader` (now removed)
needed no change. New bottom sheets should use `floatingSheet`.

**Unified error modal (ULT-391 screens 27/29/35).** User-facing errors are shown through one app-wide
modal instead of per-screen `Alert.alert`s and raw red overlay text: a **`NativeErrorModal`** Expo
view (`Screens/Shared/ErrorModal/` + `Bridge/Shared/NativeErrorModal*`) mounted once by
`ErrorModalHost` in the root `app/_layout.tsx` (the `PaylinkClaimMount` precedent). Any TS catch
block calls `showErrorModal({title, message, detail, context})` through the module-level emitter in
`src/errors/errorModal.ts`, so call sites need no context or provider. The card always shows **OK** and shows
a **Report** button only when the payload sets `showReport: true`. This is disabled by default, so the
known templates do not show it. It is reserved for templates that request it or for unknown and unexpected
errors. Report pre-fills a diagnostic payload (title/message/context/timestamp/app version/network)
into the system share sheet through `src/errors/shareErrorReport.ts`, which is also connected to the
Home balance-error banner's Report button. Adopted so far by the Receive-from-Ethereum and SIPA
deposit flows at their error `Alert.alert` sites and by generic paylink-creation failures in
`SendFundsLinkNative`. The paylink form's inline red area remains reserved for validation before dispatch.
Confirmation-style alerts with button callbacks, such as reset-app, must not use this modal because it
does not provide confirm or cancel actions. Errors raised before the host mounts are
buffered and flushed on mount, and concurrent errors queue behind the visible card (Alert.alert
semantics) instead of replacing it; boot keeps its own `NativeBootLoadingView` UI.

**Unclaimed-paylink detail + cancel-from-history (2026-06-26).** Tapping an outgoing "Sent via link"
row in the transaction list opens `ActivityTransactionDetailSheet` in its paylink form (Figma
8233-7531). `buildPaylinkHistoryDetail` creates it from the row's `paylink` data
(`NativeSendFundsLinkSuccessDetail`, claim URL, suffix, and lifecycle). The differences from
the unified layout are a centered **"Sent via link"** title alongside the ✕ (the only kind that has
a header title), the **"Sent ↗"** pill (not the old "Payment link" 🔗 chip), a restyled share block
(`ActivityTxPaylinkShareSection` — underlined claim link + `icon-file-copy-line` glyph over an
outline **Copy link** + gradient **Share** pair at h38, using the same Figma glyphs as the
receive-money-link result; the earlier QR overlay on tap was removed here — the create-time
`PaymentLinkSuccessStep` still shows the QR), a details card of **Date / Amount (unsigned) /
Validation** (the bound email/zk recipient when protected; Note + Expiry-duration rows are omitted
because neither is persisted on the paylink row — product decision, 2026-06-26), and a
lifecycle-driven Status badge (a static gold "Pending" dot while awaiting claim → green "Claimed" →
pink "Refunded", read from the paylink's `expirationStatus` rather than the create-tx's success
state). The modal is currently **view-only** and shows Copy, Share, details, and status without a bottom action.
**Cancel from history is deferred pending a contract change (decision 2026-06-26).** The
refund-from-history components are implemented but disabled. `PaylinkRefundController`
reconstructs the complete `PaylinkParams` from the stored claim URL via
`PaylinkService.parsePaylinkUrl`, using the same decrypt-from-backend path as the claim flow and requiring
no extra persisted fields. It then selects `refundPaylink` or `refundPayment` from `params.paylinkType`,
shows refund proving as the sheet's "Cancelling link…" `inFlightStatusView`, and dismisses at
Mining. The `onCancelReclaim` bridge event and the sheet's `cancelReclaim` "Cancel link" bottom
action also exist but are not mounted or emitted. The limitation is that the escrow only lets the sender reclaim
when `now < from_claimable` (`refund_pre_claim`) or `now > until_claimable` (`refund_post_claim`),
and the create flow sets `from_claimable = creation` — so a depositor can only reclaim an
_unclaimed_ link **after it expires**, never while it's still active (what the Figma's "Cancel link"
depicts). The claim-window timestamps are not persisted or included in the link URL, so expiry isn't
detectable by the client either. The create-time reclaim CTA on `PaymentLinkSuccessStep` was
**removed** for the same reason — a newly created link is always active, so it cannot be reclaimed —
though the underlying `SendFundsLinkNative` refund handler, which hardcodes `gracePeriod=true`,
remains implemented but is not shown. When the contract supports cancelling an active link, enable it by
emitting `bottomAction: "cancelReclaim"` in both `buildTxDetailDTO`s, routing paylink rows to
`PaylinkRefundController`, and checking `gracePeriod` again. See the header of
`src/components/PaylinkRefundController.tsx`.

**Clipboard handling.** Bearer values, including paylink claim URLs that can claim a direct paylink
and one-time L1 receive addresses, are copied only through the `SecureClipboard` native
Expo module (auto-copy-on-create and the explicit Copy buttons alike), which calls
`UIPasteboard.setItems` with `localOnly` and a short `expirationDate`. By default, values do not sync to
Universal Clipboard and are removed after the expiration period. The TypeScript wrapper
`setSecureClipboardString` sets both defaults, and callers can override them when cross-device sync is required.
The `expo-clipboard` JavaScript API cannot set either option. The sanitized benchmark-export copy
is the one documented exception.

**Payment-requests UX (2026-07-07): Home card + row actions.** `HomeRequestCard` (new SwiftUI view
in `HomeGetStartedView`, between the balance section and the transactions card) shows the newest
pending, non-expired incoming request — gradient-border card, `@tag`, created-at date, signed
amount, a gold "You owe" badge, and Decline/Send buttons — via a new `latestRequest` JSON prop
(`{id, tag, timestampMs, amountFormatted, avatarColorHex}` or null) and an
`onRequestCardAction {id, action}` event on `NativeHomeViewProps`. `transformPaymentRequests` / `transformPaidLinkRows`
(`src/utils/requestRows.ts`, decorating front-core's shared `buildRequestRows` / `buildPaidLinkRows` projection —
admission, labels, amounts — with the native avatar and action descriptors) populate the
`actions`-bearing wire format described above at runtime:
an incoming contact request gets Decline/Send, an outgoing contact request gets Cancel/Remind, and
an outgoing link request gets Cancel/Share, feeding both the Home Pending tab (merged into the
in-flight SIPA-deposit + withdrawal rows) and the Activity merged list. Fulfilled outgoing links stay in that list as a Paid row (no actions) showing what actually arrived — the verified receive's amount, else the SIPA deposit's net, else the requested amount; the matching verified receive and any request-linked SIPA deposit are omitted, except a `recoverable` deposit, which keeps its row because it carries the only recovery affordance. Tapping a Paid row opens the tx-detail sheet as `paidRequestLink` (Paid pill, **Paid by** identity). Cancel on a request row is a
local `RequestStorage` flip only (no cancel signal exists in the XMTP codec); Remind re-`announce`s
over the existing `RequestDelivery` seam and shows an optimistic "Reminder sent!" result sheet
(delivery is best-effort and reports nothing, so the confirmation fires as long as the request still
exists); Share re-mints the link fragment via `encodeRequestInline` from the row's persisted fields
(`buildRequestShareUrl`) rather than storing the original URL. **Deviation from the design's
original decision 3:** sent-paylink pending rows show Cancel only when
`expirationStatus === "Expired"`, not for every pending row as originally specified. The escrow only
accepts a sender reclaim once the claim window has closed (see the cancel-from-history paragraph
above: `refund_pre_claim`/`refund_post_claim` are timestamp-gated and a link is never reclaimable
while its claim window is still open), so a non-expired row has no on-chain path to cancel
regardless of what the UI offers; Share stays available on both "Awaiting claim" and "Expired" rows.

**`NativeRequestPay` review sheet.**
`modules/native-ui/ios/{Bridge,Screens}/Payments/RequestPay/`, hosted on `PaymentLandingScreen`, is
the single review sheet for every "Send" on a request. It changes the existing link handling
(`PaymentRequestClaimMount`, `?openRequest=<fragment>`) to open the sheet at review instead of the
send overlay for a fixed-amount link (any-amount links keep the existing amount-entry flow, since
the sheet has no amount input), and adds a new `?openRequestId=<id>` entry for a stored incoming
request resolved from `RequestStorage` by the Home card / Pending / Activity row Send actions. A
third entry opens the sheet in place: tapping an incoming-request bubble in the contact chat calls
`onIncomingRequestTap` on `NativeContactDetailView` and runs the same stored-row open path with
`origin: "contactChat"`. The chat remains mounted beneath the sheet, so back, decline completion, and
success completion return to the chat without clearing route parameters or changing navigation. The
chat has no separate accept UI: `ContactChatDetailSheet` has no incoming-request variant, and both
accept and decline are available on the RequestPay sheet. It uses the same `usePaymentFlow` instance
as the send flow, not a second pipeline. Opening the
sheet calls `paymentFlow.startConfirm({mode:"send", contact, amount, fulfillsRequestId})`. This
starts the lazy confirmation check while the review state overlaps speculative preparation. Send calls the
confirm-tap handler, and `sending`/`success` reuse `PaylinkProvingSheet`/`PaylinkLinkReadySheet`. A
`requestPayReachedHandoffRef` in `PaymentLandingScreen` is set once `usePaymentFlow` reaches
`handed-off`/`success`; the sheet's Retry checks the ref first and, once set, exits the sheet
instead of resubmitting. Confirmation can be enabled again after a failure before the transition, but a
failure after the transition must not trigger a second send because the network may still include the transfer.

**Immediate decline, result sheet, and updates.** Decline has no confirmation step.
`useDeclineRequest` updates the stored row and then calls `RequestBroadcaster.signalDeclined` without waiting.
Both the Home card and row actions call this function. The resulting "Request declined" tile is
`NativeRequestResultSheet` (a neutral glass-circle X that fades in rather than sliding up,
auto-dismissing after 1.8s or on any tap, over the same `#030303@0.75` scrim as the RequestPay steps
so the transition does not change the background brightness). Its `"sent"` variant uses a generic success Lottie
and is also used by the Remind row action's "Reminder sent!" confirmation. The accept path's "Money
sent!" appears inside the RequestPay sheet's success step. A root
`RequestResultProvider` follows the `RefundFlowProvider` pattern. State, including title, variant, and a
monotonic `nonce`, is stored in one root context, but each tab renders its own native sheet. Home and
Activity each host their own `NativeRequestResultSheetView` rather than a single root-mounted
modal, keeping z-index and overlay ordering local to the screen that triggered it. Each `show()` increments
`nonce`, and both hosts use it as the view key (`key={nonce}`), so React remounts the sheet on every call.
Consecutive results each get a new auto-dismiss cycle instead of reusing an old native
view. `RequestStorage` exposes a change emitter, `subscribeToRequestChanges`, which emits after every
write. `usePaymentRequests` subscribes so the Home card and both row lists update on an XMTP
arrival and remove items after decline, fulfillment, or cancellation without polling.

#### 3.4.3 a1 gasless onboarding (client)

During first-run onboarding, the wallet registers the user's chosen label in oxide's `Registry` as the
required on-chain step between passkey creation and completion. The ens-gateway
`registerTag`/attest/`lookupTag` calls are gone (the availability probe reads `readUserByNameHash`
directly, §3.3, and there is no tag-less fallback). It is gasless, sponsored by `account-service`
(§3.5). `useOxideAccountRegistration` (`wallet-mobile/src/hooks/`) assembles the collaborators from
the resolved `OxideEnvTuple` (§3.2.1) — which requires the a1 shared block, included in both
`staging.json` and `dev.json` — and `startOxideRegistrationSession` (`@obsidion/front-core`,
`src/oxide/`) runs one on-chain phase: a single sponsored UserOp that deploys, claims, and
installs:

1. **Keys + prediction.** Derive the deterministic bootstrap EOA and stealth key from the wallet
   master secret, mirroring oxide's `account_keys.ts` (`deriveBootstrapKey` / `deriveStealthKey`;
   the stealth scalar is re-derivable, so it is not persisted), and predict the counterfactual
   `OxideAccount` from factory + bootstrap key. The account's bootstrap secp256k1 key authorizes its
   own UserOps while it has no r1 key, so onboarding needs no separate authority change.
2. **Batched claim UserOp.** Compose the wire nameHash `<label>.<ensDomain>` (§3.2) and build one
   ERC-4337 operation whose `executeBatch` includes `userSignup` and, when a device passkey already exists, a
   second `addAuthKey(r1Key)` self-call installing the stored passkey as the account's first r1 key,
   and a trailing `setData` self-call publishing the account's signed XMTP binding (§3.3) into its
   own KV slot under the pinned key, all in the same operation. It uses the stored key and an
   offline-derived envelope, so no signing prompt is required. When the account is not yet deployed, the operation
   also includes `initCode` targeting the Obsidion `OxideAccountFactory`, so the CREATE2 deployment,
   name claim, and key installation occur atomically in one operation. The whole batch uses one
   `callGasLimit`, raised above the `buildUserOp`
   default to cover the added KV write (Pimlico re-estimates and overwrites it at sponsorship; the
   self-mode dev paymaster echoes it, so it must still cover the real batch); the batch is atomic,
   so the Registry read after verification also proves the binding was stored. The `resolver` recorded
   into the signup's `User.resolver` is read from the current `Registry` value at claim time
   (`fetchSignupResolver`: `getResolvers()` → the record matching the live manifest's pool + fee
   store, the same `selectManifestSipaResolver` selection SIPA discovery uses) — never a pinned
   constant: resolver owners change with oxide redeployments, and an old owner persisted in
   the on-chain user record makes every subsequent resolve of that tag revert
   `Registry__ResolverNotFound`, unrepairable because the sponsorship allowlist admits no
   `updateUserResolver`. `account-service` signs the EIP-712 `NameClaim` domain and sponsors the op
   (the sponsor request includes a dummy k1-shaped signature so gas estimation simulates accurately);
   the client then copies only the four sponsored fields (`accountGasLimits`, `preVerificationGas`,
   `gasFees`, `paymasterAndData`) into its locally built operation. The sender, nonce, `initCode`, and
   `callData` remain the client's, so the sponsor can change the gas price for its own spend but cannot redirect
   the operation. The client derives the userOpHash through `EntryPoint.getUserOpHash` and signs with the
   bootstrap k1 key — validation runs before execution, so the r1 keys are still empty and the raw
   k1 signature is accepted. Bundling is async: `bundle` returns the `userOpHash`, and the resume
   tick below watches inclusion. Success is `Registry.readUserAddress(nameHash) == OxideAccount`
   (and, when an r1 key was sent, that exact key installed on it).

The onboarding process and its dependencies — the registration session + resume tick, the L1
reads, the
`account-service` client (`AccountServiceClient`, pure viem, five routes), passkey→r1
(`oxideWebAuthn`), and bootstrap or stealth key derivation (`oxideAccountKeys`) are implemented in
`front-core/src/oxide/` as one environment-independent implementation. Mobile accesses it through the
`front-core-mobile` wrapper. `AccountServiceClient` gates each mutating route with an attestation
over a service-namespaced preimage produced by an injected `AssertionProvider` — App Attest on
mobile, connected by `AccountServiceAttestClient` (which also registers the device's account-service key
once via `/attest/key` and persists it). Local sandbox pairs the backend's `IS_TEST_MODE=true` with
`EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true`, causing mobile to register a dummy account-service key
and skip native App Attest assertions for this client only; release config permits that bypass only
against private/local account-service URLs, and testnet/staging leave it disabled. The `userSignup`
encoders + `OxideAccount` reads come from `@oxide/l1-contracts` via the `l1-contracts-mobile`
wrapper, and a preimage-parity test compares the client hashes with account-service so the mobile
`viem` and backend `@aztec/viem` implementations remain consistent. An error from the
foreground session (`signDomain`, `sponsor`, or the bundle POST) leaves the user without a tag.
`resolveOxideRegistrationError` maps it to a specific message for offline, unreachable manifest,
sponsor or bundler outage, ambiguous propagation, or misconfiguration instead of showing the raw
error. Inclusion is handled separately because the resume task monitors submitted operations. An
interrupted attempt resumes on the next try — the account re-derives deterministically from the
wallet secret, and the session's `readUserAddress` and `409` checks skip work already completed.
A successful claim saves the label to `UserProfileStorage` and the synced Keychain identity map for
own-tag recovery. The session also accepts an optional `onStage` callback called as
each network phase begins (claim / sponsor / bundle). The web wallet's onboarding analytics use
it for per-phase timings; when absent, it does nothing.

**Optimistic onboarding.** `startOxideRegistrationSession` prechecks (name already ours → `registered`; the name held by someone else → `taken`; the account already holding a different name → `already_registered`, including the plaintext tag only when a local source maps that hash and the Registry `l2Address` matches — the web wizard routes it to Enter either way, never adopting in place), then persists a **pending record** in phase `claiming` before the first backend call — a durable record that allows every later step to resume after a crash: attest-key registration, the NameClaim, the sponsorship, and the signing all run under an open record, and if a session stops during these steps, the resume task rebuilds it from the values stored in the record, so a crash after the attempt is saved and before confirmation does not leave the registration without a recovery path (a failed strict stamp aborts with nothing spent). Starting again with the same active account and name leaves the prior record untouched — its custody references remain, and rebuilding produces the same operation within the window, and the bundle's typed duplicate re-proves custody — while a different name or a terminal record is replaced, since the account keys the record. The session then claims, builds the signup batch, sponsors, signs, stores the attempt (promoting the record to `submitted`), POSTs the bundle in the foreground, and returns — the user enters the app while L1 inclusion completes in the background; a foreground `taken` removes the record (the caller shows the failure and retries another tag in the same loop). The session and resume task use one build, verified by a fixture pin over the exact sponsor and bundle payloads plus semantic assertions for the batch (call order, initCode only while undeployed, which fields the sponsorship may fix). The record (`PendingRegistrationStore`, one per predicted L1 account, over any plain `IStorageAdapter` on both platforms) contains **no bearer material**: re-signing replaces re-submitting a stored op, so it stores only non-secret bookkeeping plus the account's own public r1 key, pinned by value so a resume after account switching rebuilds the original op. The NameClaim artifact is not in it — `NameClaimStore` owns that, written on confirmation from the Registry's own `NameClaimed` log (`readNameClaimLog`) whether the confirmation was seen by the foreground session or by a later detection tick, so every cached entry is the value stored on-chain rather than a reissued signature with a different nonce/deadline, and if the cache is lost, recovery requires one log query rather than the account's sponsored fees. Records persisted under the older schema (which stored the claim and an FPC-setup flag) are removed as `RecordStorage` loads them and written back immediately, so the superseded copy does not survive at rest on a record that never mutates again. Custody follows a five-way bundle outcome: the locally-derived `userOpHash` is stored as a strict pre-POST `attempt` reference (a failed persist aborts before the POST; a failed post-accept promotion is resumable), acceptance requires the response hash to match, a typed duplicate (409 `reason: duplicate`) proves an earlier POST was accepted, known no-custody failures (401/403, pre-handler limiter 429) clear the failed attempt so a sign-in can re-sign immediately, and ambiguity keeps the attempt pollable through the submit window — a lost-but-accepted response is discovered by its receipt, not by re-signing without evidence. `submitted` is only ever reported with custody proven; `pending_ambiguous` and `needs_credentials` are typed resumable session results the UI renders as in-progress, never failure. The resume tick (`resumeOxideRegistration`, serialized process-wide with the session) supports four actions — wait / confirm / fail / re-sign. Its **detection half needs no secrets and no credential**: a read-only `AccountServiceClient` (open `status`/`receipt`; gated routes throw, even under testMode) plus public RPC reads, so it runs with the Keychain locked (mobile) or the X-session expired and pre-unlock (web). Confirmation comes only from direct chain reads, with a pinned-key `getAuthKeys` qx/qy match when the record has an r1 key, and reverse-lookup adoption (`getUser`) admits an on-chain name only when a local source maps its hash to a plaintext tag and the Registry `l2Address` matches; anything else returns enter or recovery, never a guessed identity. A successful receipt stores a bounded confirmation marker (`receiptConfirmedAt`; past the window the record escalates and only a manual tick clears it); a failed receipt marks its hash (`receiptFailedHash`) so the next tick reaches re-sign instead of looping. The re-sign half loads sign-deps lazily and **account-scoped** — the unlocked secret must derive the record's account before a retry is allowed; blocked runs (locked wallet, expired session) consume nothing. `retries` counts allowed cycles only, and escalation (`retries ≥ 3` or 48h) stops automatic re-signing — polling continues, re-sign becomes manual-only — bounding consumption of the scarce NameClaim budget (5 attempts per device+name, increment-only, free in-window replay); only a 429 with `reason: claim_attempts_exhausted` closes the record `failed_terminal` with different-tag steering, a plain rate-limit 429 only delays the next retry. Neither platform ties a ClaimFPC step to this record: the L2 subscription is included in the account's **first sponsored batch** (`subscribeContext`, over the cached-or-log-recovered claim), so the one-per-account subscription is never spent on an op that may not exist and no finish-setup step has to be rediscovered after a reload. The witness itself is log-gated: it exists only once the Registry has emitted `NameClaimed` for the account, so the subscription cannot be spent under a tag the account never got — a reclaim after a failed name claim subscribes under the new tag from the same remaining budget, ClaimFPC's replay nullifier being keyed on the account rather than the name. The web wallet also runs a required detection check at startup (credential-free, mounted before unlock). The identity's `pending` marker controls presentation and only a confirmation write clears it: while it is set the home pill is labeled and the receive screen blocks the action (no deposit address is derived or published for a name that may be lost). Identity and record are separate keys, so startup reconciles the pair before anything renders as settled — a durable recovery marker or a matching failed close retracts the identity, a matching confirmed close settles it, and a pair it cannot resolve remains blocked. A session that stopped between the record close and the identity write therefore **fails closed** rather than presenting a name the chain refused. The web pending step shows manual re-signing based on the record state — an active record shows progress and a status check only; the retry is shown once the record says a fresh op could help (no custody, escalation, a failed receipt, or expiry-scale age): a forced check for the open record (`expectedRecord`), with signing dependencies built only when needed — from the in-memory session keys after a credential-validity check, or via an explicit X sign-in followed by a separate passkey-reuse click whose derived address must match the record's `l2Address` before anything is committed — so the retry reuses the operation without new cost within the window, re-signs only when the machine's rules allow, and never replaces the record monitoring. Every check shows status (still-waiting, submitted-confirming, being-confirmed states with a relative timestamp), after several minutes, the message becomes more prominent without changing the state machine, and start-over renders only when abandonment can succeed (no stamped attempt, no promoted hash — a custody-bearing record keeps its watcher and says so). Terminal states show accurate options: a lost or terminally-failed name offers another tag without promising the old one is permanently unavailable, and a confirmed close without an adoptable identity routes to enter/recovery rather than fabricating one. Both platforms then poll at an interval based on state (web's `startDetectionLoop`, mobile's `RegistrationResumeMount`): fast (5s ± jitter) for a record with custody or a seen receipt — what the user is actively waiting on, and on web the deposit-address gate — slow (45s ± jitter) for records that do not benefit from faster polling (escalated, another chain's, never submitted), with the record's own `nextAttemptAt` as a floor so every machine backoff is honored and a store-listener tick so custody → confirmed is seen promptly rather than an interval late. Neither loop runs while the tab is hidden or the app is backgrounded; returning to a visible or active state triggers a check and restarts polling. Mobile shows the same state through the home-bar badge, profile status, and registration-aware tag UI text, with a badge tap forcing a tick and a failed state allowing the user to claim a new random tag through the same session — for exhausted claims specifically, a fresh name is the only path with budget left. The badge components read the store **scoped to the active wallet's `l2Address`** (`current(l2Address)` / `latestFailed(l2Address)`), so a registration another wallet on the device left in progress does not determine this wallet's status; the resume process remains unscoped — detection is credential-free and may confirm any wallet's record, and the re-sign branch's own account-scope check keeps the wrong wallet from spending budget. The claim ledger's 409s are typed (`reason: claim_inflight | claim_conflict | claim_superseded`) and mobile's error mapping renders them as wait-and-retry copy on the user's own earlier attempt, never the generic "may already be taken" message that would cause them to abandon a name they hold.

**No launch-time reconciliation hook.** There is no per-launch tag-state reconciler: a mid-registration crash is covered by the `claiming` record above (the resume tick, not a launch step, performs recovery), pre-cutover gateway tags are abandoned by design (they stop resolving on this lineage, and their later re-registration by someone else is legitimate), and a tag-less wallet recovers through the profile re-enter and verify controls. The one sponsored non-signup operation, `Registry.updateUserL2Address(l2Address, rollupVersion)` (`runOxideL2AddressUpdate` — refreshes a migrated account's record to the current generation so post-migration deposits resolve), belongs to the migration flow: it runs as part of a completed migration, and a failure sets the account-keyed `addressUpdatePending` marker that shows a Retry control on later launches (`MigrationFlowProvider`) rather than silently re-signing at startup. Two conditions make that operation eligible for sponsorship: `account-service`'s `opAllowlist` allows it as a single-call shape distinct from the four `userSignup`-led batches (the same target and value bounds); and it is signed by the account's active auth key — post-onboarding the r1/passkey UserOp signer, since an onboarded account rejects a bootstrap-k1 signature (`AA24`) — with an r1-shaped dummy signature on the sponsor request for accurate estimation. The account-service local-anvil end-to-end test verifies the full sequence (sponsor → r1-sign → bundle → locally-signed-hash receipt → Registry post-verification) (`test/e2e-anvil.test.ts`).

#### 3.4.4 SIPA deposit-note discovery setup

In an Oxide environment shaped like `dev.json`, the wallet configures its PXE to discover oxide's resolver-published SIPA deposit notes. The Oxide resolver broadcasts a `SIPANote` from its L2 account via the `SIPABroadcaster` Publisher (the manifest `l2SipaBroadcaster`, §3.2.1), and a PXE only decodes notes from registered senders, for contracts whose artifact it has. `setupSipaDiscovery` (`@obsidion/front-core`, `src/oxide/`; mobile calls it from `useSIPADepositFlow`) therefore does three things: reads the resolver records from the L1 `Registry` and selects the one consistent with the live manifest (`fetchSipaResolverRecords` / `selectManifestSipaResolver` in sdk — matching on `depositPool` + `depositFeeStore`, because resolver records remain after redeployments and an old record points to a retired pool), registers that record's `l2Address` as a PXE sender, and registers the Publisher contract (instance from the node, artifact through `getGenerationSipaBroadcasterArtifact` in `@obsidion/front-core`, `src/oxide/`). The registration shape is per-generation: a 4.3.0 PXE takes the combined `{ instance, artifact }`, a v5 PXE splits it into `registerContractClass` + `registerContract(instance)` — the branch keys off `canonicalGenerationStack()`. The setup is idempotent (PXE upserts). The Publisher artifact is codegen'd in-repo from `vendor/oxide`'s `sipa_broadcaster_contract` under the same class-id-parity discipline as the asserted token — compiled with `--inliner-aggressiveness 0` to match oxide's deployment pipeline, with a regression test pinning the local-build class id (and, env-gated, the live instance's). Because per-function VK sizes differ by generation (v4 4064 / v5 4576 fields), a v4 device must register the v4-compiled artifact; the loader resolves it through front-core's generation-artifact registry (`registerGenerationArtifact` / `getRegisteredGenerationArtifact`, mirroring `registerGenerationStack`), which the mobile platform populates during v4 startup (`v4BootWallet`) with the static v4 JSON from its `generations/v4` snapshot, the one artifact source that front-core cannot access directly. Unregistered (v5 / web), the loader falls back to the canonical artifact from the `@obsidion/sdk` barrel. The sender path calls `resolveSipaAddress` in sdk with the configured Registry and `<label>.<ensDomain>`; viem performs the CCIP-Read request. The client rejects a zero address and resolves a fresh, single-use address for every deposit. The claim path that consumes discovered notes follows the current wallet deposit path described in §2.4.1.

zk.money owns the client integration described in this section: PXE registration, React Native compatibility, synchronization, persistence, retries, scanning, configuration, and UI state. Oxide owns SIPA address derivation, cryptography, proofs, contract behavior, fee rules, bridge processing, and recovery semantics. See the [zk.money SIPA integration guide](docs/bridge/sipa-deposits.md) and the pinned [Oxide SIPA design](https://github.com/aztec-labs-eng/oxide/blob/f5ddda36dbad5873309ed25e43e486c4999037c6/engineering-design-docs/sipa.md).

The React Native path uses the mobile-compatible helpers in front-core (`core/services/deposits/sipa/`) with `@noble/curves` because Oxide's native libsecp256k1 bindings do not load in React Native. These helpers perform the client calculations needed for note processing and recovery and are tested against the pinned Oxide behavior.

`syncSipaDeposits` (`@obsidion/front-core`, `src/oxide/`) pages discovered notes, derives their SIPA addresses through the front-core adapter, and uses the sdk readers `readSweepEvents`, `readDepositMessageKey`, and `isL1ToL2MessageReady` to correlate each note with L1 funding, sweep, and settlement state. L1 log reads use bounded backward windows in 10,000-block chunks because public RPCs reject large ranges; callers can supply `fromBlock` for older deposits. When the associated message is ready, `TokenService.claimSweptDeposit` runs the `store_deposit` utility simulation in the recipient's PXE. This requires no transaction, gas, or proving. `balance_of` then includes the net amount, and a later transfer or withdrawal consumes the stored deposit. Known SIPAs remain under scan so top-ups are found without another broadcast, and `claimedInboxIndexes` deduplicates each stored deposit. A funded SIPA at or below the fee floor moves to `recoverable`; a sweepable but unswept SIPA remains `sweeping`, and the external-wallet path can submit the permissionless `buildSipaSweepCall` fallback. A failure for one note does not block other notes and is retried on the next sync.

**Funding attribution.** `readFundingTransfers` uses the same bounded per-SIPA window as `readSweepEvents` to find ERC-20 transfers to the SIPA. The first observed transfer stamps `fundingTxHash` and `fundingFromAddress` on the record; per-top-up attribution would require an array. Only unattributed records run this read. On a third-party deposit, the funder fills `walletAddress` so `buildChatMessages` can group the deposit under a contact. A connected-session identity is not overwritten; if its address differs from the observed funder, the record keeps both and treats the observed address and transaction as the funding source. Attribution calls the optional `onFundingWalletDetected` hook once per SIPA. Mobile connects it to `upsertDepositL1WalletContact`, which restores deposit-attested L1 wallet contacts for EIP-681, manual, and third-party deposits without overwriting a user rename (`ContactStorage` keeps `existing.name ?? incoming.name`). A contract-mediated transfer attributes the intermediary rather than its user. The transaction-detail sheet shows the funding transaction as its own explorer link beside the sweep and claim entries.

**Scan limits.** Every address the wallet generates is single-use and permanent, so the watched
set only grows, and a per-tick full scan of all of them is what exhausts a keyless public RPC's
per-IP budget. Measured: `sepolia.drpc.org` sustains ~4.7k requests/min from one IP and its
documented floor under regional load is 2.5k/min, while a 12s loop over 50 SIPAs at 6 `getLogs`
chunks each spends ~2k/min on its own — before the amplification a 429 triggers, since viem retries
it. Three mechanisms bound the cost without changing what is ultimately observed:

- **A resumable cursor.** `SIPADepositRecord.lastScannedBlock` is the L1 height a SIPA's `Sweep`
  logs have been read through. The next scan resumes there with a 128-block reorg overlap
(`SCAN_REORG_OVERLAP_BLOCKS`) instead of scanning the full look-back again. Re-reading a claimed sweep
  costs nothing because of inbox-index deduplication, so the overlap is used only for reorg recovery. The cursor remains **below
  the oldest sweep a run left unresolved**, either pending settlement or a failed claim. Advancing
  past it would exclude it from every future window, so retries would not find it.
- **Reduced scan frequency.** `isFastLane` keeps a SIPA in every scan while a sweep or settlement is in
  flight (`sweeping`, `pendingClaim`) or while it is younger than `FRESH_SCAN_WINDOW_MS` (10 min).
  Settled addresses (`isSettledSipaPhase`: `claimed`/`failed`/`recovered`) and older unfunded addresses
  are scanned at `SLOW_SCAN_INTERVAL_MS` (5 minutes), tracked by `lastScanAt`. Skipped addresses are reported in
  `SipaDepositSyncResult.skipped`.
- **Per-run shared reads.** One `eth_blockNumber` bounds every SIPA's scan for the run and is what
  each persists as scanned-through (`readSweepEvents` takes an explicit `toBlock`); the per-token
  fee floor is read at most once per run and passed to `readSipaFundingStatus` as `params.fee` — and
  not at all when no SIPA reaches the funding probe. That head is read with `cacheTime: 0`, in both
  `readSweepEvents` and `syncSipaDeposits`: viem caches `getBlockNumber` for a polling interval by
  default. The value is an upper bound that is persisted as the cursor, so a stale value
  can exclude the newest sweeps and record them as already scanned. The 128-block reorg overlap is the
  only mechanism that scans those blocks again. The sdk end-to-end test reads with no explicit bounds
  deliberately, because that is the shape which exposes it.

`SipaDepositSyncResult.active` reports how many SIPAs still need scanning on every poll. The browser's
`useSipaDeposits` polls every 12 seconds while `active > 0` and every 60 seconds once
it reaches zero (a locked or failed pass reports nothing, so it continues using the 12-second interval). Together these changes reduce a
100-SIPA wallet from about 4,000 requests per minute to about 55, which leaves enough capacity for viem's retry defaults. A
retry of every request at that volume uses about 5% of the measured budget, so no custom retry changes are required.
All browser-side public clients use `l1Transport` (`web-wallet/src/config/env.ts`). Endpoint policy,
currently a timeout and later a multi-endpoint `fallback`, therefore applies to onboarding,
withdrawals, tag resolution, and deposits together.

SIPA is the **only** deposit flow. `useSIPADepositFlow` always owns the connect, detail, history, and manual native screens; there is no `sipaDepositEnabled` environment gate.

- Funding options are the wallet picker and WalletConnect through the record-free `sendL1Transaction`/`sendErc20Transfer` channel, the Coinbase EIP-681 deep link, and the manual screen's QR, copy, share, and refresh actions. Refresh resolves a fresh single-use address, and `validityNote` explains the resolver's approximate one-day retention.
- The wallet-mode thread renders SIPA records through `buildChatMessages`, groups them by sender wallet, includes the sender identity for self-initiated deposits, and opens the existing transaction-detail tracking sheet. The sheet maps SIPA phases onto its five-step sequence.
- Activity reads `SIPADepositStore` through its existing `ActivityFeed` subscription. Home maps the persisted flow records through the same row transform for the recent list and filters it to in-flight records for the Pending tab. These rows use the existing deposit text and shape and open the same tracking sheet.
- Funding advances the address screen to progress. Completion refreshes the balance and emits a notification. `claimed` and `recovered` map to the bridge producer's `done` state, while `failed` remains failed. Notification keys include the inbox index so each deposit to a reused SIPA can notify separately.
- Client-side funding detection combines a balance poll while the flow is open, the WalletConnect receipt, and synchronization-time attribution. For a third-party deposit, the broadcast note is the recipient's first signal. Address validity follows the resolver retention window.
- The fee-floor check requires `amount > depositFee` before signing. A third-party sender does not receive this client check.
- A `recoverable` record offers the `runSipaRecovery` action. The client validates the recovery address before submission and fails closed on a mismatch, submits through the connected wallet to the user's selected L1 address, and marks the record `recovered` after confirmation.

**Deposit fee display (net vs gross).** The flat deposit fee (`depositFeeFloor`, about \$0.25 at 18 decimal places) is
both the minimum validation and part of the displayed net amount that a deposit credits. It is persisted on
`SIPADepositRecord` (`fee`, raw token units) at the funding-observation write in **both** flows: the
self-initiated hooks store it from the fee floor, and the third-party sync path (`sipaClaims.ts`)
from the on-chain funding status alongside the gross `amount`, so the net can be derived before the sweep
completes (after the sweep, it uses the authoritative `netAmount`). A shared exact helper (`depositAmounts`,
front-core) reconstructs gross, net, and fee values in base units (`gross = netAmount + fee` once claimed,
`parseUnits(amount)` while pending, net clamped at zero) and provides the display strings for all
deposit values: the transaction-detail header (net, with gross and fee breakdown rows), the in-flow
receive-from-Ethereum detail step (net header + the real fee in place of "Free"), the Activity row,
and the contact chat bubble all show the **net** that credits the L2 balance; the two amount-entry
screens keep the **gross** as the typed/sent amount (it determines the EIP-681 deeplink and transfer values) and
render a subordinate "Deposit fee" + "You'll receive" breakdown derived locally in SwiftUI from a
fee prop the hooks pass, mirrored on both confirmation sheets. The two address-display screens (the
receive-from-Ethereum one-time-address screen and the manual-transfer "Onchain Deposit" screen) have
no amount context, so they display the flat fee as a plain "Deposit fee" row from the same
`depositFee`/`feeReady` props, hidden until the on-chain read completes. The asymmetry is intentional —
entry = gross ("how much do I send"), detail/list = net ("what did I receive").

### 3.5 Backend services

| Service            | Port | Stack              | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------ | ---- | ------------------ | ---- |
| `address-registry` | 8082 | Express            | Serves `deployed-contracts.json` (read-only), the hosted-compatible `/addresses/latest.json` → `/addresses/<version>.json` pointer flow, and, for local sandbox parity, `/oxide/sandbox.json` from the generated schema-v3 sandbox manifest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `config-service`   | 8083 | Express            | Profile-document registry (§5.3): validates + serves `profiles/<profileId>.json` locally exactly as S3 + CloudFront serves it in staging/prod, plus the preserved `/oxide/sandbox.json` passthrough. `pnpm validate` is the strict authoring gate; `pnpm publish:profile` stamps `publishedAt`/`gitSha`, uploads, and invalidates the profile path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `oidc-jwk-cron`    | —    | node-cron worker   | `OidcKeyRegistry` maintenance — Apple+Google JWKS rotation via atomic per-issuer `set_issuer_jwks` (hourly, operator role, PasswordFPC pays sync txs). No HTTP API and no database; the former `email-registry` HTTP service (JWK-id mirror + prices cache) had no consumers and is removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `account-service`  | 5060 | Express + Postgres | L1 ERC-4337 onboarding operator: claims a user's oxide `Registry` name, sponsoring the gas. Forked from oxide's `@oxide/account-service` reference. `ENABLED_SERVICES` enables these sub-services: the EIP-712 `NameClaim` domain-signer, plus the paymaster (sponsor) and bundler (async submit + receipt) — the latter two use one of two startup modes selected by `OXIDE_ACCOUNT_PIMLICO_API_KEY`: **Pimlico** (production — Pimlico's verifying paymaster re-prices and sponsors the op, their bundler submits it; no funded EOAs, no paymaster deposit, no nonce management, spend bounded by the Pimlico sponsorship policy) or **self** (anvil/sandbox dev only — our own `OxidePaymaster` signed by a raw dev key plus a raw-key `handleOps` bundler EOA, the local implementation with identical routes and wire formats). Both modes enforce the same op allowlist at sponsorship and submission: a `userSignup` optionally followed in order by a single `addAuthKey` self-call that installs the first r1 key and a single `setData` self-call that writes only the pinned XMTP-binding key with a zero value and a length-capped payload — the four allowed batch forms `[userSignup]`, `[userSignup, addAuthKey]`, `[userSignup, setData]`, `[userSignup, addAuthKey, setData]`; the pinned-key + length bound prevents the limited sponsored storage write from including any other data. A fifth shape, a single-call `updateUserL2Address` on the Registry, is dispatched on call 0's selector and admitted separately: it updates a migrated account's `l2Address`/`rollupVersion` so post-cutover deposits resolve against the new generation's SIPA (§3.4.3, and `rollupVersion` is a CREATE2 input to the SIPA address, so the deposit address also changes). The account deploys via ERC-4337 `initCode` in its first sponsored op — the allowlist requires any `initCode` to target the Obsidion `OxideAccountFactory`, so a sponsored deployment cannot use arbitrary code; the account's bootstrap k1 key authorizes its UserOps until an r1 key is installed, so there is no separate upgrade transaction. Every rate limiter counts in **shared Postgres storage** (`rate_limit_counters`, migration 007, `src/gating/PgRateLimitStore.ts`) rather than per process, so N replicas enforce one budget instead of N — the earlier defect that required `desired_count=1`. Seven separate namespaces are used: each credential-issuing route (`/attest/key`, `/xauth/start`, `/xauth/session`) keeps its own, because those routes are not gated, run before validation, and do real external work per admitted request, so high traffic to one must not consume another route's capacity; the three gated routes share `onboarding-gated` (40/15min, sized for a fully-retried registration's 12 calls), and `subject` (12/15min) is applied after it so a single caller exhausts its subject budget before its own share of the IP budget — that limits one caller, not a shared address: the IP limiter runs pre-gate, so anyone on the same NAT can consume `onboarding-gated` capacity with requests that never authenticate and a legitimate caller then sees an IP refusal without changing its subject limit, which is what the identity-keyed subject limiter and quota ledger exist to bound. Keys are stored as `HMAC(ACCOUNT_RATE_LIMIT_PEPPER, key)` — not as plaintext, since they are client IPs and device/account subjects and this table is written on nearly every request; the pepper is mandatory (an unkeyed digest of an IPv4 address is brute-forceable), must be identical across replicas, and is stored per tier in SSM (startup fails without it). Expired rows are removed oldest-first on a bounded per-pass budget, so retention is bounded rather than exactly one window, and the table remains a counter rather than an access log. The same pepper, under domain-separated labels (`src/stores/identityHash.ts`), keys the identity columns everywhere else: `domain_claims.user_address` and `sponsorship_quota.account` store only `HMAC(pepper, label ‖ NUL ‖ addressBytes)` — both are equality-only columns, so replay and conflict decisions and slot identity can be determined by comparing digests, and Postgres stores no plaintext L1 address (request logs still include them; the stored NameClaim signature in a current row can still be used to test candidate addresses until the row is removed, which is one reason hashing and retention are implemented together) — while `domain_claims.key_id` stores the gate-verified credential-kind prefix (`app-attest:` / `x-session:`; `test:` under IS_TEST_MODE) so the two subject namespaces cannot collide, regardless of whether base64 contains `_`. Every identity-bearing table has bounded retention: a 10-minute unref'd sweep — skipped under `FREEZE=true` along with the limiter's own reclamation, so cleanup does not delete evidence during an incident investigation — deletes expired X sessions + OAuth handshakes, `domain_claims` rows past deadline + 24h (gated on wall-clock row age too, since the deadline is chain time and a lagging L1 head must never make a live grant look expired; cleanup also makes the per-(device,name) attempts cap per-cycle rather than lifetime) (safe because the Registry independently enforces deadline expiry, per-nonce burn, and name/address uniqueness, so an expired row authorizes nothing; the accepted risk is that a purged live row lets the same account generate a second unexpired signature, with the worst case being a delayed new claim of its own name via `updateUserNameHash`), and `sponsorship_quota` rows past window + 1h (a post-window retry is genuinely new spend). Migration 008 purges plaintext-era rows by length predicate (20-byte raw vs 32-byte digest — re-run-safe because migrate.ts re-applies every file on every run), and the cutover recipe is migrate → roll → migrate per the deploy runbooks, though correctness holds under any ordering: the prefixed/hashed PKs make legacy rows invisible to new code, leaving only a transient conservative quota over-count and remaining plaintext rows that cleanup deletes. Store failures allow the request to continue (`passOnStoreError`): a limiter bounds load, so refusing everyone over an unreadable counter could cause a larger outage than the extra load — the deliberate opposite of the quota ledger below, which fails closed because it bounds money. The credential gate follows the ledger's failure behavior rather than the limiter's: proving identity requires reading `app_attest_keys` / `x_sessions`, so a rejected query there fails closed, but as `503` + `Retry-After` rather than the `401` reserved for a credential that actually failed — the four reads in the gate throw `CredentialStoreUnavailable` (`src/stores/storeUnavailable.ts`) and the gate checks the error type instead of a Postgres message or code, because misclassifying permissively would respond to a forged credential with "try again". Enrolment (`POST /attest/key`) deliberately keeps its generic `500`: it has no verification failure to be confused with, and a client that fails registration regenerates its key and attestation regardless of the status. The two classes also log under separate prefixes (`store unavailable:` vs `verification failed:`), which is what makes an outage rate and a forgery rate countable apart — combining them would prevent operators from distinguishing the two conditions. Limiter writes use their own small pool, and both pools set `connectionTimeoutMillis` explicitly: node-postgres defaults it to wait indefinitely, so a saturated pool would wait instead of returning an error, which would defeat fail-open and prevent the quota ledger from returning its fail-closed 503. The two raw-pg transaction stores (`domain_claims`, `sponsorship_quota`) share one cleanup function (`src/db/rollbackQuietly.ts`): ROLLBACK runs inside its own catch so a teardown failure on a broken connection cannot displace the error that aborted the transaction, a scoped client `error` listener covers the checkout window (pg-pool removes its idle listener at checkout, so an unhandled connection reset crashes the process), and the client is released exactly once — destroyed when the rollback failed or a connection error was observed, recycled otherwise; the thrown value does not determine the release, since a falsy throw would read as a successful return and recycle a client still mid-transaction, in the quota store still maintaining its advisory lock. Sponsorship spend is bounded by the credential gate, the per-subject **sponsorship quota ledger** (`sponsorship_quota`, migration 006 — at most `ACCOUNT_SPONSORSHIP_QUOTA_MAX` sponsored ops per verified gate subject per `ACCOUNT_SPONSORSHIP_QUOTA_WINDOW_SECONDS`, enforced at `POST /paymaster/sponsor`, refusing with `429` + `reason: sponsorship_quota_exceeded` + `Retry-After`; this is the layer Pimlico cannot provide, because its own per-user cap keys on the smart-account ADDRESS, which an attacker can create for every deployment, whereas the gate's subject — App-Attest key id or X user id — cannot be changed at no cost. A slot is `(subject, account, nonce)`, so pre-inclusion retries do not consume another slot while any nonce-advancing op, notably a later sponsored `updateUserL2Address`, is new spend; a slot is claimed before the sponsor call and released if it fails, so an outage does not consume a budget without a record, while a slot with a recorded success is undeletable. Only the request that opened a slot may release it: a request that takes ownership after the settlement window is admitted on the same terms but has no right to release it, since its predecessor may have been sponsored without the ledger recording it and deleting that row would incorrectly restore spent budget — over-counting denies one caller a slot, while releasing could exceed the cap, the same trade the sponsor-timeout path already makes. Recording the spend is durable rather than best-effort. The inline `markSponsored` keeps a short deadline so a stalled write does not delay a successful response, and a write that does not complete is sent to a bounded background retry (`src/services/paymaster/settleRetry.ts`) whose deadline exceeds the pool acquisition and statement timeouts. As the load harness measured, a shorter retry deadline would expire before the database operation causing the delay can fail, and the ignored error returns 200 without recording the spend in the ledger. Two bounds keep that retry from causing another failure: its maximum duration, plus the sponsor deadline and the inline attempt, stays under the settle window, because `granted_at` is recorded before the sponsor call and a later write would update a slot someone else now owns; and `loadConfig` refuses a quota window below that same bound, because an out-of-window row takes the fresh-slot path whose upsert clears the very column the late write is setting. During shutdown, the service waits for the retry runner — capped, so a stalled write cannot delay SIGTERM beyond the container stop period — before the pools close. A restart can interrupt both limits during a stalled write, so the retention process also records any slot left unsettled past the settle window: that makes the next claim a replay instead of a re-own, which is what stops each re-own from refreshing `granted_at` and extending the row's expiry indefinitely. The re-own UPDATE is guarded on `sponsored_at IS NULL` so a sweep committing mid-claim cannot be undone, and if the update changes no rows, the code reads the row again before deciding — replaying only a row that is present, stamped and still in window, while one that is gone, or that aged out while the claim waited, is fresh spend and must clear the cap. A second attempt on an unsettled slot is refused `503` + `reason: sponsorship_inflight` — this refusal keeps admitted spending within the cap when requests run concurrently, and it is sound because the router bounds `service.sponsor()` with a deadline strictly under the ledger's settle window, in both sponsor modes. `MAX=0` disables the ledger and is refused on a deployed tier without `ALLOW_QUOTA_DISABLED=true`, mirroring `ALLOW_RAW_KEYS`/`ALLOW_TEST_MODE`), a post-gate **subject limiter** on the two gated a1 routes (keyed on the verified subject rather than IP, budgeted below the IP limiter so the subject is what refuses first — it bounds metered upstream call volume, which the quota does not, since a replay is free in the ledger but still a billed Pimlico round trip), the IP rate limiter (keyed on the viewer address — the service receives requests through two proxies: CloudFront → ALB, so `trust proxy` is 2; trusting one hop uses the edge server instead of the client as every rate-limit key, and trusting two is safe only because the ALB refuses traffic that bypassed the distribution, which is what makes the forwarded chain unforgeable), the op-shape allowlist, and the Pimlico sponsorship policy (an op that reverts on-chain still consumes policy budget — Pimlico's simulation at sponsorship makes that rare). Self-mode sponsorship validity — and, whenever `OXIDE_ACCOUNT_L1_RPC_URL` is configured (including a domain-only tier), the domain signer's EIP-712 `NameClaim` deadline (`DomainService.chainNow`; wall clock only when no L1 RPC is configured at all, which matches chain time on real networks) — is derived from the latest L1 block timestamp, not service wall-clock time, because the on-chain consumers (EntryPoint's `validUntil`, the Registry's deadline enforcement on the gasless claim) validate against block time and the local Aztec sandbox deliberately advances Anvil time beyond wall time (a wall-clock deadline there is already expired when issued); Pimlico embeds validity in its own `paymasterData`. A configured but unreadable chain clock causes the service to refuse signing rather than falling back to wall time — a claim signed with the wrong clock is unusable — as a 503 with `Retry-After`, returned before the claim ledger is accessed so no attempt is consumed, with a ~60s last-good staleness cache (projected forward on the wall clock) so the cache handles one temporary RPC failure; the P-256 preflight stays gated on the paymaster/bundler services, so a domain-only tier starts on chains without EIP-7951. The attempts-exhausted refusal includes `reason: claim_attempts_exhausted` in its 429 body, distinguishing it from the route limiter's — only the exhausted class may permanently fail a client-side registration; a shared-IP rate limit only delays a retry. `/domain/sign`'s 409s are typed the same way (`reason: claim_conflict | claim_inflight | claim_superseded`) — all wait-and-retry states on the caller's own device+name, never "the name is taken". The claim ledger's subject rule depends on chain state: a repeat with a different `userAddress` is refused (`claim_conflict`) only while the stored grant's window is active; past the deadline the signature is unusable on-chain (the Registry enforces it in block time), so the service reissues the signature to the new address (which permits recovery after a wallet reset when the device key ID remains — retaining an expired row for the new address would protect nothing and only lock the (device, name) pair until the retention sweep), still spending from the same per-(device,name) attempts budget, so a takeover does not allow extra claims. Serving the optimistic client (§3.4.3), the bundler side adds a dedicated `receiptLimiter` on the open `POST /bundler/receipt` (the route makes a metered Pimlico call, but the client's detection loop legitimately polls it every 5s for as long as a registration is in flight and several users can share one IP/NAT, so its budget supports several concurrent registrations; what it still bounds upstream is a caller submitting many distinct hashes, since the cache below handles repeated requests for one hash) plus per-userOpHash **receipt memoization** wrapped around whichever bundler implementation is selected (`withReceiptCache`, `src/services/bundler/receiptCache.ts` — this route is the service's largest metered-upstream consumer and the only one with no verified subject to key a budget on, so the per-subject limiter cannot reach it: an unauthenticated caller may replay one hash arbitrarily fast. The cache limits this to one upstream call per hash per window, by sharing an unsettled lookup across concurrent pollers and serving a completed receipt from memory until evicted — it is final, the EntryPoint has recorded the outcome — so only the not-yet-included result has a ~2-second TTL. That TTL is deliberately longer than the client's 1-second poll interval: the server then controls the upstream rate for a pending operation rather than the polling interval used by deployed clients, and faster client polling produces neither a newer result nor more upstream spending. The staleness that introduces is inside what callers already tolerate, since receipts are advisory and Pimlico's own index lags inclusion by seconds regardless. Two limits prevent memoization failures. The uncached implementation did not need them: callers share an unsettled lookup only for a bounded time, since no receipt RPC has a deadline and a permanently blocked fetch would otherwise block that hash for every later poller; and eviction skips entries still in flight, so requests for many keys cannot restart a lookup that other callers are awaiting. A failed lookup is never cached, and the map is bounded oldest-first like the status cache); typed duplicate classification on `/bundler/bundle` — a 409 with `reason: duplicate`, from the self-mode `submitted` set or a deliberately narrow Pimlico string match (the generic mapping handles nonce errors, replacement-underpriced errors, and policy refusals, since a false duplicate would state that the bundler accepted an operation that it did not accept); and CORS `exposedHeaders` for `Retry-After`, without which browsers cannot read the retry delay returned by the limiters and clock refusal. Every mutating endpoint requires a credential, and the gate is pluggable because iOS and the browser can prove different things. The gate enforces two rules: the signed payload is the endpoint's own service-namespaced preimage, so a credential created for one operation cannot be used for another. The verifier also increments a replay counter with CAS before the handler signs. A `CredentialVerifier` proves possession. Two exist. **App Attest** (`app-attest`, iOS): an assertion in `x-app-attest-assertion`, production Apple cert-chain/OID + P-256 verifier, counter on `app_attest_keys`, subject = the Apple key id the assertion itself proves. **X session** (`x-session`, browsers, which have no App Attest): an ECDSA P-256 signature over `sha256(preimage) \|\| u32be(counter)` from a session key the browser generates non-extractable, counter on `x_sessions`. The counter has to be inside that signature — without it a captured signature stays valid until something else moves the counter, and the CAS cannot separate a replay from a retry. `OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS` selects them and defaults to `app-attest` alone, so adding this never loosens a deployed tier; both may run at once, with the gate selecting a verifier from the provided credential. Each verifier's request header is exported and collected into `CREDENTIAL_HEADERS` (`src/gating/credential.ts`), which is passed to the `cors()` `allowedHeaders` — a browser will not send a custom header the preflight omits, so an incomplete list blocks the request before the gate runs and the credential is never presented. Deriving the list from the verifiers prevents CORS from blocking a new credential type; `test/corsCredentialHeaders.test.ts` checks it, and the CloudFront origin-request policy whitelists the same set (two independent allow-lists, both mandatory). The subject is never trusted from the request body: the gate derives it again from the verified credential and returns 401 for a mismatch, so a caller cannot act as another subject. For X that subject is `x_` \|\| base64url(sha256(X user id)) — derived from the account, not the session, so a replaced session does not create a new subject (this keeps one subject per X account), and the raw id is never stored. X account age also raises the cost of creating identities. `/xauth/session` reads `created_at` from `/2/users/me` and refuses accounts younger than `OXIDE_ACCOUNT_X_MIN_ACCOUNT_AGE_DAYS` (default 365; 0 disables) with `403` + `reason: x_account_too_young`, so a Sybil attack requires existing year-old X accounts instead of repeated new registrations; the age is compared in memory during session creation and is never stored, and a `/users/me` response with no usable `created_at` fails closed under its own `reason: x_account_age_unknown`, keeping an X API change diagnosable apart from young accounts. The `/xauth` routes answer refusals as JSON through the shared `respondHttpError`, so the browser client receives these reasons (front-core's `XSignInError` includes `status` and `reason` for UI copy). The session also binds the claimable name during creation: it stores `bound_name` — the same pepper under a third domain-separated label, over `namehash(<handle>.<OXIDE_ACCOUNT_ENS_DOMAIN>)` from the verified lowercased `username` — and never the handle itself, which would add identifying data to a table that migration 004 deliberately kept pseudonymous (the raw nameHash would be no better: handles are an enumerable space, so an unpeppered digest is dictionary-reversible; the plaintext handle reaches only the client, from the in-memory X API response). `/domain/sign` hashes the incoming `nameHash` the same way and 403s a mismatch — the gate exposes the digest independently of the credential type (`credentialBoundName`, the binding is included with the digest, not the credential type), so a browser claim can only ever be the signed-in X handle and the typed input only prefills the field and cannot override the verified handle (App-Attest claims resolve no binding and stay free-form). `OXIDE_ACCOUNT_ENS_DOMAIN` is required at startup with `xauth` — this fails closed, like the requirement that xauth and its credential be configured together, since the binding is computed during session creation — and a shared test vector checks the backend's `composeWireNameHash` implementation against front-core's. Sessions come from the `xauth` sub-service (`/xauth/start` → `/xauth/session`, OAuth 2.0 + PKCE with the verifier held server-side, single-use state), the browser's counterpart to `/attest/key`; `ENABLED_SERVICES=xauth` and the accepted credential must be set together or startup fails, since creating sessions that no verifier accepts is useless, and accepting a credential that no route can create prevents browser authentication. The session TTL (default 900 seconds) is set to cover one onboarding attempt plus a retry rather than to persist: all four gated calls happen inside a single registration session, so the user signs in once, during the expected authentication step, and the wallet then discards the session rather than retaining an active link to a social account. Returning users never contact account-service at all (balances, sends, paylinks and `/enter` recovery are on-chain or PXE-local), so no session is refreshed or persisted. The service has one operator key — the domainOwner (raw SSM secret in staging, KMS-backed in prod, §4.7; non-rotatable) — plus the Pimlico API key + sponsorship-policy id as plain API secrets; there is no account recovery (single-passkey credential). Startup checks the EIP-7951 P-256 precompile and fails closed — a chain without the precompile reverts every WebAuthn validation (the local-anvil harness proves the gasless flow against that precompile via `anvil --odyssey`, in self mode). Deployed to the staging ECS/Fargate tier (`iac/deployment` as staging, reachable at `account.staging.zk.money`, built and deployed by `deploy-backend-staging.yml`) with `desired_count=1` — an operational choice rather than a correctness requirement now that the rate limiters count in shared storage (migration 007); before that, per-process limiter counters meant that adding replicas silently multiplied every budget by the replica count, so the single task was required for correctness. The deployed service is otherwise per-request stateless (bundling is Pimlico-hosted; only the dev-only self mode keeps in-process state) — with a per-service Postgres DB and a mandatory CloudFront origin whose origin-request policy is a header allowlist, so it must name every header used by a credential verifier — `x-app-attest-assertion` for devices plus the `x-obsidion-session{,-signature,-counter}` trio for browsers — or CloudFront removes those headers and the gate (functional — the verifier is implemented, so there is no authentication bypass) never receives the credential, returning 401 `missing credentials`; because `/xauth/*` is open, sign-in still succeeds and only the first gated call fails, which can appear to be a client bug; at startup the service loads its `OXIDE_ACCOUNT_*` config + `DATABASE_URL` from the tier's SSM bundle — but `loadSecretsIntoEnv` never overrides an existing `process.env` key, so the task definition takes precedence over the bundle and non-secret settings are declared there instead: `OXIDE_ACCOUNT_X_REDIRECT_URI` is the `account_service_x_redirect_uri` tfvar, since a value that is included in the authorize URL and is served unauthenticated by `/xauth/info` does not benefit from being a SecureString and is harder to review, and it is the one setting that must match the X app registration byte-for-byte. |
| `zkmoney-api`      | 5070 | Express + Postgres | Self-hosted analytics ingest with no third-party trackers. Three append-only tables. `events` (indexed `event` / `session_id` / `created_at` columns plus a `payload` jsonb): the web wallet sends without waiting allowlisted onboarding and per-tx `tx_timing` phase-duration events to `/events` under the analytics consent setting; error text never enters this table, only closed-set failure codes. `error_reports`: the error modal's Report button POSTs full diagnostics (title, message, stack detail, flow context) to `/error-reports` — clicking Report provides consent, deliberately independent of the analytics gate so user-testing reports are received from users who declined analytics; free text may contain tags or addresses, so the table is a debugging aid with an intended retention period of about 90 days, not a permanent store, and is rate-limited far tighter than `/events`. `paylink_events`: the paylink lifecycle analytics — the two-stage join key, hour coarsening, append-only rationale, and read-time k-anonymity are all specified in §2.3. Reads are plain SQL, except the paylink analytics, which is readable only through its k-anonymous views (`zkmoney_reporting` has SELECT on the weekly views and nothing on the base table). There is no IP or geographic column: the client IP is used transiently for rate limiting and never stored. Deployed to the staging ECS/Fargate tier (`iac/deployment` as staging, reachable at `zkmoney.staging.zk.money`, built + rolled by `deploy-backend-staging.yml`) with a per-service Postgres DB; at startup it loads `DATABASE_URL` and `ANALYTICS_PEPPER` from the tier's SSM bundle and refuses to start if the pepper is absent or still the `REPLACE` seeding sentinel. Its CloudFront origin forwards `User-Agent` — the service stores it per event/report, and CloudFront otherwise rewrites it to "Amazon CloudFront". |

For account-service bundling, the route-computed `EntryPoint.getUserOpHash` is the only success handle clients may trust. `/bundler/bundle` computes that hash before credential verification, binds the credential preimage to it, rejects any Pimlico/self response that returns a different hash, and answers with the computed hash; clients still poll the locally derived hash and run their own authoritative post-state read where clearing retry state depends on chain state.

The address-registry pattern decouples deploys from code: services read contract addresses at
startup from `ADDRESS_REGISTRY_URL`, not from hard-coded constants. Local sandbox additionally uses
`packages/backend/scripts/deploySandboxOxide.ts` (`pnpm oxide:sandbox:deploy`) to deploy/configure
the local oxide stack, validate/write the local oxide manifest, and generate service env files. It
relocates a freshly deployed EntryPoint's runtime to the canonical address `OxideAccount` pins, and
rewrites the same address into its `SenderCreator` — a separate contract that runs `initCode` and
only accepts calls from the EntryPoint address set during construction, so without that
rewrite every onboarding op deploying its own account reverts `AA97 should call from EntryPoint`.
`pnpm run:deploy -n sandbox --version 0.0.2 --includes sponsorFPC` then deploys Obsidion's custom
`sponsorFPC` registry entry using Aztec's canonical sandbox SponsoredFPC only as the temporary
deployment fee payer. Physical-device smoke testing uses `packages/backend/scripts/fundSipaSandbox.ts`
(`pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>`; root shortcut
`pnpm fund:sipa --sipa <address>`, amount defaults to 1000) to mint the local `TestERC20` and
transfer it to a SIPA deposit address without MetaMask custom-network setup, after checking the
manifest's deposit-fee floor. `packages/backend/scripts/fundSandboxAssertedDeposit.ts`
(`pnpm sandbox:fund-asserted`) processes an AssertedToken deposit through the L1 oxide portal
(asserted-token supply enters only through the bridge, and the script mines the empty blocks
needed for its own L1→L2 message to become ready before completion), and
`packages/backend/scripts/driveSandboxBlocks.ts` (`pnpm sandbox:drive-blocks`) advances the chain
with empty transactions so out-of-band L1→L2 messages and deposits (the SIPA and UI deposit path, which does not
mine its own blocks) finalize. The ticker advances the chain clock quickly: `aztec start --local-network` advances it
about 72 seconds per block, or about nine times wall-clock time with a 10-second tick. Leaving it running
can move the sandbox past UTC midnight within minutes and fail the App Attest FPC day-freshness check
(§2.2.2). The startup scripts therefore run it by default but provide `--no-ticker`. Flows that
already mine their own blocks (onboarding/create/claim mine one per transaction; paylink funding mines its own blocks)
don't need it, and CI's web-wallet-e2e passes `--no-ticker` (§4.3) so its clock stays inside one UTC
day.

The sandbox development environment scripts are in `scripts/dev-env/` and are shared by web and mobile:
`sandbox-up.sh` (headless full-stack startup, with `--no-ticker` as described above), `sandbox-down.sh` (shutdown,
which stops only listening processes through `lib.sh`, so it does not stop a browser tab connected to the Aztec node or development server;
the default keeps per-sandbox state, `--wipe` removes PostgreSQL volumes and generated
state, `--wipe-app` uninstalls the app from the running iOS simulator), `start-servers-sandbox.sh` (the
backend launcher, moved here from the mobile workspace), and `lib.sh` (shared helpers).
`pnpm sandbox:{up,down}` in both the web-wallet package and the repository root call these
shared scripts (no per-package wrapper); the mobile interactive launcher (`dev-up.sh`) keeps its
per-window Terminal UX but delegates the sandbox backend launch and teardown to them.

The scripts depend on five requirements. **One contract-version slot,
read not hardcoded.** `deployed-contracts.json` is keyed by version, address-registry serves
`CONTRACT_SERVICE_VERSION` from `/addresses/latest.json`, and every `ContractService` stores that
same constant as its local version. A sandbox deployed into another slot is unavailable to the
wallet, which reports no addresses instead of returning a clear error. `sandbox-up.sh`'s `DEPLOY_VERSION`,
the launcher's `CONTRACT_VERSION`/`OBSIDION_VERSION`, and `dev-up.sh`'s backend-readiness poll
therefore all default to that constant (read out of `@obsidion/core/constants`), and the sponsorFPC
funding step is passed the same value. **One aztec version, read not hardcoded.** The node it
starts, the `aztec-nargo` that compiles the vendored oxide contracts, and the `@aztec/builder` that
codegens their TS bindings must all be the repo's pinned SDK version — bindings emitted by one
builder against another's artifacts do not typecheck. `AZTEC_VERSION` (exported by CI, otherwise
read out of `packages/backend/package.json`'s `@aztec/aztec.js`) selects both the
`~/.aztec/versions/<v>/bin` toolchain and the builder copy in the pnpm store. The builder needs the
store path because it is nobody's direct dependency (it arrives under `@aztec/pxe`), so there is no
hoisted copy to resolve. A hardcoded version there remains after `pnpm bump` as a stale glob that
resolves to nothing and prevents startup. **The embedded Anvil process gets its own port.**
`aztec start --local-network` always starts a separate Anvil process (`aztec.sh`), and
`--l1-rpc-urls` redirects only the node, not that process. If left on 8545, it conflicts with the P256-enabled
Anvil process started by the script. On Linux it fails to bind, but on macOS a `127.0.0.1` bind takes precedence
over the script's `0.0.0.0` bind. Later L1 calls then use a chain without
P256VERIFY at `0x100`. Startup succeeds, but onboarding reverts with `AA23`.
`ANVIL_PORT=8546` assigns a different port to the temporary Anvil process so the precompile check remains valid for the
whole run. **A sandbox deployment resolves artifacts locally.** Every `run:deploy` call from the launcher
exports `USE_HARDCODED_ARTIFACT`. Without it, `ContractService` can only use the empty PXE cache because
`run:deploy` removes `pxe-*` first, so artifact resolution fails. Its "already
deployed" check uses `sponsorFPC`, which the deployment persists. A paylink address is never written to the
registry file, so using one for this check reran the full deployment on every later launch and delayed the health
checks that follow. **Generated deployment bindings include a vendor SHA stamp.** `deploySandboxOxide.ts` deploys
`OxideToken`/`SIPABroadcaster` through the generated `@oxide/noir-contracts.js` bindings, whose
`dest/` is generated by `sandbox-up.sh` through compilation, code generation, and TypeScript compilation and is ignored by Git. A `dest/`
directory left from an older vendor pin can deploy old contract classes even after a full
sandbox wipe, and the wallet (whose artifacts track the new pin) then fails with "No artifact
registered for contract class". The rebuild step therefore checks a `dest/.vendor-sha` stamp,
not only its existence. A pin update rebuilds the bindings before deployment.

**SIPA sweeper + withdrawal finalizer (oxide upstream, sandbox tooling).** In production, SIPA
deposit sweeping and L2→L1 withdrawal finalization run on OXIDE's own hosted relayer — the wallet
operates no production relayer. For local sandbox parity the repository includes a small runner at
`packages/backend/oxide-relayer/` (`pnpm start` / `pnpm start:dry`) around oxide's own
`@oxide/oxide-relayer`, run from source at the `vendor/oxide` pin. This adds configuration but no fork. It
is not a pnpm workspace member. `run.sh` builds a self-contained copy of the vendored
yarn workspace under its Git-ignored `runtime/` directory and runs it against the local sandbox. The copy is
required because the wallet's pnpm installation creates `node_modules` inside the vendored packages. A
build that shares this directory loads two `@aztec/foundation` module instances, causing cross-package
`instanceof` checks to fail. Each process must use one module instance. The run requires an explicit sandbox manifest
through `OXIDE_ENV_REGISTRY_URL`, with no default; a missing value exits with an error. It uses `--resolver-scope all`,
namespaces its sqlite state DB by manifest name plus a hash of the live `l2Token` address (the relayer
rejects reuse of one deployment's database for another. A name-only tag triggers that check after
every same-URL sandbox redeploy, and the portal is no better a key — it is CREATE-deterministic on a
fresh anvil, so identical across fresh-chain redeploys, while l2Token is the guard's own comparison
key), and reads the SubsidyManager live from that manifest (passed as `--deposit-subsidy-manager`,
plus `--withdrawal-subsidy-manager` in withdrawals mode — the relayer CLI split them with no
cross-fallback. The manager changes with each deployment, so a stale value refers to a retired
contract). The manifest must also include `current.operationExecutor`: the relayer's environment-registry
parser requires it at startup, and the L1-operations submitter sends sweep and finalization transactions
through that contract. `deploySandboxOxide.ts` therefore deploys the stateless `OperationExecutor`
(vendored `@oxide/l1-contracts` helper) alongside the other L1 contracts and publishes it in the
manifest. A manifest without one stops the relayer at startup with
`Invalid address string: undefined`. `--allow-unprofitable true` disables the profitability requirement, so
it finalizes zero-tip exits by paying gas from a local Anvil key. `--disable-submission true`
provides a startup and idle check without a signer. Modes default to `--modes deposits` because there is no enclave to support
withdrawals until one is registered. Override this with `OXIDE_RELAYER_MODES`.

**Resolver-service (oxide upstream, sandbox).** The CCIP deposit-address gateway + SIPA watcher
behind `Registry.resolve()`'s ERC-3668 `OffchainLookup` — `packages/backend/resolver-service/`,
out-of-tree for the same module-realm reason as the relayer (its dependency chain, unlike
`@oxide/tee-enclave`/`oxide-client`/`l1-contracts`, isn't pnpm-buildable via
`scripts/build-oxide-tee.mjs`). Proving is unconditional — there is no mock/stub switch — and proves
against oxide's committed **pinned** `resolver_circuit` (`pinned/{resolver_circuit.json,vk}`, no
local Noir compile). `scripts/build-oxide-resolver-circuit.sh` (idempotent on the vendor sha) checks
the pin: it regenerates the Solidity verifier from the pinned vk into a scratch path and diffs it
against oxide's committed `PinnedResolverVerifier.sol`, since the pinned vk and the on-chain
verifier are generated independently and can become inconsistent. Otherwise, a mismatch appears
only as an on-chain revert during an on-device resolve. The check is only meaningful with
the bb version used to make the pin. Oxide's `repin.sh` takes it from `@oxide/resolver-proof`'s
`@aztec/bb.js`, the version that proves at runtime, and a different major emits a different verifier
template. `resolver-proof` is deliberately not a workspace member here, so that bb is usually absent
and the check is skipped rather than failed: verifying with another available bb version reports a
false difference, and failing the check would stop the development stack. Oxide's own
`repin.sh --check` defines the required check. `deploySandboxOxide.ts` registers the resolver
record with a locally-generated stealth keypair and writes that same private key to the service's
`OXIDE_RESOLVER_PRIVATE_KEY` — the gateway proves with this key and `Registry.resolveWithProof`
binds the proof's resolver pubkey to the record, so reusing an unrelated key reverts every resolve.
It also deploys the service's L2 broadcast Schnorr account (upstream that deploy belongs to oxide's
resolver-cutover step; the SIPA broadcaster stops with an error while it is undeployed —
`deployResolverL2Account.ts` is the standalone recovery op). That account's signing key must come
from oxide's own domain-separated derivation (`deriveSchnorrSigningKey`, the secret under a
`schnorr_signing_key` separator) and not the wallet's default: the broadcaster derives its sender
that way, so the two derivations produce different addresses and deploying under the wrong one leaves
the broadcaster's account undeployed. The deploy asserts the derived address matches before spending
anything and writes a deployment-scoped `OXIDE_RESOLVER_DATA_DIR` based on a hash of the `l2Token` address. The watcher
persists an L1 scan cursor there, and a fresh chain's tip is earlier than the old deployment's cursor,
which the watcher refuses to scan past ("chain tip N is over 64 blocks behind the scan cursor M").

**Mock TEE/enclave (sandbox).** `packages/backend/mock-oxide-tee/` serves the manifest `enclaveUrl`
on `:5071/rpc`, speaking the real `FleetSigner` wire protocol against the upstream
`@oxide/tee-enclave` runtime (`EnclaveSession` + `tee-proxy`'s HTTP↔TCP framing) — no
vendored-runtime patching. `deploySandboxOxide.ts` deploys `MockNitroValidator` in place of a real
cert-manager-backed `NitroValidator`; because `MockNitroValidator.validateAttestation` ignores its
input entirely and returns pointers pre-configured via `setRegistrationPtrs` (called immediately
before `registerTee`, using the L1 client's own current block timestamp — Anvil time can run ahead
of wall-clock time in the sandbox harness), the enclave's attestation is a flat, unsigned
`PCR0(48) || userData(32)` byte concatenation, mirroring oxide's own Foundry registration precedent
(`OxidePortalBase.t.sol`'s `_registerSigner`) rather than the real COSE_Sign1/CBOR path
`register_enclave.ts` requires. `EnclaveSession.create()` creates new keys at every startup, so the
enclave has no persistent identity: `packages/backend/scripts/registerSandboxEnclave.ts`
re-registers it on-chain on every launch (approving the PCR0 once, idempotently), and portal
ownership is never renounced on sandbox so that stays possible indefinitely. This is a deliberate
parity trade-off — real Nitro attestation-signature verification is exercised by oxide's own
e2e/staging, not here.

### 3.6 L1 contracts

Obsidion no longer owns an active L1 Solidity package. The retired CREATE2 stealth contracts
(`StealthDepositFactory.sol`, `StealthDeposit.sol`, `ObsidionStealthResolver.sol`) and the App
Attest `EnrollmentPortal.sol` package are removed from the workspace; deployed Sepolia instances
exist only for legacy-branch builds. The live account, token, pool, and portal contracts are oxide's
vendored **`OxideAccount`**, **`TestERC20`/asserted token** (upstream OpenZeppelin-default ERC-20,
18 decimals), **`Pool`**, and **`OxidePortal`** in `vendor/oxide/l1-contracts`, with deployed
addresses resolved from oxide manifests (`dev.json` / `staging.json`) and mirrored into the address
registry.

The account contract is oxide's vendored **`OxideAccount`** (ERC-4337), which beyond the auth-key +
signup interface provides a per-account arbitrary KV store — `setData(bytes32,bytes)` /
`getData(bytes32)` (writable only through the account's own EntryPoint-validated execution or an
unsponsored self-call, with a key-indexed `DataChanged` event) — that the wallet uses for the XMTP
binding (§3.3). The L1↔L2 deposit portal itself is the oxide **`OxidePortal`**, which builds the
Aztec L1→L2 message with a `recipientHash`-bound `contentHash`.

The SDK owns the remaining TS-side L1 helpers: `computeStealthRecipientHash`, the
`OxidePortalAbi`-based withdrawal-finalization reader, and the sandbox test harness that deploys
oxide's portal/pool/test token stack on Anvil from `@oxide/l1-contracts`. The normal backend deploy
command no longer exposes user-facing local L1/token deployment flags; local parity uses the
dedicated oxide sandbox deploy/config script that deploys the local oxide stack and writes
`sandbox.json`, while testnet and staging read oxide-owned L1 addresses from the manifests and never
deploy L1 contracts.

### 3.7 Cross-package data flow examples

**Send tokens** — SwiftUI Confirm Send → RN bridge → `usePaymentFlow` hook in `wallet-mobile/src` →
`TokenService.sendToken` (sdk) → `ObsidionAccountEntrypoint.createTxExecutionRequest` (sdk) →
`authProvider.getSignature` (front-core + mobile platform adapter) → `proveTxWithProgress` (sdk)
emits via `provingProgress` → `node.sendTx` → `PendingTxStore` (front-core) → `TxLifecycleService`
(front-core) polls → `TransactionStorage` updates → `globalEventEmitter` → Activity tab re-renders.

**Create paylink** — Create-Paylink SwiftUI → `useCreatePaylink` → `PaylinkService.createPaylink`
(sdk) registers an initializerless counterfactual escrow → `paylinkEmail.methods.deposit(...)` → `generatePaymentLink`
encodes the reconstruction payload inline via `encodePaylinkInline` (sdk) → returns the
self-contained URL (no server).

**L1 stealth deposit** _(REMOVED — the CREATE2 stealth client stack was deleted with the ens-gateway
decommission; SIPA is the only deposit flow. The retired chain, for reference: "Add Funds" →
ens-gateway `POST /deposit-address` → user sends ERC-20 → gateway `SweepPoller` → bridge-relayer
`POST /sweep-stealth` → `StealthDepositFactory.deploy` → `OxidePortal.deposit` → L1→L2 message →
`bridge.claim_private_stealth_direct` → client trackers. The deployed gateway/relayer keep serving
legacy-branch builds.)_

### 3.8 Web wallet (`packages/web-wallet`)

This is the React and Vite browser wallet for the launch campaign. It is in the same dependency layer as
`wallet-mobile/src` (§3.1): features use the shared front-core providers and
sdk services; `src/platform/` contains browser implementations of the same interfaces that mobile implements
natively — `WebStorageAdapter` (namespaced localStorage; `clear()` wipes only its own prefix, never
the FPC tx-index or the claimed identity), `BrowserContractServiceStorage`, `WebAlphaAuthService` +
`BrowserPasskeyCeremony` (the only `navigator.credentials` caller), and `WebPasskeyIdentityMap`
(device-local recovery records). Contract artifacts and addresses resolve through the shared
`ContractService` (`getArtifactForContract` / `getContractAddress`) — no direct artifact-JSON
imports and no wrapper layer.

**UI layout (desktop-first).** `ui/AppShell.tsx` and `ui/shell.css` render the wallet in `SidebarLayout`. The default layout has a fixed 236-pixel sidebar with the brand, Home, Activity, Contacts, Settings, and the claimed-identity card. A scrolling content column beside it has a maximum width of 920 pixels. At widths up to 1080 pixels, the Home grid uses one column. At widths up to 900 pixels, the sidebar shows only icons. At widths up to 640 pixels, the sidebar is hidden, the design-system `TabBarShell` appears at the bottom, and modals appear as bottom sheets. Onboarding, `/enter`, and the public `/link` view use `OnboardingLayout`. That layout has an aurora brand panel with the wordmark and feature rows, hidden below 960 pixels, and a centered card containing the step content. Contact payment, paylink, receive, withdraw, my-code, and connect flows use a narrow `.ww-flow` column in the content area. Home includes a greeting, a large balance with a persistent visibility setting shared with Settings (`ui/prefs.ts`), quick actions, recent activity from the shared feed, and get-paid and payment-link cards. Send and Request quick actions open `ui/PickRecipientModal.tsx`, which selects a recipient and opens the existing contact-payment flow. `/settings` uses `ui/screens/SettingsScreen.tsx` and includes the balance visibility setting, deferred account-setup status, identity details, and local logout. Logout deletes `webwallet.identity`; the passkey and on-chain claim remain, so `/enter` can recover the account. The layout uses `@obsidion/web-ds` tokens and components to implement the zk.money design-system `Web Wallet` mockup.

**Error handling.** The web wallet has one app-wide error modal (`src/errors/ErrorModalHost.tsx`, mounted beside the router in `App.tsx`). `showReportableError` normalizes caught values into a modal payload with the error message, stack, and flow context. The Copy action writes that diagnostic text to the clipboard. The visible Report action does nothing until the backend report endpoint is implemented. Screen actions pass their catch branches directly to that helper while preserving their retry and reset state. `useAsyncAction` does the same for onboarding actions. The host's `error` and `unhandledrejection` listeners handle only failures that no caller caught because caught promises never reach those browser events. The web wallet does not use error toasts. Retry buttons and inline validation remain on their screens, but operational failures always use the global modal so users are notified.

**Config** centralizes every network-dependent value in `src/config/env.ts`.
`loadConfig()` resolves the network, node/registry/service URLs, the `oxideProfile` (sandbox takes
the local address-registry's `/oxide/sandbox.json`; other networks the shipped `OXIDE_ENV_PROFILES`
entry; `VITE_OXIDE_*` overrides either), `l1ChainId` + its viem chain, and `accountServiceTestMode`.
It fails closed: the gate bypass defaults to enabled only for sandbox, and an explicit `true` is refused
on mainnet. Runtime consumers use the memoized `getConfig()` (and `getOxideTuple()` for the
manifest, fetched once per profile), so a future config service requires replacing one accessor instead of every call
site. `App.tsx` passes the profile to `contractServiceOptions.oxideEnvProfile`; onboarding, tag
resolution and the SIPA flow all read the same value, so pointing the app at testnet requires a `VITE_*`
configuration change instead of a code edit.

**PXE startup sequence**: `main.tsx` (root error boundary) → `App.tsx` `createAppServices()` (first
render, not import time; a configuration error renders as text) → `ObsidionCoreProvider` →
`PxeBootProvider`, which waits for the network from storage, opens the PXE store, and calls
front-core's shared `initializePXE({ proverEnabled, store })`. The store
(`src/platform/storage/createPxeStore.ts`) is upstream `@aztec/kv-store/sqlite-opfs` scoped
`pxe_data_<rollupAddress>` (the `@aztec/wallets` BrowserEmbeddedWallet convention; clearing the chain
opens a new database), with the rollup address read through
`createAztecNodeClient(url).getL1ContractAddresses()`. There is no database without a rollup scope. An unreachable
node causes a startup error with a retry button. The module shares the startup promise so StrictMode's
double effects cannot open the OPFS SAH-pool lock twice. Route access checks then run in this order: `AccountGate`
(PXE + contract service → `AccountProvider`) → `AssetGate` (token service + TEE signer; this does not
wrap onboarding because its PXE work can prevent the sponsored setup transaction from running on the single-threaded browser
PXE) → `WalletGate` (claimed identity) → `UnlockGate`. The MSK is memory-only, so a refreshed
session re-asserts the passkey (`WebAlphaAuthService.unlock()` + front-core's
`unlockError`/`retryUnlock`) before the wallet renders.

**Onboarding** runs account creation through front-core's shared `useAccount().createAccount` (same
path as mobile). The remaining web-specific code includes the gasless L1 claim, the `subscribe_with_name_claim` batch
build, and returning-user passkey recovery (reuse a credential for a new tag; new-device entry through
on-chain reverse lookup). It is in `features/onboarding/oxideOnboarding.ts` and uses shared front-core
primitives. Every path initializes the `useAccount` context and persists to `AccountStorage`.
`config.accountServiceTestMode` selects the onboarding credential: against an `IS_TEST_MODE=true`
account-service (sandbox, the e2e) the gate accepts a synthetic keyId and `signInWithX` opens no
popup; otherwise it runs the real X sign-in and passes the resulting session to `claimTag` as
the credential for every account-service call in the registration sequence. The session's server-verified X
handle becomes the tag (the typed input is only a prefill; `/domain/sign` refuses any other name,
§3.5). X redirects to
`/auth/x/callback`, which is outside the PXE access check and the app shell. It renders in a popup whose only
purpose is to send the code to its opener. The popup, rather than a full redirect, lets
onboarding retain the in-memory passkey-derived keys that a reload would destroy. The wait includes a
timeout and a post-close grace period for the relay message. The credential is stored in a ref during the
registration sequence and is never persisted.

**Deferred account setup in the first transaction.** Onboarding sends no transaction. After the gasless L1 claim, it stores the NameClaim artifacts for each L2 account in `NameClaimStore` (front-core, using the shared `RecordStorage`) and opens Home. The first ClaimFPC-sponsored flow (paylink creation or claim, contact send, or withdrawal) uses `subscribe_with_name_claim` instead of `sponsor`. One transaction creates the fee subscription, initializes the account (§2.1: `entrypoint_setup_intents_only` takes the batch's account-call slot instead of `authorize_intents`; both use the same intents-only signature hash, so one passkey assertion authorizes all calls), and runs the flow's calls. In the SDK, `ClaimSponsorContext.subscribe` accepts a `ClaimSubscribeContext` containing the `NameClaimWitness` and optional setup public key, then replaces the standard account call and entrypoint in the sponsored transaction. In the web wallet, `subscribeContext` (`features/onboarding/accountSetup.ts`) builds these calls from two independent chain reads: `getIsInitialized()` determines whether to include the setup call, and `has_subscription` determines which entrypoint to use (§2.2). It does not infer either value from a local record. The cache remains after a successful subscription. The gateways cache only the chain result with `noteSubscribed`. Contact send uses the same process through `TokenService.sendTokenSponsored`; it subscribes and initializes the account like the other flows. The record includes `setupPubkey` only while the account is uninitialized, which keeps a later subscription consistent. **Every sponsored flow uses a batch, including SIPA.** Because `broadcast_sipa_with_proof` is a `BySelf` batch member rather than an entrypoint (§2.2), the Receive screen's first address publication includes the subscription and account setup. There is no separate deposit-setup step or subscription transaction. `useSipaDeposits` always runs its background synchronization. `claimSweptDeposit` is a utility simulation and does not consume the witness; by the time a deposit exists, the first Receive flow has subscribed. `sipaGateway.broadcastSipa` also registers the ClaimFPC instance in the PXE. For a new wallet, this may be the first transaction, so no earlier step has registered the instance. The flow requests a signature only for the setup assertion on an uninitialized account because only the account's passkey can enable that key. If an earlier sponsored flow initialized the account, `pendingSubscribeContext` omits `setupPubkey`, the batch contains only the broadcast, and Receive requires no signature. Clearing device data removes the cache, but the cache is not required. `recoverNameClaim` reconstructs the artifacts from the Registry's `NameClaimed` log (`readNameClaimLog`, sdk) and uses the MSK-derived bootstrap key to predict the OxideAccount. This lets `/enter` recovery and an FPC redeployment subscribe again without user interaction. If another device's bootstrap key claimed the tag, the account has no recoverable witness and uses the SDK's in-transaction self-initialization without a ClaimFPC subscription.

**Paylink web integration.** `features/paylink/sponsoredPaylink.ts` supplies the web-specific inputs to
the shared `PaylinkService` — the `PaylinkSponsorContext` (ClaimFPC address + artifact + validated public policy manifest) and the
funding-deposit redemption data stored in `localStorage`. It records each creation and claim in the shared
`TransactionStorage` through the same `TxLifecycleService` process as mobile. Before signing and proving, it creates a synthetic
`PaylinkTransaction` row with `Pending` status. After submission, it updates the row with the transaction hash and paylink fields (secret, claim
window, and share URL). The web wallet does not run a lifecycle poller, so it writes the terminal
success or failure status as soon as the sponsored call resolves
(`claimSponsoredPaylink` returns the claim transaction hash for this). Claiming a link created by the same account
changes its creation row to claimed. Amounts parse through front-core's `parseEscrowAmount` using the
token's actual decimals from `TokenService.fetchTokenInformation`. Links contain all required data in the URL
fragment; the sandbox e2e funds the account via
`packages/backend/scripts/fundSandboxAssertedDeposit.ts`. This makes an L1 portal deposit, stores its parameters in `localStorage`,
and redeems it through a utility simulation without a fee. The TEE co-signer calls the enclave through the same-origin
`/svc/enclave` Vite proxy using front-core's `createOxideTeeSignerSource`.

**SIPA deposits** call front-core's `setupSipaDiscovery` and `syncSipaDeposits` through one process-wide
gateway in `features/deposit/sipaGateway.ts`. Each call receives the wallet, `ContractService`, and
`TokenService` from the shared contexts. Home gets the balance from
front-core's `useBalance()`. The synchronization loop calls `loadAssets` only when a claim credits the
account. The Receive flow derives the deposit address from the user's stealth key and publishes it through
the proof-gated self-broadcast process in §2.2, so the browser does not depend on the resolver gateway.
Each address is used once. Each view derives an address, so two senders do not share one address.
This requires one proof and one sponsored-broadcast slot per view. An unpublished address is retained between
views because funds may already have been sent to it. The next view finishes publishing it instead of deriving another address. The retained entry is keyed
by account and deployment because the pool and registry change with every redeployment and another account can claim the same tag.
Using an entry from another deployment would resume an address that this wallet cannot sweep.
The displayed address and the published address are bound together. Publication allows only one concurrent operation per derivation and derives the address again independently. It refuses to broadcast if
the two disagree.

**Contacts.** `features/contacts/` defines two full-screen routes after the wallet access checks: `/contacts` for the directory and `/contacts/:idOrTag` for contact details. The sidebar and the Send and Request recipient picker link to these routes. The directory uses front-core's shared `useContactsDirectory`, `useInlineAddContact`, and `useAddContactSheet` hooks with the web registry binder. Type-ahead resolution uses the cached manifest tuple; adding a contact by tag uses a new fetch. The directory renders `@obsidion/web-ds` rows and avatars. `avatarColors` gives each tag the same gradient on web and mobile. The detail screen shows identity and address type (routable L2, pending handshake, or L1). Deletion requires confirmation. The payment chat combines transfers, payment requests, and SIPA deposits in chronological order using front-core's `buildChatMessages` over the shared stores. It also shows explorer links and an inbox synchronization indicator. For a contact with a routable L2 tag, the user can create a payment request. The client first writes the outgoing row to the shared `RequestStorage`, then attempts to send it through the leader tab's XMTP client after resolving the recipient's current XMTP address from the Registry. Users can decline incoming pending requests; the status changes to declined and the client attempts to send a signal. Contact payments use the ClaimFPC-sponsored `TokenService.sendTokenSponsored` in `features/contacts/contactPay.ts`, the same sponsored process used by withdrawals and paylinks. `/contacts/my-code` generates the user's connect QR code and copyable link in the format supported by released mobile parsers: `{tag}.zk.money/connect#<packet>`. The shared code derives the XMTP handle from the in-memory MSK and records each share UUID in the device's `IssuedConnectStorage`. The app temporarily stores inbound `/connect#` packet fragments and their source tags in `sessionStorage` before redirects. It removes the fragment from the URL, consumes the stored data once after unlock, decodes the packet, and verifies it against the Registry. It writes the contact and queues a connect-back in `PendingConnectBackStorage` only after the user confirms. Dismissing the confirmation writes nothing. `ContactStorage` supports multiple tabs by using a `navigator.locks`-based `contacts-write` mutex from `platform/storage/contactsLock.ts`. Every read-modify-write operation reads the current stored contact list inside the lock. `IssuedConnectStorage` and `PendingConnectBackStorage` use the same mutex for their keys. `WebStorageAdapter.subscribe` invalidates caches in response to the cross-tab `storage` event. Where Web Locks is unavailable, these stores call their operations directly, matching mobile's single-context behavior. Contacts are stored as plaintext in `localStorage`; the directory's empty state states that clearing site data deletes them.

**Activity** (`ui/screens/ActivityScreen.tsx`) is a list over the shared `TransactionStorage`: token sends/receives, faucet drips, and paylink rows project through the pure `activityView.ts` builder (mobile's admission and label rules), re-rendering on `globalEventEmitter` transaction updates, interleaved newest-first with the bridge `ActivityFeed` rows (SIPA deposits + L2→L1 withdrawals, §2.4.2) and with pending payment-request rows from the shared `RequestStorage`, projected through front-core's shared `buildRequestRows` (the same admission and labels as mobile: incoming "You owe" with Decline/Send, outgoing "Owes you" with Cancel/Remind, link requests with Cancel). SIPA deposits whose address is stamped on a request row are omitted — the request *is* that payment — and once claimed, `buildPaidLinkRows` keeps the fulfilled link visible as a paid incoming row showing what actually arrived (verified receive amount, else deposit net, else the requested amount). A verified L2 receive whose `txHash` matches that row's `fulfillmentTxHash` is likewise omitted (`withoutPaidLinkReceives`); the receive stays in `TransactionStorage` for contact chat. Request actions wire through `features/contacts/requestActions.ts` — shared with the contact chat: decline signals the requester over XMTP, remind re-announces the stored row, cancel is a local status flip. Send routes into the contact send flow carrying the request through router state: the amount arrives pre-filled on the confirm step, an unsaved requester tag works (the send rail registry-resolves it), and a landed send fulfills the request — the local row flips to fulfilled with the tx hash, the requester is signalled `request-fulfilled` best-effort over XMTP, and an unsaved requester is saved as a contact (mobile's confirming-send auto-add). The feed assembly lives in `ui/screens/useActivityEntries.tsx` — shared with Home's recent-activity preview — with each entry carrying direction and pending flags that drive the page's All/Sent/Received/Pending filter chips. Counterparties resolve through front-core's shared `resolveContactByCounterparty` / `resolveContactForTx` (§3.3), so a saved contact renders its name + gradient-initial avatar (`avatarColors` seeded on the contact id, matching mobile) and an unsaved one falls back exactly like mobile — raw tag, truncated address, "Private Money", or "Faucet" for a zero-address mint. The hook owns both detail surfaces so Home and Activity don't duplicate open/close state: tapping an L2 transaction row opens `TxDetailModal` (mobile's TxDetail sheet): hero amount + status pill, date, and a transaction-id row linking to Aztec Scan; tapping an outgoing request-link row opens `RequestLinkDetailModal` to re-share the reconstructed URL; a fulfilled link shows a Paid pill and, when the matching receive has landed, a **Paid by** row (`payerForPaidLink` — saved-contact name or `@tag`). Creator paylink rows add the share section — a link-status pill seeded from front-core's shared `paylinkStatusFor` (the same row-derived lifecycle mobile shows: Unclaimed / Claimed / Refunded / Migrated / Expired) and refreshed against the chain on open (web runs no claim reconciler, so the stored claim flag only knows self-claims; refunded/migrated row flags win over a note-gone read since claim and refund share one nullifier), the tap-to-copy claim URL (`CopyableLinkRow` in `@obsidion/web-ds`, shared with request-link and paylink create/view), and Open link into the `/link` view, which offers the same copy affordance while a link is unclaimed.

**Request links (create + pay)** — `features/requests/`. Creation (`/requests/new`, inside the wallet gates): `NewRequestLinkScreen` derives a fresh SIPA via `getSipaDepositGateway().depositAddress({ fresh: true })`, awaits that address's `published` promise (`wallet.sendTx` of `broadcast_sipa_with_proof` — prove + submit, not L2 inclusion), then drives the shared front-core `mintRequestLink` (the same pure mint mobile uses — `Fr.random()` requestId, v3 fragment carrying `sipaAddress`, row stamping) through `createAndStoreRequestLink`, which awaits the `kind:"link"` row into the shared `RequestStorage` before exposing the URL, then renders the `uqr` QR + copy/share. A failed broadcast leaves no row and no URL (retry). The create button surfaces Receive's resolving/proving/broadcasting stage copy while that tx is in flight. Paying: the `/request#<fragment>` route (`RequestLandingScreen`) mounts **outside `AccountGate`** — an accountless visitor pays zero PXE boot — and branches synchronously on `loadOnboardedIdentity()`. With an identity it validates the packet (`validateRequestPacket`: soft expiry, `networkId` vs the node's rollup address, `tokenAddress` vs `tuple.l2Token`; legacy v1/v2 tolerated) and hands off to the existing contact send flow with the request in router state — `ContactPayScreen` starts on confirm for a fixed amount (amount entry for any-amount links), threads the packet's `requesterAddress` into `sendToContact`'s send-time pin, and on success calls `fulfillLinkRequestById`, the link-aware fulfil that signals the requester unconditionally (the payer has no local row for a link — `fulfillRequest`'s applied-gate would silently swallow the signal) with the packet's tag resolved fresh. Home's paste field routes request links too (`pastedLinkRoute` tries the paylink codec, then the request codec). Without an identity the route renders the accountless surface — the `.ww-onboard` two-column shell with the payment panel where the brand panel normally sits (a `--request` modifier keeps it visible stacked under 960px) beside the signup card ("Create an account" / "Enter with your passkey", both carrying `state.next` back to `/request#…` so finishing onboarding re-enters the pay flow). A packet with an embedded SIPA paints **immediately** from the fragment (copyable address + QR; no CCIP spinner); `resolveAccountlessRequest` then reads the deposit-fee floor and upgrades the QR to an EIP-681 `ethereum:<tuple.token>@<chainId>/transfer` URI carrying **requested + deposit fee** (the requester nets gross − fee; any-amount links get an amountless URI plus the fee-floor warning — at or below it the funds strand). The embedded SIPA is the payee: a tag pin (`resolveTagForCommit` + `requesterAddress`) that fails or mismatches is a warning, not a gate. Packets without `sipaAddress` still CCIP-resolve `<tag>.<ensDomain>` (viem-only; single-flight, 60s timeout — the resolver proves per resolution). Accountless limitations are stated on the page and here: legacy links without `tokenAddress` are rejected (token pairing unverifiable), and no XMTP identity exists so **no fulfilled signal is sent**. For a packet that carries `sipaAddress`, the creator's wallet joins a claimed `SIPADepositStore` record to the minted outgoing row by that address (`sipaRequestFulfillment`, armed from `useSipaDeposits`) and Activity collapses the matching deposit into the request row (mobile does the same via `requestLinkedSipaAddresses` on the Activity + Home feeds). An in-app L2 pay of the same link is collapsed the same way: the paid-link row is canonical and the matching receive is omitted from Activity; tapping it shows who paid. Packets without `sipaAddress` (mobile mint / CCIP consume-time resolve) still have no L1 join — the deposit credits via ordinary SIPA discovery but the request row stays pending. `paylink-web`'s `index.html` gains its only JS: a client-side `location.replace` hop that carries the fragment (which never reaches any server) from `paylink.zk.money/request` → the wallet's `/request` (and `/claim` → `/link`), with the wallet origin a TODO constant until DNS lands.

**Messaging (stage 3: full inbox — transfers, requests, connect-backs)** — `platform/xmtp/` implements front-core's XMTP client port over `@xmtp/browser-sdk`. Identity is shared with mobile: signer + inbox address derive from the in-memory MSK (`deriveXmtpSigner(msk.toBigInt())`), the SQLite-over-OPFS DB is encrypted under the shared `deriveKeyFromSecret(msk, "xmtp-store")` key (re-derived every session, never persisted), and warm start (`Client.build`) is keyed by a cached inboxId under `xmtp.v2.inboxId.<xmtpAddress>` (the XMTP address derived from the MSK) so two accounts on one origin each keep their own installation — a leftover unkeyed `xmtp.v2.inboxId` is ignored and dropped after a successful start; a warm start that throws or whose local DB holds no registered installation (stale flag after a wallet re-create, OPFS wipe, or env switch) closes the built client and falls back to a cold `Client.create`, since `Client.build` never registers and every network op would otherwise throw "Uninitialized identity"; XMTP `env` comes from `config.xmtpEnv` (defaults `"dev"`, matching mobile; `VITE_XMTP_ENV` overrides). The browser-sdk's OPFS VFS is single-connection, so the client is visibility-scoped behind the `xmtp-client` Web Lock (KTD-3): `XmtpMount` (inside the unlock gate) constructs it only in the visible leader tab; a hidden leader closes + releases, a visible non-leader holds a pending request and auto-promotes, a hidden non-leader withdraws its request. `messagingCapability()` (Worker + WASM + OPFS + Web Locks) gates construction, and `MessagingBanner` on the contacts surfaces renders "wallet open in another tab" / an unsupported-browser note while directory/add/delete/my-code stay functional. As leader, the mount runs the hoisted receive driver with the full receiver set wired over web adapters (`platform/xmtp/adapters.ts`): `TransferReceiver` verifies incoming transfer DMs through front-core's shared claim-verification factory (`createTokenTransferVerifier` — claims parse, PXE sender registration, `TokenService.verifyTransferClaims`; both platforms' adapters are thin delegates, web adding a transient not-ready guard) with the sender tag always forward-resolved through the Registry with a fresh manifest — the contact cache is display-only — writing verified rows into the shared `TransactionStorage`; `RequestReceiver` lands payment-request lifecycle messages in the front-core `RequestStorage` (serialized under its own `requests-write` Web Lock — the leader's receiver and any tab's compose/decline share the store), and on web the lane is sender-authenticated: a request is accepted only when the DM peer matches the Registry's freshly-resolved published XMTP binding for the claimed tag, and a fulfilled/declined flip only when the peer owns the stored row's tag — mismatches are skipped without persisting, registry transport failure defers and retries, never accepts (mobile stays content-only dispatch until it wires a resolver); `ConnectBackReceiver` completes the handshake loop. Web wires `registerL2` like mobile: a first-time verified sender auto-adds to the contact book (idempotent `addOrMergeContact`; an existing colliding row wins) and the row attributes by the registry-verified `senderTag` (a saved contact's tag wins), with the raw address kept on `senderL2Address` — and no consent writes happen in the receive path (the driver only processes allowed/unknown conversations, matching mobile). Catch-up is explicit (KTD-10): a fresh installation runs a history sync (`sendSyncRequest` + `syncAllDeviceSyncGroups`), and every leader acquisition (unlock / tab promotion) runs one full cursor drain, with the shared inbox state flipping `catching-up → ready` at drain completion or a bounded deadline, whichever comes first (the drain continues in the background) — local content renders throughout; the flag is display-only for chat surfaces. The pending connect-back outbox flushes as the leader comes up. Leader client construction is itself time-bounded: a failed or timed-out construction surfaces as a retryable error banner and retries on the next visibility transition, while the unsupported state is reserved for the capability probe. The shared `@obsidion/sdk` codecs register as-is — browser-sdk's codec interface is the registry-free content-type-primitives shape they already implement. Wallet reset wipes the OPFS DBs + cached inboxId and best-effort revokes the installation (`wipeXmtpLocalState`).

**Withdrawals** (`features/withdraw/`) use the ClaimFPC-sponsored withdrawal flow (§2.4.2).
`withdrawGateway.ts` creates a `WithdrawalRecord` before signing, calls
`TokenService.exitToL1PrivateSponsored`, then calls `markMined` and starts the shared
`WithdrawalTrackingService`. The service is initialized once per page load from the tuple through front-core's
`resolveWithdrawalWiring` and an sdk `L1WithdrawalFinalizationReader` over the config's L1 RPC. Web
does not implement cancellation or racing. If the call throws, the record remains (`failed` only reflects a pre-mine
error — the sponsored send resolves after the L2 receipt), and post-mine retries are `tracker.retry`
only ("Check again" on a `delayed` row), and never burns again. The Activity tab renders the
`ActivityFeed` union of SIPA deposits and withdrawals. Mounting `useWithdrawals` restarts the
watcher so records left in-flight by a closed tab resume advancing. `WithdrawScreen` offers the
injected wallet's connected account as a recipient quick-pick alongside a pasted address.

**L1 address screening (Predicate).** Front-core's `AddressScreener` (§3.3) screens every user-provided L1 address before use. The withdrawal form calls debounced `useAddressScreening` after the recipient parses. Continue requires a `compliant` result. A blocked result displays the policy reason, and a transport error blocks submission with a retry option. The connected-account shortcut uses the same address-specific check. `submitSponsoredWithdrawal` screens the address again immediately before creating a record or burning tokens. Add-funds screens the connected depositor EOA and disables Deposit until it passes. These client checks must match the relayer because oxide applies the same Predicate policy during sweeping and batching. A blocked address after submission could leave a burned withdrawal unfinished or a deposit unswept. The client explains the reason before submission and must use the relayer's `verification_hash` to produce the same result. `loadConfig` resolves `VITE_PREDICATE_API_KEY`, `VITE_PREDICATE_VERIFICATION_HASH`, and `VITE_PREDICATE_CHAIN`. Screening is enabled only when all required credentials are present. Environment files may contain only the chain or base URL without enabling screening. A partial credential set causes an error. If credentials are absent, `passThroughScreener` disables screening, but mainnet's `loadConfig` rejects this configuration. The API key is included in the public bundle by design because a policy result is not secret; use a rate-limited, replaceable key. The relayer remains the enforcement point. `ScreeningProvider` is initialized at the asset access check, so wallet and paylink screens share one screener and result cache. Analytics records only `screening_blocked` and the flow name, never the address. Predicate's API does not send CORS headers, so browsers access it through the same origin. `baseUrl` defaults to `/svc/predicate`. Vite development and preview servers proxy this path to `PREDICATE_TARGET`; deployed builds use a `vercel.json` rewrite for only `/v2/attestation`, like the nearby enclave rewrite. Both use Predicate's production API by default. That API supports every chain, including Sepolia, so a network change requires only a new `VITE_PREDICATE_CHAIN` value and policy. It is also where API keys are issued; each service tier rejects keys from the other tier with 403. The oxide relayer uses the same base URL.

**Cached rendering and skeletons.** Each persisted record source displays its last known state before querying the chain. `useSipaDeposits` and `useWithdrawals` use front-core's `useCachedRecords` (§3.3). `useActivityEntries` combines their hydration fields with the first reads from the transaction and request stores into one `hydrated` field. Home and Activity display an empty state only after this field is true. Before that, they display rows from `ui/Skeletons.tsx`. Home also displays a balance skeleton until `useBalance().balanceKnown` has either a cached or current value. This prevents the UI from showing `No activity yet` or `$0.00` before data loads. Current chain state from SIPA synchronization, the withdrawal tracker, and the asset layer replaces the stored state and updates the UI through the same subscriptions. `getSipaDepositGateway()` starts store hydration when constructed, so one-time readers outside the hook, such as SIPA deposit rows in the contact chat, receive cached records from the list-change event after loading.

**Build**: the prod build needs two vite plugins (`vite.config.ts`, ported from aztec-kit's
`@aztec-kit/common`). `sqlite-runtime-assets` emits `@aztec/sqlite3mc-wasm`'s `sqlite3.wasm` +
`sqlite3-opfs-async-proxy.js` into `assets/` under their original names. The sqlite3mc loader
resolves both through a runtime `locateFile` that the bundler cannot detect. Without the plugin, the request receives
the SPA `index.html`, `WebAssembly.compile` rejects the `text/html` body, the PXE store
does not open, and every route remains on the startup screen. Only `vite preview` (the e2e) uses this path; development
serves the files directly from `node_modules`. `wasm-content-type` performs the equivalent task for the development server (Vite does not set
`application/wasm` for node_modules/@fs paths). In-browser WASM proving is real and
Playwright-covered (`e2e/`): ~26s wall-clock for claim + sync + prove + mine on a 16-thread desktop
(U3).

### 3.9 Desktop launcher (`packages/web-wallet-desktop`)

This Electron app runs the web wallet on the user's computer when zk.money hosting is unavailable. Electron only packages and manages the process. It serves the built wallet bundle from a loopback HTTPS server with the same behavior as the Vercel deployment, then launches the user's installed Chrome with the wallet's production origin mapped to that server. Existing passkeys continue to work because the page uses the production origin. No zk.money server is involved. Chrome also provides the iCloud Keychain and Google Password Manager passkey integrations that Electron's Chromium does not provide.

L1 transactions (funding a deposit) can't use a wallet extension — the dedicated profile has none — so the launcher coordinates them: the wallet sends the prepared transaction to the launcher, which opens a helper page in the user's *default* browser (plain-HTTP loopback, where their MetaMask extension runs) for approval and returns the hash; the same channel is intended for future self-submitted flows such as rollup-exit refunds.

During an outage, users can override transport endpoints on a settings page served by the launcher. These endpoints are the L1 RPC, Aztec node, and enclave URL. Users cannot edit the registry, oxide manifest sources, or contract addresses because they determine what the wallet trusts. They will remain fixed until those documents are signed. If the live registry is unreachable, the address-registry document uses a snapshot included at build time. Onboarding through account-service and X sign-in requires its configured origin and is unavailable during an outage. Existing accounts continue to work, but users cannot register new accounts.

The bundle executes under the production origin, so packaging, signing, and distribution are security-critical: release macOS builds are signed and notarized when the signing secrets are configured, Windows signing is pending a cloud-signing service, and releases include a `SHA256SUMS` file. The package is not a pnpm workspace member (own npm lockfile). Build, configuration, the settings/override mechanics, and the tag-triggered installer release workflow are documented in the package's [README](packages/web-wallet-desktop/README.md).

---

## 4. Testing and CI

### 4.1 Frameworks

- **TypeScript/JavaScript:** Vitest across every package. Coverage available via `--coverage`
  (`@vitest/coverage-v8`); no enforced global threshold today beyond the user-global rule.
- **Solidity:** no active Obsidion-owned Solidity package; vendored oxide L1 contracts are built by
  `scripts/build-oxide-tee.mjs` where SDK/backend tests need ABIs and bytecode.
- **Noir contracts:** Aztec TXE tests (`#[test]` + `TestEnvironment`) run in-process via
  `aztec test`; `oidc_key_registry/src/test.nr` covers the OidcKeyRegistry state machine
  (operator/guardian roles, JWK/aud add+remove, generation rotation, issuer scoping, pause). Not yet
  included in CI.
- **Mobile E2E:** Maestro YAML flows (`packages/mobile/wallet-mobile/maestro/`) for iOS simulator;
  black-box, no source access needed. Not yet included in CI.
- **PreviewApp:** SwiftUI `#Preview` blocks executed via Xcode (optionally driven from Claude Code
  via `xcrun mcpbridge`).

### 4.2 Test layout

| Package                | Test location                                                                                                      | Notes                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`                 | —                                                                                                                  | Library has no runtime; checked transitively + via core-isolation guard.                                                                                                          |
| `contracts`            | `ContractService` unit tests (Vitest); `oidc_key_registry/src/test.nr` TXE suite (`aztec test`)                    | Vitest requires `@obsidion/core` built; TXE tests run in-process, no sandbox.                                                                                                     |
| `sdk`                  | `packages/sdk/test/{alpha_account,paylink,token,email,obsidion-wallet,pending,testnet,token,utils,xmtp}`           | Sandbox + Postgres required.                                                                                                                                                      |
| `front-core`           | per-class unit tests                                                                                               | Builds sdk first transitively.                                                                                                                                                    |
| `backend/*`            | per-service `vitest.config.ts`; backend-root `test/fpc/` FPC-helper suite (`pnpm test:fpc`, own sequential config); the rest of backend-root `test/` via `pnpm test:unit` (`vitest.unit.config.ts`, excludes `test/fpc/`) | `account-service`, `zkmoney-api`, FPC deploy helpers. `test:unit` needs no sandbox but does need the contract artifacts + built sdk, so CI runs it in the `fpc-helpers` job.                                                                                                                          |
| `proving-progress`     | minimal unit tests                                                                                                 | EventEmitter only.                                                                                                                                                                |
| `mobile/wallet-mobile` | Vitest unit + Maestro YAML                                                                                         | E2E flows: `onboarding.yaml`, `faucet.yaml`, `send-token.yaml`, `browse-all.yaml`.                                                                                                |
| `web-wallet`           | Vitest unit + Playwright e2e                                                                                       | CI `web-wallet` job runs typecheck + Vitest (builds the front-core chain first); Playwright e2e uses its own bundled Chromium (`playwright install`) and needs the sandbox stack. |

The SDK tests require the most resources: each subdirectory requires a sandbox on `localhost:8080` and
Postgres on the standard port. CI starts these sequentially in `ci-sandbox.yml`.

### 4.3 GitHub Actions (`.github/workflows/`)

| Workflow                     | Triggers                                                                                                                                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml` | push (main/alpha/next), PR (incl. `ready_for_review`) | **The only required status check.** A `detect` job resolves the PR's (or pushed commit's) changed-file list into domain flags via the GitHub API — the domain table is in `.github/scripts/detect-domains.mjs`, which also runs as a CLI (`git diff --name-only origin/next... | node .github/scripts/detect-domains.mjs`) to check what a diff would trigger before pushing. It conditionally calls each suite below as a `workflow_call` sub-workflow (plus one inline job: `desktop-checks`, the short `desktop`-flagged check over `packages/web-wallet-desktop` — `npm ci --workspaces=false` with the Electron binary download skipped, syntax check, and the electron-free smoke test; installer builds run only on release-web-wallet-desktop.yml's tag and dispatch schedule), and a final `gate` job `needs:` all of them with `if: always()`. Branch protection requires `ci / gate` and never an individual job name — GitHub resolves a skipped `needs` as passed, so a documentation-only PR reports success with every suite skipped, and no matrix-interpolated job name has to be configured in branch protection. `gate` checks `detect`'s own result too: an errored `detect` skips every suite, which would otherwise appear successful on a run that tested nothing. `detect` fails open — an edit under `scripts/` or `patches/`, a root manifest/lockfile change, or a diff past the changed-files page budget sets every flag except `mobile`, which uses a narrower default of its own (`ci-bb-rn.yml` plus the bb-rn helper scripts) because macos-15 runner time is the most limited runner resource in the repository. `.github/**` is deliberately outside that list: a workflow or CI-script edit is included in nearly every CI-related PR and would otherwise run the full suite each time. The cost is that a CI-only PR runs no test suite — a change to a suite's own workflow has to be tested by a PR that also touches that suite's sources, or by `workflow_dispatch`. Documentation — `**/*.md`, `**/*.mdx`, and everything under the top-level `docs/` directory — is excluded before flags are computed, so a docs PR runs nothing but `detect` and `gate`. That exclusion cannot be a `paths-ignore` on the workflow: a filtered-out workflow never reports `ci / gate`, and branch protection then leaves the required check at "Expected" and blocks the merge. Push events resolve the full `before...after` compare range rather than the tip commit — `next` permits rebase merges, which push N commits. The suites it calls have no `pull_request`/`push` trigger of their own; a second trigger there would run every suite twice. |
| `ci-unit.yml` | via `ci.yml` (`app`/`sdk`/`mobile` flags) | Merged `ci-backend.yml` + `ci-core.yml` + `ci-mobile.yml` into one matrix — four suites over a single setup definition instead of three near-identical workflow files, three pnpm-store cache entries, and three sets of setup minutes. `address-registry` + `config-service` + `zkmoney-api` (former `ci-backend.yml`): matrix. `core-isolation` (former `ci-core.yml`): runs `scripts/verify-core-isolation.mjs` — scans compiled `dist/` and fails if `@obsidion/core` resolves into SDK/contracts or `@aztec/*/dest` runtime code. This is the structural guard on the layering rule. `mobile-wallet (vitest)` (former `ci-mobile.yml`): builds `@obsidion/core`, runs Vitest in `wallet-mobile`. Per-suite matrix flags (`needs_oxide`, `needs_foundry`, `build_core`, `build_oxide`, `run_mobile_install`) gate the setup steps each suite actually needs. |
| `ci-drift-guards.yml` | via `ci.yml` (`drift_vk` and `drift_paylink` flags, passed as `workflow_call` inputs so each guard runs only for its own sources); daily schedule (the oxide-manifest job only); dispatch | Merged `ci-app-attest-vk-drift.yml` + `ci-paylink-freshness.yml` — both are drift guards over committed artifacts and constants, and both need the same Aztec toolchain, so combining them removes a redundant Aztec install. `vk-drift`: regenerates the circuit + VK and runs `git diff --exit-code` on `packages/core/src/constants/index.ts` and `packages/contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json`. Catches the "fresh VK against stale bytecode" class of silent on-chain reverts in the FPC's recursive verifier. 30-min timeout because `Barretenberg.new({}).getVerificationKey` has stopped responding before. `paylink-drift` runs without compiling in CI. No paylink address is encoded in bytecode: the token, OIDC registry, and zkJWT vkey hash are per-deposit note bindings. Default mode runs **Check C** (class ids recomputed from locally built artifacts == `EXPECTED_PAYLINK_CLASS_IDS`; it skips when no paylink artifacts exist and fails when only some exist) and **Check D** (`ZKJWT_VKEY_HASH` == the plain-Poseidon2 hash of the committed zkJWT vk and `ZKJWT_VK_BASE64` == those exact vk bytes). To fix Check C or D, run `pnpm run:deploy:testnet --version <version> --recompilePaylinks` from `packages/backend`. The `oxide-manifest-drift` job runs **Check B** on the daily schedule and on manual dispatch (registry `assertedToken` testnet address == the pinned live Oxide manifest's `l2Token`). Check B failures do not block pull requests or pushes. To fix Check B, run `pnpm sync` from `packages/backend/address-registry` and commit the updated registry. Do not recompile paylinks. |
| `ci-bb-rn.yml` | via `ci.yml` (`mobile` flag); `workflow_dispatch` | macos-15. Checks that all eight crypto fixture categories are committed and use the same version as `@aztec/bb.js`; resolves `BARRETENBERG_VERSION` from `Nargo.toml`; builds bb-rn.js TS + Rust slice for sim-arm64; starts an iPhone simulator dynamically; runs `bbrntester.app`; reads `[BBRN_TESTER]` markers via os_log + console-pty; waits up to 25min for `ALL_TESTS_DONE`. This checks cryptographic parity between TS/WASM and iOS Rust. Two wall-clock optimizations: the built frameworks (`BBRN.xcframework` + the per-generation `BBRN_v4`/`BBRN_v5` built by `build-generations.sh`) are cached as one unit under an exact-input key (hash of all tracked `native/Rust/**` + `native/Rust-v5/**` sources + the build scripts + barretenberg tag + Xcode version, with **no** `restore-keys`: any input change rebuilds from source, so a stale framework is never reused, and the Rust toolchain/cargo-cache/build steps are skipped on a hit); and the simulator starts in the background immediately after Xcode selection so it overlaps the builds (a `bootstatus` check completes before installation and launch). |
| `ci-postgres.yml` | via `ci.yml` (`backend`/`sdk` flags) | One job: `account-service` (typecheck + store/unit vitest on a throwaway Docker Postgres, then the local-anvil e2e). The e2e starts `anvil --odyssey` for the EIP-7951 P-256 precompile at 0x100 and asserts the precompile is live before running — Foundry is fixed (`foundry-toolchain` `version`) at a release that includes `--odyssey`. Later Foundry releases removed it, which caused the end-to-end test to skip and report success. |
| `ci-sandbox.yml` | via `ci.yml` (`sdk`/`contracts`/`wallet`/`backend` flags — `backend` because `fpc-helpers` runs `packages/backend`'s unit and FPC suites) | `build-contracts` compiles Noir once, caches its own build for skip, and uploads `target/` as a run-scoped artifact; the six consumers each `needs: build-contracts` and run in parallel, downloading that artifact — `build-contracts` → {`contracts-unit`, `sdk-tests` (sandbox; sub-tests: alpha_account, OIDC key registry, token, paylink variants), `fpc-helpers` (the backend `test/fpc/` FPC deploy-helper suite via `pnpm test:fpc`, plus two sandbox-free steps that live here because they need this runner's artifacts + built sdk: the backend `pnpm test:unit` for the ClaimFPC config hash, and the sdk `feePaymentMethod/` suite for the gas inventory — the derivation consistency check and the declared-limits arithmetic, which no sandbox run can catch since sandbox fees are about 200,000 times lower than testnet fees), `front-core`, `web-wallet` (builds the front-core chain, then typechecks + Vitest-tests the browser wallet; no sandbox), `web-wallet-e2e` (starts all local services via the shared `scripts/dev-env/sandbox-up.sh` (`pnpm sandbox:up` from `packages/web-wallet/`) — anvil+P256, `aztec start --local-network`, vendored-oxide compile, oxide/obsidion/ClaimFPC deploys, backend services + mock TEE, run with `--no-ticker` (the block ticker advances the chain clock by about 72 seconds per block, about nine times wall-clock speed, and can move it past UTC midnight, causing the App Attest FPC day-freshness check in §2.2.2 to fail; these tests mine the blocks they need) — then runs the Playwright e2e (`onboarding`, `paylink`, `smoke`) against a `vite preview` prod build with Playwright's own bundled Chromium, cached in `~/.cache/ms-playwright`; in-browser proving is **off** via `VITE_PROVER_ENABLED=false` — the sandbox sequencer accepts unproven txs, so the flow runs in seconds, and real WASM proving is exercised locally, not per-PR)}. `sdk-tests` is a 4-shard matrix: the seven vitest invocations keep their exact commands, env, and services (each shard runs its own sandbox), but are distributed across parallel runners balanced by measured duration, so the job's wall time is the slowest group rather than the sum of all seven. The sdk claim-FPC suites (`test/fpc/`: NameClaim sponsorship, AssertedToken TEE paylink, and the SIPA self-broadcast suite, which witnesses the `sipa_user_resolution` circuit through noir_js and proves via bb.js) run in the `fpc-helpers` job instead — its runner has the same sandbox + sdk build, and it otherwise runs a single suite. The `fpc/` run includes the ClaimFPC Merkle-policy benchmark (`claimFpcBench.test.ts`: per-circuit gates via `profileTx`, metered DA/L2 gas, mined fee, per batch shape); the job publishes its markdown table to the run's step summary and uploads a `claim-fpc-benchmark` artifact only when the run actually rewrote `packages/sdk/benchmark/claim-fpc-merkle/` — the results are committed, so presence alone would let a skipped benchmark republish the committed table as a fresh measurement. `packages/sdk/benchmark/claim-fpc-baseline/` contains the pre-Merkle numbers the current results are diffed against. The `fpc/` run also includes the transfer-flow benchmark (`transferBench.test.ts`: the web wallet's simple L2 send — the ClaimFPC-sponsored TEE-attested transfer in its steady-state `sponsor` and folded first-send `subscribe_with_name_claim` shapes, plus a plain TestToken transfer isolating the asserted-note + `publish_da` cost; because those shapes are staged, the bench simulates and runs the finalizer itself and profiles the FINALIZED payload — capsules, `publish_da` and all — where a naive `profileTx` of the builder's payload would only see the preparatory sim shape). Same publish-if-rewritten mechanics into `packages/sdk/benchmark/transfer-flow/` and a `transfer-flow-benchmark` artifact. In `sdk-tests` and `fpc-helpers` the sandbox starts in the background, and the tests wait for readiness after installation and the SDK build. This overlaps sandbox startup with work that does not need it. |
| `codex-pr-review.yml`        | PR with the `codex-review` label (opened/synchronize/reopened/ready_for_review/edited-base/labeled; skips drafts, fork PRs and Dependabot) | Advisory automated PR review, opt-in per PR via the `codex-review` label and split into two jobs so the model has no write access: a read-only `review` job (`contents: read` + `pull-requests: read`) checks out the PR merge ref (falling back to the head ref), collects findings already posted by earlier runs (GraphQL review threads filtered to first comments authored by github-actions with the severity badge, including resolved threads, merged with the machine-readable `codex-findings-v1` record each published review embeds so summary-only findings are covered too; deduped by path + normalized title, size-capped, and returning an empty list on any failure rather than blocking the review), and runs `openai/codex-action` (pinned by SHA, `sandbox: read-only`, `drop-sudo`; `OPENAI_API_KEY` is a repository Actions secret) with a repo-specific prompt covering funds/privacy/fee-sponsoring-abuse priorities, Noir constraint safety, amount arithmetic and the layering import rule, returning findings as strict JSON; the prior findings are embedded in the prompt with an instruction to compare by substance and not re-report the same underlying issue (resolved or not), so re-reviews after new commits report only genuinely new issues. A separate `publish` job (no OpenAI secret, `pull-requests: write`) parses that JSON, removes any finding whose path + normalized title exactly matches a previously posted finding as an additional check after prompt-level deduplication, and posts one grouped review with inline comments plus the hidden `codex-findings-v1` record, rendering unparseable or unanchorable findings in the summary body so a malformed response cannot be mistaken for a review with no findings; when everything was already reported, the summary says "no new issues" with the prior count rather than stating that the review found no issues. Per-PR concurrency cancels superseded runs; `allow-bot-users: claude[bot]` lets Claude-authored PRs be reviewed. Advisory only, never a required merge check.                                                                                                                                                                                                                                                                                                                                                                                            |
| `add-oidc-aud-staging.yml` | `workflow_dispatch` (aud input) | Registers an OAuth client id as an aud on the staging OidcKeyRegistry in place — `oidc-jwk-cron`'s `update_aud.ts` under `NETWORK=testnet`, with `ADMIN_SECRET_KEY`/`FPC_PASSWORD`/`ADDRESS_REGISTRY_URL` from SSM and the `staging` environment as the approval gate. Exists because a registry redeploy makes active paylinks unusable (each stores the registry address at deposit, §5.2) — mutating the live instance is the only safe way to admit a new application's client id. |
| `deploy-backend-prod.yml`    | tag `v[0-9]*`; `workflow_dispatch`                                                                                                             | Deploys the production backend using the same process as `deploy-backend-staging.yml`: builds the service images (`Dockerfile.service`), pushes to the immutable `obsidion-prod` ECR as `<service>-<sha>`, registers a new task-def revision, and updates each ECS service (register-only for scheduled tasks). The initial launch deploys **account-service only** — `oidc-jwk-cron` is deferred: commented out in the workflow and gated off via `enable_oidc_jwk_cron = false` in the production `iac/deployment` configuration (re-enable per the prod-deploy-runbook's "Re-enabling deferred services" section). Assumes the `github-actions-admin-prod` OIDC role (`iac/accounts/prod/deploy-role.tf`'s `module.deploy_oidc`, no static creds) via `environment: production`, whose required reviewers approve the deployment. It uses no build cache, producing each production image from scratch. Before updating services, it runs `TIER=prod iac/scripts/validate-secrets.sh`. A `build_only` dispatch input builds and pushes without updating services.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `publish-config-profiles.yml` | `workflow_dispatch` only | Publishes one config-service profile document (§5.3) to the tier's bucket and invalidates its edge path. Validates every committed document first, assumes the staging deploy role (whose `config-service` inline policy in `accounts/nonprod/oidc.tf` grants exactly the bucket + invalidation), and calls the package's publish CLI — the publish logic is implemented in `packages/backend/config-service/src/publish.ts`; the YAML only supplies credentials and arguments. Dispatch-only by design: a profile edit (notably a `canonical` cutover) is a deliberate operator action, not a deploy side effect. `dry_run` prints the publish plan without AWS. Bucket/distribution come from environment-scoped repo variables (`CONFIG_SERVICE_BUCKET`, `CONFIG_SERVICE_DISTRIBUTION_ID`), seeded from the app root's Terraform outputs. |
| `ci-infra.yml` / `deploy-infra.yml` | `ci-infra`: `pull_request` (`opened`/`synchronize`/`reopened`/`ready_for_review`) on `iac/accounts/**`, `iac/deployment/**` or `iac/modules/**` minus `**.md`, scoped to `next`. `deploy-infra`: `push` on the same paths, plus `workflow_dispatch` (one boolean per root, `plan_only`) | Terraform `check`/`plan`/`apply` for the three roots — the two account roots plus the joint `iac/deployment` tier root (`-var environment=staging\|prod`) — replacing the four `upgrade-{staging,prod}-{core,app}-infra.yml` workflows, which shared one job body and differed only in root, role, environment, and which triggers started each job. They are grouped by required credentials rather than by plan versus apply. **`ci-infra.yml`** is a `workflow_call` callee of `ci.yml` and contains `check` and `plan`, **`deploy-infra.yml`** is push/dispatch-only and contains `apply`, so no apply job appears on a PR it could never run in. `ci-infra.yml` is one ungated `check` — `terraform fmt -check -recursive` for the whole tree, then `init -backend=false` + `validate` across the three roots at `-P4` — plus `plan-accounts-nonprod`/`plan-staging-app`, each gated on its own boolean. `-recursive` is required. A root's own `fmt -check .` does not descend into `../../modules`, so no check covered the 18 shared modules; validate needs no additional recursive check, since a root's validate reports errors inside the modules it references. The five modules no root references are left unvalidated deliberately — an invalid unused module cannot affect AWS because the first root that references it will fail validation. `deploy-infra.yml` is `apply-accounts-{nonprod,prod}` + `apply-{staging,prod}-app`, one per root+environment (the two app jobs share the joint root under different flags). **There is no root table.** Every job passes its own id — `${{ github.job }}` — to `tf-check.sh` / `tf-plan.sh` / `tf-apply.sh`, and `tf-root.sh` derives the root — and, for the joint root, the `-var environment` value — from it (`apply-accounts-prod` → `iac/accounts/prod`; `apply-prod-app` → `iac/deployment` as prod; failing if no such directory), so this mapping prevents one job from acting on another job's root and requires no separate validation. Each root-specific value remains in its job: the literal `environment:` and the literal role secret on each apply job, rather than a ternary over a matrix value. The four flags are ordinary rows in `detect-domains.mjs`'s domain table, with an `allIac` default that deliberately differs from the broader `all` — `all` is true for a lockfile or `patches/` edit, and these flags assume an AWS role. Both workflows run the same four-line loader, so a PR and a push resolve roots the same way. The three roots: `iac/accounts/nonprod` (DNSSEC signing, `dnssec.tf`, plus the tier's three CI OIDC roles in `oidc.tf` — `module.oidc`/`module.oidc_infra`/`module.oidc_infra_plan`); `iac/accounts/prod` (one flat root: `dns.tf`, the zk.money zone + DNSSEC; `oidc_roles.tf`, the two infra-core OIDC roles — formerly two roots with their own state, merged so `oidc_roles.tf` could reference the DNSSEC key directly instead of a cross-root `terraform_remote_state` read; and `deploy-role.tf`, the `github-actions-admin-prod` deploy role relocated from the old prod app root); and `iac/deployment` (VPC/ALB/RDS/ECS/ECR/WAF/CloudFront/address-registry/secrets/paylink-lambdas/account-service/oidc-jwk-cron — the whole tier, both environments, one state per environment behind an init-injected backend, every per-tier input an inline `environment` ternary in `environment.tf`, with a caller-identity interlock). **`check`** (fmt + `init -backend=false` + validate) has no AWS credentials, no OIDC and no environment, and covers every relevant root, including production. Production has no other pull-request validation. **`plan`** covers only the staging targets: `accounts/nonprod` and the joint root configured for staging. This also tests the resource code that production applies. `github-actions-infra-staging-plan` trusts subject `repo:<repo>:pull_request`, so the job must not declare `environment:` because that would prevent role assumption. CODEOWNERS approval on `/iac/` is required before merging. The plan does not change infrastructure. **Prod roots never plan on a PR** — `github-actions-infra-core-plan` trusts `environment:infra-core` only (`iac/accounts/prod/oidc_roles.tf`), so its plan could never run without a reviewer releasing the token, which would put a human in the merge path of any required status check; production accesses AWS only through `push`/`workflow_dispatch` behind its environments, and `apply` re-plans before applying regardless. The `core-infra` label was also removed because there is no pull-request production plan for it to control. The accounts/prod `pull_request_target` fork path was also removed because it is unreachable while forking is off on the repo (`allow_forking=false`) and org-wide (`members_can_fork_private_repositories=false`); restore it from git history before re-enabling forks. **`apply`** jobs each name their `environment:` and role secret literally — `staging` for the staging pair, `infra-core` for accounts/prod, `production` for the prod app — and have per-job `concurrency`, so a staging apply never queues behind a prod one, preserving the four predecessors' separate groups. The staging pair and accounts/prod apply on a merge to `next`; `apply-prod-app` has no `push` condition at all and additionally verifies the dispatched ref is `main`'s current HEAD via the API before accessing AWS, so this cannot bypass the `main`-only-fast-forwards-from-a-staging-proven-`next`-commit promotion invariant (§4.2/strategy doc). `PLAN_ONLY` creates a plan without applying it, under the same environment gate either way. **Adding a root requires three jobs and a flag.** accounts/prod's old `discover` behaviour — automatically selecting any subdirectory containing a `*.tf` — was removed with the table, and `tf-root.sh` now fails on a job id whose directory does not exist. This removes an unused capability and avoids a root table. This infrastructure is deliberately outside the `rc*` and `v*` tag model because it is not included in an app release. **The roles.** The prod account root's two (`iac/accounts/prod/oidc_roles.tf`'s `module.oidc`/`module.oidc_plan`) are both gated by the same `infra-core` environment rather than by policy shape: `github-actions-infra-core` (apply) is `AdministratorAccess` plus a no-op `AllowAll` permissions boundary, the same pattern used by the admin deploy role in `deploy-role.tf` in the same directory — deliberately not hand-enumerated, since an enumerated policy can't grant itself the `iam:PutRolePolicy`/`iam:CreateRole` it would need to modify its own role, which previously required one manual apply outside CI (the `kms:GetKeyRotationStatus` fix). `github-actions-infra-core-plan` is AWS-managed `ReadOnlyAccess` restricted by an inline Deny policy: `kms:Describe*`/`kms:Get*` denied everywhere except the root's own DNSSEC key (a direct `aws_kms_key.dnssec.arn` reference now that both are defined in one root) plus its alias pattern — `ListAliases`/`ListKeys` stay global, neither having resource-level ARN support — and `secretsmanager`/`ssm` reads denied outright (the root owns no resource in either service). Staging's pair is defined once, in `iac/accounts/nonprod/oidc.tf`, and shared by the account root and the staging tier — a resource's ARN doesn't depend on which root's `*.tf` declared it, so one policy covers both without per-root roles. Both are wildcarded for each AWS service family used by either root's modules, ARN/prefix-scoped wherever `local.name_prefix` makes that mechanical (ECS/RDS/ELB/ECR/Lambda/DynamoDB/KMS/SSM/CloudWatch Logs/EventBridge Scheduler/IAM) and left `Resource "*"` only where AWS gives no ARN naming control (EC2, CloudFront, ACM, application-autoscaling) — plus two statements (address-registry CloudFront invalidation, the WAF ACL) widened to `Resource "*"` because the referenced resource is stored in the staging tier's state (`iac/deployment`), has an AWS-assigned opaque id, and the account root has no `terraform_remote_state` read into it. Deliberately broader than accounts/prod's, since CODEOWNERS + the branch policy + the OIDC trust scoped to `environment:staging` already restrict the merge before the role ever runs. Their self-role-read grant covers all three staging CI roles' state, including the pre-existing deploy-only `github-actions-staging` role (`module.oidc`), which doesn't match the `${local.name_prefix}-*` pattern the rest of these roots' IAM resources follow. Prod app reuses the existing `github-actions-admin-prod` role (`AdministratorAccess`, now defined in `iac/accounts/prod/deploy-role.tf`) and `AWS_DEPLOY_ROLE_PROD` secret — no new role, no new secret; that role may be narrowed later but does not need to change here. |
| `deploy-web-wallet.yml` | `workflow_run` on `CI` completion; `workflow_dispatch` | Prebuilt Vercel deploy of `packages/web-wallet` to the single zkpassport-org Vercel project — Vercel's build container never runs (it cannot clone the private `vendor/oxide` submodule nor run the Aztec/Foundry toolchains the bundle's statically-imported contract artifacts need). A `gate` job reads `workflow_run.conclusion` and selects the deployment slot. Failed or cancelled CI does not deploy. A push to `next` → production slot (used as staging; `main`/`alpha` don't deploy), PRs → preview slot gated on trusted `author_association` (`workflow_run` runs with secrets — same threat model as `pull_request_target`) **and** a wallet-relevant path filter (web-wallet + its full build dependency chain: design-system, front-core, sdk, contracts, core, l1-bridge, proving-progress, vendor/oxide, lockfiles, build scripts), with a `deploy-preview` label overriding both. The deploy job follows the same steps as the ci-sandbox `web-wallet` job (oxide submodule, `~/.aztec` + pnpm caches, front-core chain build) and resolves contract artifacts in this order — the shared `contract-artifacts-*` cache (key identical to ci-sandbox's), the triggering run's uploaded artifact, a full `pnpm build-contracts` rebuild — then runs these aztec-kit commands: `vercel pull --environment=<slot>` → `vercel build` (includes the `VITE_*` network target the workflow's build step writes to `packages/web-wallet/.env.production` — injected from GitHub repo settings rather than versioned in the file or set on the dashboard, with the deploy job's first step failing the run when any required one is unset (an empty value produces an empty string in the build — `loadConfig` coalesces only on undefined — and the bundle grep below cannot catch that); step environment variables alone are not available to the bundle because `vercel build` composes the build environment from the project's pulled env and does not forward the ambient `process.env`, so the step searches `.vercel/output` for both endpoints and fails the deploy if either is absent — the pulled project environment is added to the build's `process.env`, which Vite's `loadEnv` gives it priority over `.env.production`, so a remaining dashboard variable with the same name replaces one endpoint without notice while the rest still look right; build and output settings are set in `packages/web-wallet/vercel.json`, which also sets COOP and COEP headers for SharedArrayBuffer proving and the SPA fallback rewrite) → `vercel deploy --prebuilt --archive=tgz`, and creates or updates the preview URL in a pull-request comment identified by a marker. As a `workflow_run` workflow it executes the default branch's (`next`) copy of the file. Secrets: `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_WEB_WALLET_PROJECT_ID`, plus the two RPC endpoints `WEB_WALLET_NODE_URL` / `WEB_WALLET_L1_RPC_URL` — secret because keyed providers put the API key in the URL, though `VITE_`-prefixed values are included in a public bundle, so classifying them as secrets only keeps the key out of git and the run logs. Vars: `WEB_WALLET_NETWORK`, `WEB_WALLET_REGISTRY_URL`, `WEB_WALLET_ACCOUNT_SERVICE_URL`, `WEB_WALLET_PASSKEY_RP_ID` (the passkey `rpId` must equal the production alias's host, so only that alias can register accounts), `WEB_WALLET_ZKMONEY_API_URL` (the analytics ingest; deliberately absent from the presence check, so a deployment slot without an ingest endpoint receives an empty value and the client does nothing), `WEB_WALLET_GOOGLE_CLIENT_ID` (the Google OAuth **Web** client id for in-browser email-paylink claims — public by design, inserted at build time and checked in the bundle like the endpoints so the value is visible in the deploy log; unset hides the browser claim path, and the id must not also exist as a Vercel project env var, since the pulled value takes precedence over the build-time value), and the Predicate screening settings `WEB_WALLET_PREDICATE_VERIFICATION_HASH` / `WEB_WALLET_PREDICATE_CHAIN` / `WEB_WALLET_PREDICATE_BASE_URL` (plus the secret `WEB_WALLET_PREDICATE_API_KEY`) — also absent from the presence check because unset disables screening (§3.8), while a partial set causes startup to fail (`loadConfig` refuses it); when set, the bundle check also verifies that the verification hash is present in the output. `VITE_APP_VERSION` is set from the deploying commit SHA rather than a repo setting, so every event identifies the deployment that produced it. A Vercel Edge Middleware in `packages/web-wallet/middleware.ts` protects the entire deployment with HTTP basic authentication. It shares `basicAuth.ts` with the Vite development and preview server. Its route appears before `handle: filesystem`, so the 401 response also covers the enclave proxy. Credentials are provided through a source file, not environment variables. The workflow writes `basicAuthBuildSecrets.ts` from `WEB_WALLET_BASIC_AUTH_{USER,PASS}` before `vercel build`, because the edge runtime resolves `process.env` per request and a prebuilt deployment does not include the CI shell environment there (`.vc-config.json` has no `environment` for `v8-worker`); `process.env` still wins where set, so a project environment variable can change the pair without a rebuild. The committed stub contains no credentials. The build writes the credentials and fails a production deployment if the secret is unset or the built middleware bundle does not contain the user. The values appear only under `.vercel/output/functions`, never under `static`. One-time dashboard prerequisites (Root Directory empty, Git builds disabled) are documented in the web-wallet README's Deploy section. |
| `release-web-wallet-desktop.yml` | `push` on `desktop-v*` tags; `workflow_dispatch` | Desktop-installer release for `packages/web-wallet-desktop` (§3.9). Disabled until the repo variable `WEB_WALLET_DESKTOP_RELEASE_ENABLED` is set to `true` — every job depends on a `gate` job that checks it (and the same six-value presence check as deploy-web-wallet). A `bundle` job builds the platform-independent wallet bundle once on Linux, mirroring deploy-web-wallet's toolchain steps (oxide submodule, `~/.aztec` + pnpm + contract-artifact caches with identical keys) and the same `WEB_WALLET_*` variables and secrets, via `scripts/build-web.sh` with `SKIP_MONOREPO_BUILD` (install + front-core run as workflow steps for cache reuse); the bundle is shared as a workflow artifact to a 3-OS `installers` matrix (macos/windows/ubuntu) that installs the launcher dependencies (`npm ci --workspaces=false`), runs `npm run check && npm test` against the committed sandbox config, then creates `config/default.json` for the tier — `hostname` from `WEB_WALLET_PASSKEY_RP_ID` (the same variable the bundle sets as the RP ID, so host ≡ rpId by construction) and the `/svc/enclave` target parsed from `packages/web-wallet/vercel.json`'s rewrite destination (`packages/web-wallet/vercel.json` is the authoritative configuration for the TEE host) — and runs `electron-builder` (`--publish never`; installer version from the tag suffix via `extraMetadata`; dmg/zip + nsis + AppImage — the mac build signs and notarizes when the `DESKTOP_MAC_*`/`DESKTOP_APPLE_*` secrets exist and remains unsigned otherwise via `CSC_IDENTITY_AUTO_DISCOVERY=false`; Windows signing pending a cloud-signing service). On tag pushes a final job generates `SHA256SUMS` and attaches everything to a DRAFT GitHub release — a person must publish the release. |
| `deploy-launch-campaign.yml` | push to `main` or `next` (paths-filtered: the package plus `packages/design-system`, whose styles the bundle imports relatively); PRs from `ready_for_review` (drafts and fork PRs deploy nothing; the `vercel-deploy` label opts drafts in and re-triggers); `workflow_dispatch` | Deploys a prebuilt Vercel package for `packages/launch-campaign-web`: typecheck, then the three aztec-kit commands `vercel pull` / `vercel build` / `vercel deploy --prebuilt` (the Vercel project has no connected Git repo, so this workflow is the only deploy path). A push to `main` uses the production slot, and a push to `next` uses the `staging` custom environment (`--target=staging`); every other run creates a preview, with a stable `<project>-pr-<N>-<team>` alias, a GitHub Deployment record, and the alias appended once to the PR description. Preview and staging builds write `VITE_ENABLE_DEV_TOOLS=true` into the package's `.env.production.local` before `vercel build`, so both include the mock development tools (gear panel, avatar-toggled dev window, `?screen=` params) while production excludes them; it is a dotenv file rather than a step environment variable because `vercel build` forwards no ambient `process.env` (the same constraint deploy-web-wallet documents). The workflow uses a `VERCEL_TOKEN_<ACTOR>` secret when available and otherwise uses the shared `VERCEL_TOKEN`. |
| `release-prod.yml`           | `workflow_dispatch`                                                                                                                            | Promotes `next` to prod in one gated operation: takes a bare `X.Y.Z` version, verifies `rc-X.Y.Z` exists with a successful `deploy-backend-staging.yml` run behind it, fast-forwards `main` to that commit, then tags `vX.Y.Z` — firing `deploy-backend-prod.yml`. Pushes use a GitHub App token (`DEPLOYER_APP_ID` / `DEPLOYER_APP_PRIVATE_KEY` environment secrets), the only identity permitted to move `main` or push protected tags. Runs under `environment: production`, so required reviewers approve the promotion. FF-only by design: a diverged `main` fails the run (with the divergent commits in the log) — healing is a manual reset by a `main`-ruleset bypasser, per the strategy doc's baseline-reset procedure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `release-staging.yml`        | `workflow_dispatch`                                                                                                                            | Cuts the staging release candidate: takes a bare `X.Y.Z` version, tags the tip of `next` as `rc-X.Y.Z` and pushes it with the same GitHub App token. Runs under `environment: staging`. The pushed tag starts `deploy-backend-staging.yml` (`rc-[0-9]*` push trigger); a successful run is required before `release-prod.yml` checks before promoting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Draft PRs run no CI: every `pull_request`-triggered job checks `github.event_name != 'pull_request' || !github.event.pull_request.draft`, and the `pull_request` triggers include `ready_for_review` so marking a PR ready starts the run. For the app CI suites, that check is on `ci.yml`'s `detect` job, so skipping it causes every sub-workflow to skip while `gate` still reports. `push` triggers are restricted to `main`/`alpha`/`next`, so feature branches run CI only through the PR event. Repository convention (CLAUDE.md): PRs are always opened as drafts.

Workflow YAML defines job order. Versioned scripts under `.github/scripts/` contain the logic and are called as `run:` steps: `setup-pnpm.sh`, `init-oxide-submodule.sh`, `install-aztec.sh`, `add-aztec-to-path.sh`, `install-foundry.sh`, `wait-for-sandbox.sh`, `wait-for-anvil.sh` (also checks the P256 precompile at 0x100), `assert-no-drift.sh`, `ci-gate-check.sh`, `ecs-roll.sh` (one copy for both backend deployments), and the `tf-plan-summary.sh` / `tf-plan-comment.sh` pair shared by the three PR-planning `upgrade-*` workflows.

Repeated *step sequences* are composite actions under `.github/actions/`, not reusable workflows. `workflow_call` shares whole jobs, so it cannot share setup steps from a job that also does other work. `setup-pnpm` (pnpm, store cache, and installation) and `setup-aztec` (version-keyed `~/.aztec` cache, Foundry, installation on a cache miss, and PATH setup) each replace a contiguous sequence of steps. In `ci-sandbox.yml`, jobs start the sandbox in the background before some setup steps so its approximately 45-second startup overlaps installation and build work. A single combined action would run `pnpm install` before starting the sandbox and remove this overlap. `setup-aztec` has a `foundry:` input because most jobs need Foundry only for the Aztec installer, while `web-wallet-e2e` needs `anvil` at test time and must install it even on a cache hit.

### 4.4 Cross-impl parity

The only parity check currently enabled is `ci-bb-rn.yml`, which checks that crypto primitives
produce identical bytes across:

1. `@aztec/bb.js` (WASM, TS),
2. native Rust on bb-rn.js,
3. the iPhone simulator (linked against the same Rust slice + Barretenberg C++).

Fixtures are stored in `packages/mobile/bb-rn-tester/fixtures/`, are version-stamped with `@aztec/bb.js`,
and the workflow refuses to run if the stamp differs from the consumer's package.json.

### 4.5 Quality gates summary

- Type checks at every `pnpm build` (`tsc -b` / `tsc --noEmit`).
- `ci / gate` (`ci.yml`) — the single required status check every gate below reports through.
- Core isolation gate (`ci-unit.yml`, `core-isolation` suite).
- App-Attest VK drift gate (`ci-drift-guards.yml`, `vk-drift` job).
- Paylink freshness gate (`ci-drift-guards.yml`, `paylink-drift` job) — token address, zkJWT vkey
  hash, and class-id drift.
- bb-rn crypto parity gate (`ci-bb-rn.yml`).
- Sandbox integration runs (`ci-sandbox.yml`).
- No enforced coverage threshold in CI today.

---

## 5. IaC and Release Management

### 5.1 Backend infrastructure (Terraform)

Backend deployment is codified as Terraform under `iac/`. The **staging tier** (`iac/deployment`
with `-var environment=staging` — one joint root instantiates the tier for both environments,
eu-west-2, `*.staging.zk.money`; DNSSEC signing and the tier's three CI OIDC roles are defined in the sibling
`iac/accounts/nonprod` root — §4.3) matches the production architecture on testnet: an ECS/Fargate cluster behind an
ALB, a per-service CloudFront distribution in front of each public service (the ALB security group
only accepts ingress from the shared CloudFront origin-facing prefix list — but that list is common
to every CloudFront distribution, so the prod tier additionally injects a shared-secret
`x-origin-verify` header at each distribution that the ALB listener rule requires, so only our own
distribution is routed and the listener returns 404 for any other direct request), a
CloudFront-scoped WAF, a shared RDS Postgres (per-service DB + LOGIN role, bootstrapped from a
bastion via `iac/scripts/rds-bootstrap.sh`), per-service SSM SecureString bundles loaded into
`process.env` at startup (`packages/backend/src/secrets`; account-service's operator keys are loaded through its
bundle as raw secrets). In staging the `service-secret` module creates `REPLACE` placeholders that the operator
overwrites; the **prod** tier runs it with `create_parameters = false`, so Terraform creates and
reads nothing. The seeder and `rds-bootstrap.sh` manage every production parameter outside Terraform, and no secret
value ever enters prod tfstate (the services read them at runtime by path, so access is identical
either way). A shared per-tier ECR repository is also part of the tier. Each service is built into a
`<service>-<sha>` image from `packages/backend/Dockerfile.service` and deployed by
`.github/workflows/deploy-backend-staging.yml` (GitHub OIDC, no static creds; ECR is immutable). Staging's contract
compile and image builds run on gantry self-hosted ephemeral spot runners (`gantry-aztec-8cpu` with the Aztec
toolchain and Foundry included in the AMI, `gantry-x64-8cpu` per image — 8 vCPU / 100 GB gp3, so the hosted runners'
approximately 14 GB root-filesystem constraint and its disk-management steps do not apply; install steps keep hosted fallbacks, and
the cache export uses zstd). The prod workflow still builds on `ubuntu-latest` and relocates the Docker data-root to
`/mnt` before creating the buildx builder: a service image contains three copies of the workspace `node_modules`, and
buildkit's cache under `/var/lib/docker` overruns the runner's ~14 GB root filesystem partway through the second
image.
Deployed services: `oidc-jwk-cron` (scheduled worker, no HTTP interface), `paylink` (DynamoDB + two Lambdas + API
Gateway), `address-registry` (S3 + CloudFront), `config-service` (S3 + CloudFront, `iac/modules/backend-tier/modules/config-service` — profile documents, publish grant on the deploy role in `accounts/nonprod/oidc.tf`), `account-service` (§3.5), and `zkmoney-api` (§3.5). `ens-gateway`,
`bridge-relayer`, and `fees` have been decommissioned (packages and staging deployment both
removed). Full setup and operational steps are in `iac/docs/staging-deploy-runbook.md`. **Mobile**
release, by contrast, has no automation — no `eas.json`, no Fastlane, no documented TestFlight
pipeline; the iOS build and upload remain manual (§5.4).

### 5.2 Contract deployment

`packages/backend/scripts/deploy.ts` is the unified deployer. Driven by `pnpm run:deploy:testnet`
(and the `run:deploy:sandbox` / `run:deploy:mainnet` equivalents). Mainnet has no default Aztec node
URL (no live mainnet node exists), so a mainnet run refuses to start without an explicit
`--nodeUrl`. The operator-facing deploy procedure — this deployer plus the account-service L1
contracts (the `OxideAccountFactory`; the self-mode `OxidePaymaster` is dev-only) — is
`docs/deploy-runbook.md`.

Capabilities:

- `--includes` / `--excludes` — pick specific contracts (sponsorFPC, obsidionFPC, oidcKeyRegistry,
  paylink\*, obsidionAccountAlpha, …). The only deployable token is the consolidated `assertedToken`
  (`--tokens`); the legacy `USDC` identity aborts the run.
- `--force` — redeploy even if a current address exists.
- `--registryPath` — override the registry JSON location.
- `--recompilePaylinks` — offline recompile only, no on-chain txs.

Env: `ADMIN_SECRET_KEY`, `GOOGLE_CLIENT_ID`, `BACKEND_URL`, `L1_RPC_URL_TESTNET`. Per-network
defaults (node URL, L1 RPC, `L1_CHAIN_ID`) resolve from the active `NETWORK`; the mainnet arm reads
`NODE_URL_MAINNET` / `L1_RPC_URL_MAINNET` (chain 1) and refuses to fall back to a testnet default
(§5.7).

`GOOGLE_CLIENT_ID` (and its `_SANDBOX` / `_TESTNET` / `_MAINNET` overrides) is comma-separated, and every id becomes its own aud entry on the OidcKeyRegistry. Google issues one OAuth client per application type and the client id is the `aud` of the id_tokens it creates, so mobile (iOS client) and the web wallet (Web client) present different auds for the same user — an allowlist containing only one of them fails every claim from the other client. A native client id also cannot be reused in a browser: Google's authorize endpoint refuses it outright, so sharing one id across both clients is not an option. The list is seeded whenever the registry deploys (first deploy, or a `--force --includes oidcKeyRegistry` redeploy); `deployIfNeeded` otherwise skips a live registry, so adding an application without redeploying requires the operator-only `add_aud` — `oidc-jwk-cron`'s `update_aud` script, dispatchable on staging via the `Add OIDC aud (staging)` workflow (§4.3). Redeploying instead is safe only while no live email links matter: each paylink stores the registry address at deposit, and the JWK cron follows the address doc, so links bound to a replaced registry become unusable after the next key rotation.

### 5.3 The address-registry pattern

`packages/backend/address-registry/deployed-contracts.json` is the authoritative file for
contract addresses. Schema (per version key, e.g. `"0.1.0"`):

```jsonc
{
  "0.1.0": {
    "adminAccount":     { "address": { "testnet": "0x…", "mainnet": "0x…" }, "artifactHash": "0x…" },
    "sponsorFPC":       { … },
    "obsidionFPC":      { … },
    "oidcKeyRegistry":  { … },
    "passwordFPC":      { … },
    "assertedToken":    { … },
    "l1Addresses":      { "testnet": { "factory": "0x…", "paymaster": "0x…", "portal": "0x…", "token": "0x…" },
                          "mainnet": { "factory": "…", "portal": "…", "token": "…" } }
  }
}
```

`artifactHash` is a determinism check: the compiled artifact must hash to the value in the
registry, or the deployer stops. A deployment writes two values: the flat `artifactHash`,
which contains the network deployed most recently and uses the format that released clients read, and
`artifactHashByNetwork[network]`. Both the deploy-time drift check and `ContractService` prefer this
network's entry and fall back to the flat hash on records without one, so a second network's deploy
can no longer make the first appear current. Only a real deployment writes either value. A skipped deployment has no evidence
that the deployed instance came from the current artifact, and a record without a hash cannot be compared
until a forced redeployment. Backend services read from `address-registry:8082` on startup and
resolve contracts by network + name.

The top-level version key also serves as the per-generation selector: each generation resolves the slot
named by its own compiled-in `CONTRACT_SERVICE_VERSION`, so coexisting generations must use distinct
versions — the v4 snapshot stays at `0.0.2` while the v5 stack uses `0.0.3`, keeping their
differently-class-ID'd addresses from colliding in the shared file. `l1Addresses` is versioned the
same way — `registry[version].l1Addresses[network]` — so each generation's oxide L1 stack (portal,
token) records into its own slot; readers fall back to a legacy top-level `l1Addresses` for
pre-versioning files.

`l1Addresses.<network>.{factory, paymaster}` are the account-service ERC-4337 L1 contracts — the
`OxideAccountFactory` every onboarding op's `initCode` deploys through, plus the dev-only self-mode
`OxidePaymaster` (production sponsorship is Pimlico-hosted); the operator's deploy script
(`packages/backend/account-service/scripts/deploy-and-fund.local.ts`, per `docs/deploy-runbook.md`)
writes them there so the registry file is the shared deployment record, and `sync-from-oxide` preserves
them (it overwrites only `token`/`portal`).

Every address map includes a **mainnet** key, present-and-blank until cutover; `sync-from-oxide`
patches the oxide-owned rows (`assertedToken`, `l1Addresses.{token,portal}`), the mainnet
`l1Addresses.factory` slot stores the operator's self-deployed `OxideAccountFactory` (published
there, not synced — onboarding reads it and reconciles it against the account-service's deployed
account, §3.4), and the rest come from the mainnet L2 deployment (§5.7). The `l1Addresses.factory`
slot is network-divergent under one key — the legacy CREATE2 stealth factory on testnet, the
`OxideAccountFactory` on mainnet — so the runtime factory read is mainnet-guarded. Reading an
empty/zero mainnet slot fails closed rather than being taken as a resolved address — a mainnet
`ContractService` refuses tuple-less empty/zero `token`/`portal`, and onboarding refuses an
empty/zero `factory`. `initFPC()` requires `sponsorFPC` on testnet/sandbox but tolerates its absence
on mainnet, whose initial launch skips the ungated (drainable) `sponsorFPC` — `obsidionFPC`
(App-Attest) is the runtime fee payer there, and the admin pays deploys from its own bridged fee
juice (`getDefaultSendOptions` falls back to `PREEXISTING_FEE_JUICE`). For the same reason the
client signing-key recovery flow (`recoverSigningKey`) is disabled on the initial mainnet launch:
its recovery tx pays through `sponsorFPC`'s `fee_entrypoint_private`, which is not deployed there.

**Config-service replacement.** `packages/backend/config-service` implements a config registry that will replace the address-registry pattern. It serves versioned environment configuration to the zkmoney backend and the mobile and web wallets. A profile includes a value only when it differs by network or version. Constants, secrets, operational settings, and test-mode controls remain build-time values. The service provides class IDs, which is safe only because profiles are signed: without a signature, whoever can write the bucket would choose which contract class the wallet accepts, so served class ids and unsigned profiles must never be deployed together. `expectedGitSha` is advisory — a client warns when the live oxide manifest differs from it and does not update automatically. There is one document per **profile** (`profiles/<profileId>.json`, filename = opaque profile id — `staging`, `mainnet`, and an ephemeral stack's hash-named profile coexist in one bucket and resolve identically); the profile id names the deployment tier, while `network` names the chain. Inside the document: `network` is a closed enum (`sandbox|testnet|mainnet`) pinned to `shared.l1ChainId`, so a preview env is a new profile on an existing network and cannot bypass mainnet fail-closed logic; `canonical` is a top-level pointer into `versions`, so cutover is one atomic field edit and two canonicals are unrepresentable; each **version** (`v4`, `v5`, …) is a complete snapshot of one deployment and contains every value that can differ between deployments — the source Obsidion `gitSha`, `rollupVersion`, `nodeUrl`, `l1RpcUrl`, `accountServiceUrl`, `zkmoneyApiUrl`, `paylinkDomain`, an optional `vkeys` map containing hashes rather than full verifying keys, a `contracts` map, and an `oxide` **pointer** (`{manifestUrl, stack, expectedGitSha}`) — so reading an older version reports its original values instead of using values from the current version, and `shared` keeps only what a deployment cannot change (`l1ChainId`, `xmtpEnv`). Oxide-owned values are never copied. The oxide environment-registry manifest remains authoritative, which avoids inconsistent copies and removes the need for `sync-from-oxide`; the version name deliberately matches the oxide manifest's own `versions` map, whose keys `oxide.stack` indexes. The `contracts` map includes both layers: on L2 `{address?, classId, meta?}` (`classId` required while `address` is not, so a class with no canonical instance like `paylinkDirect` is representable), on L1 `{address}` alone (no class to verify — obsidion owns `accountFactory` there; oxide or the bundler owns the other L1 contracts), the 20-byte and 32-byte address widths distinguish the layers. Key sets differ per version by design — a version predating a contract omits it. Empty strings are invalid, and an absent value requires an absent key. This rule exists because 13 of 14 current registry entries use `""`. The version's address map replaces the `contractServiceVersion` indirection, and https is required on every network but `sandbox` — keyed on the closed `network` enum rather than a self-declared tier, so a document cannot bypass the requirement. The Zod schema in `src/schema.ts` defines the format; `src/serve.ts` serves the same documents locally for dev/sandbox (port 8083, startup validation, per-request re-validation, plus the preserved `/oxide/sandbox.json` passthrough) while staging/prod serve them as static objects behind S3 + CloudFront (`iac/modules/backend-tier/modules/config-service`, instantiated env-parameterized by the backend-tier module — staging-enabled via `enable_config_service` — with the publish grant on the deploy role in `accounts/nonprod/oidc.tf`); both use the same client protocol, so cutover can remove the sandbox-specific resolution branches. `src/publish.ts` sets `publishedAt`/`gitSha`, re-validates, uploads with `max-age=60, must-revalidate`, and invalidates exactly the profile path (`.github/workflows/publish-config-profiles.yml`, dispatch-only — a canonical cutover is a deliberate operator action). `src/client.ts` (`fetchConfigProfile` + `resolveVersion`) reduces a build's build-time configuration to `{profileUrl, version?}`. Every failure returns a typed error and stops startup. This includes 404, so a deleted ephemeral profile does not use stale cached configuration without notice. Consumers prevent a build from loading the wrong document by checking the `profileId` it was built against and the `network` it runs on — instead of trusting a tier declared by the document. Consumption cutover is future work: mobile and the backend services still read this address-registry plus `OXIDE_ENV_PROFILES`, and `profiles/staging.json` is reconciled manually against the deployed registry until the deploy scripts write profiles directly.

### 5.4 Mobile release

- **Expo app config:** `packages/mobile/wallet-mobile/app.json`. Bundle ID `xyz.obsidion.mobile`. No
  `eas.json` present.
- **CRS files:** `bn254.local` and `grumpkin.local` (~71MB) are downloaded via `pnpm build:crs`
  (which calls `scripts/download-crs.sh`, itself driven by a Rust binary). They must be added to the
  Xcode project under Build Phases → Copy Bundle Resources for the app to find them at runtime.
- **Build outputs:** native Rust slices and the JSI modules produce XCFrameworks consumed via
  CocoaPods.
- **Release defenses:** the app stops with a clear configuration error (`wallet-mobile/src/config.ts`) when
  `IS_TEST_ACCOUNT=true` in a release configuration; likewise it refuses a release build whose
  selected oxide manifest resolves to `dev.json` or local `sandbox.json` unless the local-smoke
  override `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set, and asserts every
  non-enclave outbound URL is HTTPS. The manifest is chosen by `EXPO_PUBLIC_OXIDE_ENV` (§3.4,
  `staging` default); `EXPO_PUBLIC_OXIDE_ENV=dev|local|sandbox` and the override are
  bundle-time-inlined environment variables that must never be set in an EAS or release profile.

### 5.5 Version pinning and bumps

The Aztec SDK version is set centrally. Every package references it, and every Noir contract's
`Nargo.toml` uses the same tag.

`pnpm bump` (in root `package.json`):

```
pnpm update-versions && pnpm install && pnpm build-contracts
```

- `pnpm update-versions` runs `scripts/update_versions.sh --oldVersion vX --newVersion vY`, which
  rewrites:
  - every `Nargo.toml` `tag = 'aztec-packages-vX'` → vY,
  - every `package.json` `"@aztec/*": "X"` → vY,
  - skipping `packages/mobile/*` (mobile is bumped separately because of the forks).
- `pnpm install` updates the lockfile.
- `pnpm build-contracts` recompiles all Noir, regenerates artifacts, and reruns code generation so TypeScript
  bindings match.

`AZTEC_VERSION` is also fixed as an environment variable in each CI workflow that installs the Aztec CLI
(`ci-sandbox.yml`, `ci-postgres.yml`, `ci-drift-guards.yml`, `ci-reorg-e2e.yml`).

**`vendor/oxide` pin.** The oxide submodule (`vendor/oxide`, remote `aztec-labs-eng/oxide`) uses an
explicit commit rather than a moving branch. The vendored Noir and Solidity sources must match the
deployed bytecode for class-ID and verification-key parity. The pin therefore follows
`arv/deployments` rather than `main`, which may contain contract changes that are not in a given
deployment. The gitlink records the authoritative commit. Verify and update the pin whenever the
deployment changes. If several deployments use identical contract sources and therefore identical
class IDs and verification keys, the newest matching commit can support all of them. Each
deployment's `expectedGitSha` still records its own commit independently (§2.6). For example, the
pin can advance to a mainnet production commit while the `staging` profile remains on an ancestor
with identical contract sources. The update order matters: check out the new commit, update nested
submodules recursively, **stage the `vendor/oxide` gitlink before running `pnpm install`** (otherwise
the root `prepare` hook's `git submodule update` restores the previous commit), and then run the
full `pnpm build-contracts`, not only the changed vendored contracts. Obsidion's Noir imports
`oxide_lib`; the `sipa_user_resolution` circuit uses its secp256k1 field and order limbs. A renamed
constant can therefore break the Obsidion build even when every vendored artifact builds. If a
consumed L1 contract changed, run `node scripts/build-oxide-tee.mjs` to rebuild
`@oxide/l1-contracts/dest` and the SDK and backend test harnesses from the vendored sources. The
script compiles a fixed set of packages with TypeScript. If a new pin adds source that TypeScript
rejects, the build fails. Add intentionally excluded files to `EXTRA_EXCLUDES` (currently the
`oxide-client` dependents of `@oxide/noir-contracts.js` and the `tee-enclave/src/testing/` worker
entrypoints, which use explicit `.ts` extensions for Node's native type stripping). A TypeScript
failure clears the package's `dest/` before rethrowing. Without that cleanup, emitted partial output
could pass the script's modification-time check on the next run and report success for an incomplete
build. Re-diff the SDK's checked-in `oxide-client` copy against the pin. Copy any `Pool` process-entrypoint
calldata format change into `withdrawalFinalization.ts`'s multi-era `POOL_WITHDRAWAL_ABI`. The
finalization reader owns this local ABI definition; without the update, it omits the L1 transaction
link for finalizations that use the new format. Update the `dev` and `staging` profiles'
`expectedGitSha` (`OXIDE_DEV_ENV_PROFILE` and the `Network.TESTNET` entry of `OXIDE_ENV_PROFILES` in
`@obsidion/core/constants`) separately from the artifact pin. Contract reconciliation updates
`vendor/oxide` while the profile SHA remains on the deployed version. Update the profile SHA after
oxide publishes the new version's manifest. Startup reports a non-blocking warning when the live
tuple's `gitSha` differs from either value (§2.6). A warning between reconciliation and deployment is
expected; any other mismatch is also reported.

The current pin (`f5ddda36`) is the live staging and testnet v5 deployment SHA. `GENERATIONS[v5].expectedGitSha` matches it. The token and broadcaster on-chain class-ID checks pass with `VERIFY_ONCHAIN_CLASS_ID=1`, confirming that the pinned artifacts match the deployed bytecode.

That deployment was a **per-version upgrade, not a full redeployment**. Only `versions.v5.current` changed
(`portal`, `pool`, `l2Token`, `l2SipaBroadcaster`, both subsidy managers, `operationExecutor`, and
`pcr0` for the new enclave image). The entire `shared` L1 block is byte-identical.
`accountRegistry`, `accountFactory`, and `sipaFactory` are unchanged, so no tag was released. Every
existing SIPA was deployed by the Pool's bound registry and remains valid under the new deposit
registry check. The account-service's `OXIDE_ACCOUNT_{REGISTRY,FACTORY}` values do not change, and
`domain_claims` does not need a reset. Its identity digests use the factory-predicted address, and
its stored signatures use the registry's EIP-712 domain; neither changed. `rollupVersion` is also
unchanged, so Obsidion's L2 contracts in registry slot `0.0.3` do not change. The required updates
are `GENERATIONS[v5].portalAddress`, the two checks' `LIVE_*` addresses, an address-registry
`pnpm sync` (because slot `0.0.3`'s `assertedToken` tracks `l2Token`), and a ClaimFPC redeployment.
ClaimFPC's immutable config contains the token and broadcaster addresses, and both changed.

The preceding pin (`78028604`) was a full redeployment. It also replaced the entire `shared` L1
deployment, so `accountRegistry`, `accountFactory`, and `sipaFactory` were new contracts with empty
storage. Resetting the registry this way released every previously claimed tag.

The same rules apply to each deployment update. Values read from the manifest need no edit
(§3.2.1). Update values that record the deployment rather than reading it:
`GENERATIONS[v5].portalAddress` (the migration/exit path's portal; re-pin only after checking the
candidate's `POOL()` / `UNDERLYING()` against the manifest, per the note on that field),
and `GENERATIONS[v5].expectedGitSha`. ClaimFPC is the only on-chain consequence because its immutable config contains the token, the
broadcaster, and the registry's EIP-712 domain. Its deployment check detects these changes (§2.4.2).

Relative to `78028604`, this pin adds a **withdrawal process without a minimum fee**, a registry-gated deposit
admission check, the capsule-length TEE signature fix, and a rewritten resolver circuit. All changes are
incorporated in this repository:

- **Floorless `processWithdrawals` (oxide #431)**: `Pool.processWithdrawals` loses its
  `RewardFloors` argument and its strict sibling — skip-on-failure is now the only behavior, so
  `processWithdrawalsAllowingSkip` is gone and the surviving 3-arg entrypoint returns the per-entry
  `ProcessResult[]`. `RewardContext` itself is unchanged. Mirrored as the newest era in
  `withdrawalFinalization.ts`'s `POOL_WITHDRAWAL_ABI`, which now contains four versions; the reader uses
  `args[0]` and `args[2]`, which are identical in all of them. `MigrationService.emitExitL1Operation` does not
  change with this pin. The frozen generation's pool permanently uses the selector that includes reward floors, so it
  encodes against a file-local ABI rather than the vendored `PoolAbi`, which tracks the current version.
  The relayer's `--withdrawal-min-batch-reward` flag was removed with the floors; no code in this repository passed it.
- **Registry-gated deposits (oxide #427)**: the `Pool` admits deposits only from SIPAs the
  `AccountRegistry` deployed, which is why `state.ts` publishes `shared.accountRegistry` as the
  Pool's sole issuer binding. An independently constructed SIPA can no longer deposit.
- **AccountRegistry key rename (oxide #432)**: "stealth" is gone from the registry's key names —
  `User.stealthPublicKey` / `Resolver.stealthPublicKey` -> `publicKey`,
  `updateUserStealthPublicKey` -> `updateUserPublicKey`, and the two `*StealthPublicKeyChange` events
  -> `*PublicKeyChange`. It is the same secp256k1 SIPA point; only the field name changed. Callers
  updated at the vendored-type boundary (`oxideRegistration.ts`, `registryUserResolver.ts`,
  `sipaResolverDiscovery.ts`, and the sandbox deployment and xmtp-bot registration code). Obsidion's domain types retain
  `sipaStealthPublicKey`, which is clearer for a value that is not the Aztec
  `masterTaggingPublicKey`.
- **Capsule-length TEE signature (oxide #409)**: `TeeSignedData` signs `BoundedVec`s rather than
  fixed-width arrays, so the enclave commits to each component's length, not only its slots. A
  truncated capsule can no longer verify and freeze notes.
- **secp256k1 constants gained a `K1_` prefix**: `oxide_lib::constants`' `{N,P}_{HI,LO}` ->
  `K1_{N,P}_{HI,LO}`, with the same values. This has no on-chain effect, but the `sipa_user_resolution` circuit imports
  them for its in-field assertions, so the rename requires an Obsidion compile change. This is the only place where a
  vendored constant rename affects Obsidion's Noir. The circuit's verification key does not change.
- **Backward spent-deposit pruning (oxide #426)**: `prune_spent` iterates the deposit
  `CapsuleArray` backward. `for_each` reads the length once and does not tolerate `remove` from
  inside the callback; forward removal made later reads pass the shortened array and blocked
  SIPA claims.
- **Resolver circuit rewrite (oxide #391, #404)**: the circuit is simplified and its `pinned/`
  vk + `PinnedResolverVerifier.sol` regenerated together.
  `scripts/build-oxide-resolver-circuit.sh --force` re-derives the verifier from the pinned vk and
  confirms they still agree. This check detects a verification-key and verifier mismatch before it reverts every
  on-chain resolve.
- **Fleet hardening (oxide #422, #436, #437)**: the TEE fleet is updated for production use, stops after
  a one-million-signature budget, and enforces a per-IP ingress byte limit. These are router changes; the wallet's
  `FleetSigner` path is unchanged.
- **Oxide removes its sponsored FPC (oxide #434)**: every oxide L2 transaction now pays from its sender's
  bridged fee juice, and upstream removed `L2SubmitContext.paymentMethod` along with the v4 migration
  harness. The SDK's vendored `l2_operations.ts` retains that field because Obsidion transactions pay through its own
  FPCs (§2.2), and `buildTeeOperation` passes it to both simulation and submission. This is an
  intentional difference from upstream.

Relative to `aff68f33`, the previous pin added an enclave **fleet** (oxide #406), a lazy-deposit
vocabulary rename, delegated token operations through authwits (oxide #330) — the
`#[authorize_once("from", "authwit_nonce")]` gates on `transfer`/`withdraw` that make a
ClaimFPC-sponsored exit authenticable (§2.4.2) — a `Pool`-internal USDC/USDT-to-portal-token deposit
swap, and a token-internal randomness-index change. This repository includes all corresponding contract and client changes:

- **Enclave fleet (oxide #406)**: a single enclave behind one URL becomes a fleet of equal peers
  behind a router. `RemoteTeeSigner` is replaced by `FleetSigner` (pins one enclave, verified
  against the portal's registration binding, and seals every request to it; re-pins and retries when
  the router reports that enclave is gone) over an immutable `PinnedEnclave` handle, with the wire
  layer split into `enclave_transport.js`. `loadTeeSigner` passes the new separate timeouts — an
  attestation-fetch budget and a much larger sealed-operation budget — instead of the single timeout it
  used to cap at 20s, which existed only because upstream had one; a worst-case
  `signTokenOperation` is tens of seconds of enclave CPU and now gets its own ceiling. A fleet with
  no routable enclave fails immediately rather than retrying, since capacity returns only when a
  replacement host starts and registers.
- **Lazy-deposit rename (oxide #385)**: "claim" is gone from the deposit-spending vocabulary
  everywhere — `OxideToken.store_unclaimed_deposit` -> `store_deposit`,
  `enumerate_spendable_notes` -> `enumerate_owned_notes` (which now also enumerates locally
  nullified notes, so a post-freeze soundness bug cannot hide a note from refund), the
  `CLAIM_EFFECT_TYPE` offchain discriminator -> `DEPOSIT_EFFECT_TYPE` (same value 4, same 6-field
  layout), and on the client `DepositClaim` -> `SpentDeposit`, `ClaimantMetadata(Resolver)` ->
  `DepositSpendMetadata(Resolver)`, `CollectedTokenEffects.claims` -> `.deposits`. The two contract
  renames change the `OxideToken` class id; the SDK's vendored collector fork uses the upstream
  names unchanged.
- **Frozen-refund witness rename**: the refund finalization inputs name the pinned freeze tip
  directly (`frozenTip` / `frozenTipMembershipWitness`, and `frozenTip` / `frozenTipSiblingPath` on
  the proof side) rather than calling it an anchor block. `getRefundableFrozenNotes` additionally
  takes the `AztecNode` and checks candidates against the freeze archive itself — archive membership
  plus pre-freeze spentness — instead of only filtering what L1 already refunded.

- **OxideToken**: ERC-20-style method names (`transfer`, `balance_of`), `withdraw`/`transfer` take
  an `authwit_nonce`, and `store_deposit` takes the unwrapped `shared_secret_salt` field.
  Artifacts rebuilt; the ClaimFPC whitelist selectors (`claimFpcConfig.ts`) name the new methods and
  add `withdraw`.
- **Deposit-message privacy (oxide #312)**: the L1-visible deposit binding is a poseidon
  `recipientCommitment` (salt ‖ recipient, `SECRET_HASH` separator) and the message nullifier is
  keyed on the recipient's app-siloed nullifier hiding key — `SpentDeposit` contains the recipient's
  address preimage + `nhk_m`, passed through `buildTeeOperation`/`buildSponsoredTeeOperation` as a
  `DepositSpendMetadataResolver` (defaulted from the `ObsidionAccount`). front-core's pure-JS mirrors
  (`computeStealthRecipientHash`, `computeSIPAAddress`) track the new derivations and circuit
  fixture.
- **SIPA**: `SIPANote` contains `{shared_secret_salt, resweepable}` and the SIPA CREATE2 commits to
  six immutable args (`resweepable` added).
- **AccountRegistry** (renamed from Registry): the NameClaim EIP-712 domain name is
  `"Oxide AccountRegistry"` — mirrored in `claimFpcConfig.ts` and the sdk fixture; an outdated name
  silently rejects every claim signature.
- **Withdrawal unification (oxide #325)**: `Pool.processWithdrawals*` accepts a 6-field
  `RewardContext` (no `checkpointNumber`) — one of the four eras mirrored in
  `withdrawalFinalization.ts`'s `POOL_WITHDRAWAL_ABI`; withdrawal-publishing logs are
  siloed-tagged, so `fetchPublishedWithdrawals` takes the `l2Portal`.
- **Split subsidy managers**: deposit and withdrawal subsidies draw from distinct manager contracts;
  the sandbox deploy publishes both (`current.depositSubsidyManager` +
  `current.withdrawalSubsidyManager`) and the local relayer runner passes each to its flag.
- **Env-registry schema v3**: the relayer rejects any manifest that is not `schemaVersion: "3"`
  (`shared.accountRegistry`, `current.depositSubsidyManager`), so `deploySandboxOxide.ts` publishes
  v3; the wallet's `extractOxideEnvTuple` and the adopt/sync readers accept v2 or v3 (§3.2.1).

At `f5ddda36`, `OxideToken.transfer` adds a `meta` passthrough whose length is `TRANSFER_META_LEN`. `TestToken` mirrors the selector, and the `Transfer` event is unconstrained. Every transfer caller supplies `meta`. The zk.money Noir callers `paylink_note` and `deposit` supply zero values. The `SIPABroadcaster` source and its `oxide_lib` dependency are unchanged, so its class ID is unchanged even though its deployed instance moved.

Sandbox deploys from the pinned source. `assertedTokenClassId.test.ts` and `sipaBroadcasterClassId.test.ts` validate the local build against the live deployment. The `LIVE_*` addresses track staging and change with each deployment even when a class ID does not. The `OxideAccountFactory` address is in the manifest's `shared` section on testnet and staging. It changes with the deployment, not with the vendored account sources, so a contract update does not migrate existing accounts. On mainnet, Oxide does not provide an account factory; zk.money deploys one and reads `l1Addresses.mainnet.factory` from the registry (§5.3). Offline reconciliation cannot verify the `OxidePortal` withdrawal eligibility check `epoch < freezeEpoch`. The live withdrawal smoke test verifies it (§3.3).

### 5.6 Local end-to-end

`packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh` starts the backend services
pointed at testnet for in-emulator development (production SIPA sweeping + withdrawal finalization
is oxide-hosted, so no relayer runs there). The complete sandbox setup uses one command:
`scripts/dev-up.sh --network sandbox [--target device|simulator]`. Root shortcuts are `pnpm launch:ios`
for a device, `pnpm launch:ios-simulator` for one simulator, and `pnpm launch:ios-simulators` for two
simulators. Append `--simulators <n>` for more; the last flag takes precedence. `pnpm sandbox:down`
uses the shared `scripts/dev-env/sandbox-down.sh` for teardown. It stops the launched processes,
including a tracked Aztec node that never opened its port. It does not stop a browser tab connected to the
development environment. It keeps per-sandbox state and Docker Postgres by default. Both setup paths recover when
the manifest remains but its chain has restarted. `--wipe` removes Postgres volumes and the generated
per-deployment state for a clean start, and `--wipe-app` also uninstalls the simulator app. The startup command applies
the sandbox `.env` profile (network + oxide-env selectors, local service URLs,
`EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true`, `EXPO_PUBLIC_USE_SPONSOR_FPC=true`; a non-sandbox
profile is first backed up to `.env.bak`) plus the device IP, starts a P-256-capable L1
(`anvil --odyssey --host 127.0.0.1 --port 8545 --chain-id 31337` — the account-service gasless
preflight needs the EIP-7951 precompile, and the loopback binding is required: the aztec CLI
wrapper starts its own plain `anvil --silent` for `start --local-network` regardless of
`--l1-rpc-urls`. It exits on EADDRINUSE when the existing process uses a loopback bind, but it can take precedence over a wildcard bind on
127.0.0.1 for every localhost client. This can make all services use a chain without the
precompile; an existing `:8545` listener is reused so a preserved chain keeps working, and
`--target device` adds a `socat` LAN forward so a physical device reaches the loopback-bound L1),
launches `aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545` **detached with logs to a
file** (a node hosted in a Terminal window is subject to App Nap and QoS throttling on macOS and regularly stalls during
world-state initialization without binding port 8080. Detached, it starts in about 30 seconds; the Terminal window only
shows the log), runs the sandbox backend launcher with the mock enclave by default (`--no-enclave`
to opt out, `--force-deploy` passed through), and only starts Metro + the iOS build once the backend
is ready (manifest fetch from `localhost:8082/oxide/sandbox.json` plus a filled sandbox `sponsorFPC`
entry at `localhost:8082/addresses/0.0.2.json` — first-run deploys take minutes). Metro is spawned
with `EXPO_NO_METRO_LAZY=1` (PXE init `import()`s the `@aztec/protocol-contracts` artifacts, and
with lazy bundling Metro serves those as split bundles whose development-mode registration fails with
"Expected HMRClient.setup() call at startup"; including them in the main bundle avoids it) and the
iOS build starts only after Metro serves on 8081 — `pnpm start` typechecks before binding,
and `expo run:ios` would otherwise start a second Metro that collides with the window's on
EADDRINUSE. `--simulators <n>` (n ≥ 2; implies the simulator target) builds once against the first
target simulator and installs the bundle on the rest. It uses running iPhone simulators first, then starts the newest
available models until it reaches the requested count. It launches each additional simulator with the same Metro server through the dev-client
deep link, providing n isolated wallet users for multi-user testing, such as peer-to-peer transfers. The
sandbox backend launcher (`scripts/dev-env/start-servers-sandbox.sh`, shared with the web wallet)
verifies the committed `resolver_circuit` pin on every run (idempotent on the vendor SHA) and
deploys its own dependencies. It deploys the oxide contracts first if `sandbox.json` does not exist, is
stale (predates resolver-service/oxide-relayer/mock-tee support, detected by a missing or zero
`shared.nitroValidator`), points to an unavailable deployment (the manifest's pinned-version `portal` has no
code on `localhost:8545`; a restarted chain has no contracts while `sandbox.json` remains), or
`--force-deploy`; the oxide sandbox deploy writes `sandbox.json`, generated `.env.sandbox` files,
and a manifest-matching local `Registry` resolver record used by mobile before account-service
registration. On the same triggers — or an empty sandbox `sponsorFPC` registry slot — it then
bootstraps the Obsidion contract set in the required order:
`run:deploy -n sandbox --includes sponsorFPC`, then `sandbox:fund-sponsor-fpc` (the sandbox deploy
path never bridges fee-juice into a fresh `sponsorFPC`, unlike testnet/mainnet, and every other
Obsidion contract — `obsidionFPC`, `oidcKeyRegistry` — pays its own deploy through it; once
`EXPO_PUBLIC_USE_SPONSOR_FPC=true` is set on-device, so does every L2 send), then the full
`run:deploy` (version from `OBSIDION_CONTRACTS_VERSION`, default `0.0.2`). Only after any deploys
does it start address-registry/account-service plus resolver-service and oxide-relayer (deposits mode),
sourcing generated `.env.sandbox` files when present and serving the local oxide manifest via
`address-registry`; `--with-enclave` additionally starts and registers the mock TEE/enclave (§3.5)
and changes the relayer mode to `deposits,withdrawals`. The app configures its TEE signer for sandbox the same
way as testnet/mainnet — from the manifest's `portal`/`enclaveUrl` tuple, with an injected
`transformEnclaveUrl` hook rewriting `localhost` to the device's LAN IP on a physical device —
rather than skipping TEE-signed operations on sandbox entirely.

`scripts/nuke-and-rebuild.sh` is the documented recovery command when the build outputs for core → contracts
→ vendored oxide L1 artifacts → sdk → backend are inconsistent.

### 5.7 Mainnet migration

Mainnet is a recognized network everywhere the code branches on environment, but no released build
enables it. Enabling mainnet should require publishing a manifest, entering the required values,
and enabling a flag, without code changes during deployment. The
[`docs/mainnet-migration-checklist.md`](docs/mainnet-migration-checklist.md) defines every value, its owner, where it is set,
and what a dry run can and cannot verify. The per-service
`.env.mainnet.example` templates provide the corresponding empty fields and contain no secrets. This
section is the design behind that checklist.

**Three-network model.** `Network` is `{ testnet, sandbox, mainnet }`. Runtime config is selected by
the **active network**, not by an `isProd`/`type===TESTNET` proxy: `isProd` means
`network !== SANDBOX`, so testnet and mainnet share the production prover and the production
transaction timeout, and only sandbox uses the faster development mode. The _only_ per-network runtime value is
`l1ChainId` — `MAINNET → 1`, `TESTNET → Sepolia`, `SANDBOX → local` — selected by a three-way on
`network.type`. Collapsing any of these into a two-way (the old `isProd === TESTNET` shape) silently
runs mainnet on the sandbox chain id with the prover off, so they move together.

**Disabled in testnet builds.** A released testnet build includes all mainnet code paths but
never activates them: the mobile `getDefaultNetworks` adds the mainnet entry only when the
build-time `EXPO_PUBLIC_ENABLE_MAINNET=true`, and every mainnet path (node/L1-RPC table, oxide
profile, registry rows) is empty or disabled by default. A new testnet install's persisted `NetworkStorage`
config is byte-for-byte what it was before mainnet existed.

**Value locations.** Values are divided into four classes based on how they change: **build-time** mobile `EXPO_PUBLIC_*`
reads (need a new App-Store-reviewed binary — `NETWORK`, `ENABLE_MAINNET`, node/L1-RPC, the Design-B
oxide pointers, backend URLs); **backend runtime env** (`NETWORK=mainnet`, `NODE_URL_MAINNET`,
`L1_RPC_URL_MAINNET`, `L1_CHAIN_ID=1`, the account-service domainOwner KMS ARN + Pimlico API
key/policy id); **runtime-fetched** (the oxide manifest content, plus the
`token`/`portal`/`assertedToken` registry rows patched by `sync-from-oxide` under a mandatory
`OXIDE_EXPECTED_GIT_SHA` strict-schema preflight); and **cutover blockers `sync` does not write** —
`adminAccount` / `obsidionFPC` / `oidcKeyRegistry`, which come from the mainnet L2 deployment (the
initial launch skips the ungated `sponsorFPC` and the JWK-cron `passwordFPC`; `initFPC()` tolerates
a missing `sponsorFPC` on mainnet, where `obsidionFPC` is the runtime fee payer), plus the L1
`OxideAccountFactory` the operator self-deploys and publishes to `l1Addresses.mainnet.factory`
(sponsorship + bundling are Pimlico-hosted on mainnet), read and reconciled at onboarding (§5.3).
The required build-time values have a non-empty assertion during Release configuration loading.
A missing variable stops the build and prevents a misconfigured release.

**Oxide profile — Design B.** Mainnet does not bundle a manifest URL; environment variables supply it
(`EXPO_PUBLIC_OXIDE_*_MAINNET`; the templates contain the deployed `prod.json` URL and the fixed `c92f24e`
gitSha). It uses **v4 at the same gitSha** as the deployed version, so no vendor update, pin update, class-ID
regeneration, or allowlist change is needed. On mainnet, `extractOxideEnvTuple` enforces the production schema:
every required address present and **non-zero**, with `entryPoint`/`ensDomain` hardcoded app-side
and the factory read from the registry (§3.2.1) — and a fatal same-sha `gitSha`, so a wrong or
partial manifest fails closed rather than degrading to empty registry rows with real funds.

**Remaining validation.** Token decimals are 18 on every network (§3.2.1); the
account-service onboarding gate needs the L1 P256/EIP-7951 precompile live on mainnet; mainnet
withdrawal finalization is **oxide-hosted**. There is no wallet-operated mainnet relayer; deployment
only checks that oxide's relayer is running and funded. A testnet-pointed test build validates configuration startup,
the oxide profile, and tag resolution but is fixed to chain 1. Its L2 send is best effort. Only the
staged mainnet smoke test can verify the L1 operations, actual fee process, and deployed-token behavior.
The checklist identifies these remaining checks for each item.

---

## Appendix — Glossary

- **PXE** — Aztec's Private Execution Environment. Runs on-device on mobile.
- **CRS** — Cryptographic Reference String. BN254 + Grumpkin trusted-setup bundles required for
  Barretenberg.
- **JSI** — React Native's JavaScript Interface; native code reachable without serialization.
- **CCIP-Read (EIP-3668)** — Off-chain lookup via a contract-revert protocol; used here for ENS
  stealth-address resolution.
- **ENSIP-10** — Wildcard ENS resolution.
- **FPC** — Fee Payment Contract (Aztec native concept).
- **`tpk_m`, `tsk_m`** — Master tagging public/secret key; tagging is used for note discovery and is
  the least sensitive of the four derived keys.
- **`ovsk_m`** — Master outgoing-viewing secret key; reveals sent notes if leaked.
- **App Attest** — Apple's device-identity attestation (P-256, Secure Enclave-bound).
- **Authwit** — Aztec authorization-witness; here, the per-tx authorization consumed by
  `entrypoint_with_intent`.

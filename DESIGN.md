# zk.money Wallet — Technical Design

Aztec-based privacy wallet. Mobile-first (full PXE on-device with native ZK proving), backed by a
small fleet of Express services and oxide-provided L1 contracts.

- **Aztec SDK:** `v5.2.0` — the tag `vendor/oxide` pins, mirrored exactly (§5.5)
- **Default network:** testnet (`v4.testnet.rpc.aztec-labs.com`)
- **Repo layout:** strict layered monorepo, six on-tree layers
  (`core → contracts → sdk → front-core → wallet-mobile`) plus backend services. The former
  `l1-bridge` package is retired; deployed L1 contracts come from oxide manifests.
- **This doc reflects branch `next`.** Cross-impl parity vectors and the selector-parity gates
  referenced in some commits live on `mitch/match-oxide-interface` and are not yet on `next`.

---

## 1. High-Level Overview

### What the product is

A privacy-preserving wallet that lets a user:

1. Hold ERC-20 value as **private notes on Aztec L2** (DAI, EURC, etc.).
2. **Deposit from L1** by sending tokens to a counterfactual SIPA address resolved for the
   recipient; oxide's relayer sweeps and the wallet lazy-claims on L2 (§2.4, §3.4.4). The user needs
   neither L1 gas nor L1 secrets.
3. **Withdraw to L1** through the same portal.
4. **Send to humans, not addresses** — via human-readable tags (`alice.zk.money`) or email.
   Recipients claim via a zkJWT proof, or directly from the link itself.
5. **Pay L2 fees without holding L2 gas** — via a campaign FPC (ClaimFPC, the web wallet's rail),
   a simple sponsor FPC, or the Obsidion FPC, which sponsors transactions in exchange for an App
   Attest-verified device approval (signed by the backend) or a zkPassport-cert-chain recursive
   proof. The Obsidion FPC is excluded from the current default build and omitted from newly
   generated profiles, which takes both mobile rails with it (§2.2.2).
6. **Recover from a lost passkey** using the master secret key stored in iCloud Keychain.

The wallet is "mobile-first": packaging treats the iOS app as the primary runtime. Backend services
exist only to perform tasks that are either impossible from-device (L1 sweeping, tag DNS, email JWK
rotation) or expensive (CCIP-Read stealth address generation, fee-payer rate limiting).

### What it is not

- **Not a custodian.** No backend has user signing keys. Every backend can refuse or delay service;
  none can move funds.
- **Not a chain.** Aztec is the rollup. This repo wraps it.
- **Not Android.** iOS only today (18.4+, ARM64). The 18.4 floor exists because the wallet derives
  its MSK from WebAuthn PRF: PRF is absent below iOS 18 and its output can diverge on 18.0-18.3, so
  affected devices must not be able to install the app. A runtime gate
  (`wallet-mobile/src/platform/passkey/prfOsFloor.ts`) enforces the same floor before any passkey
  create/recover as a backstop.

### Major moving parts

| Part                             | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@obsidion/core`                 | Leaf types + constants (`Network`, contract names, service ports, AUTO-GEN'd App Attest VK base64).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `@obsidion/config-client`        | Leaf above core: the config-profile schema, the fetch/resolve client, and the map into core's `ContractServiceConfig` snapshot (§5.3). Depends on core and zod only; taken by composition roots and backend services, never by contracts/sdk/front-core.                                                                                                                                                                                                                                                                                                                                                                                |
| `@obsidion/contracts`            | Noir contract sources + codegen output + `ContractService` artifact loader.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `@obsidion/sdk`                  | Direct contract callers plus oxide L1 read/ABI helpers used by wallet tests and withdrawal finalization: `ObsidionAccountEntrypoint`, `TokenService`, `PaylinkService`, `ClientFeeService`.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `@obsidion/front-core`           | Storage adapters, HTTP service clients, in-memory aggregators, React hooks. No contract calls of its own.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `@obsidion/proving-progress`     | Standalone `EventEmitter` consumed by SDK + mobile UI to drive proving-stage UI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `packages/backend/*`             | Express services (account-service — plus `config-service-host`, which owns the profile documents and the serve/validate/publish CLIs behind the leaf above, §5.3) plus deployment scripts and, for local sandbox parity, the vendored `oxide-relayer` + `resolver-service` (the SIPA-deposit sweep + L2→L1 withdrawal finalization runner — production is oxide-hosted — and the CCIP deposit-address gateway; run from source, not workspace members — §3.5) and a sandbox-only mock TEE/enclave (`mock-oxide-tee`, §3.5). The ens-gateway, bridge-relayer, and l1-bridge packages are retired; dev/staging service and CI wiring for them is removed. |
| `packages/mobile/wallet-mobile`  | Nested pnpm workspace. React Native + Expo + SwiftUI native screens + JSI Rust prover/simulator + on-device SQLite PXE store.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `packages/mobile/{aztec,noir}/*` | Forks of `@aztec/{foundation,bb.js,noir-acvm_js,noir-noirc_abi,simulator}` that replace WASM with JSI Rust.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `packages/web-wallet`            | Launch-campaign browser wallet (React + Vite): full PXE in the browser over an OPFS-sqlite store, passkey-PRF auth, gasless-claim onboarding, sponsored paylinks, SIPA deposits (§3.8).                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `packages/launch-campaign-web`   | zk.money waitlist front end (React + Vite): picks and reserves a name via a passkey-backed campaign account (replacing Sign in with X), then hands off to the wallet for the deposit + register step (§3.8.1).                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/web-wallet-desktop`    | Electron launcher that runs the built web wallet locally: loopback HTTPS server + the user's real Chrome pinned to the production origin via `--host-resolver-rules`, so hosted-wallet passkeys keep working offline from our hosting (§3.9).                                                                                                                                                                                                                                                                                                                                          |
| `packages/desktop-download-web`  | Public download page for the desktop app (`download.zk.money`): embeds GitHub's stable `releases/latest/download/<asset>` permalinks (version-less artifact names) for the per-OS installers — macOS ships Apple Silicon and Intel separately and the browser cannot tell them apart (Safari reports `MacIntel` on both), so the page leads with Apple Silicon and links Intel beside it — static links plus a display-only fetch of the latest version that degrades to nothing — and Linux checksum verification (the macOS/Windows installers are code-signed); also serves the desktop user docs (bundled from `packages/web-wallet-desktop/{USER-GUIDE,HOW-IT-WORKS}.md` at build time) at `/guide` and `/how-it-works`. `src/docs.ts` holds the site's whole route table and `resolveRoute` maps a pathname to the download page, a bundled doc, or not-found; `vercel.json` rewrites every path the filesystem does not answer to `index.html`, so route knowledge lives in one place and `test/routes.test.ts` pins it. It also serves the zk.money product documentation from `packages/desktop-download-web/content/` under `/docs`, with a sidebar derived from the same table (each entry's required `nav` field), so a page cannot exist unlisted and the sidebar cannot list a page that does not resolve. Vercel-deployed via `deploy-desktop-download-web.yml` (§4.3). |

---

## 2. Core Protocol

This section describes every flow end-to-end: who signs what, what is checked, and where trust
lives. Edge cases are called out inline.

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
| `entrypoint_setup_intents_only(intent_hashes, pub_key_x, pub_key_y)` | Sponsored-onboarding constructor: initializes the account, enables the key, and authorizes an intent batch — and executes NOTHING. Dispatched by a sponsoring FPC as a batched call, matched by the shipped policy's `ByAny` entry (§2.2.3); the no-payload shape keeps onboarding free of caller-chosen execution — the batch's other calls are separate, user-authorized circuits. Signature: the intents-only hash, as in `authorize_intents`.                                                                                                                                                                                                                                                                                                                             |
| `entrypoint_cancel`                                                  | Cancel an in-flight mempool tx by burning its `tx_nonce`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `enable_key(x, y)`                                                   | Add a new pubkey post-initialization; self-call only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `recover_account(...)`                                               | Re-enable a fresh pubkey by proving knowledge of the master secret key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `authorize_intents(intent_hashes)`                                   | Authorize an intent batch when the account is NOT the tx entrypoint (FPC-sponsored mode, §2.2.3): verifies one signature over `poseidon2_with_separator(intent_hashes, DOM_SEP__SIGNATURE_PAYLOAD)` (length-domain-separated from the 5-element combined form) and writes the same `intents_hashes` batch note as `entrypoint_with_intent`, so `verify_private_authwit` works unchanged. Deliberately not msg_sender-gated (the caller is the sponsoring FPC; authorization is the signature) and deliberately NOT initialization-checked: pre-init there are no enabled keys, so `validate_normal` is the gate. Under an FPC entrypoint this is dispatched as a batched call, built client-side (§2.2.3). |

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
| `SCHNORR`, `MULTISIG`                                | Reserved; not wired in alpha.                                                     |

**Witness layout (inline verifier):**

```
[0..31]  pub_key_x          // 32 bytes
[32..63] pub_key_y          // 32 bytes
[64..]   signature + auth-scheme-specific suffix
```

The account verifies the signature directly against the witness pubkey, then asserts that pubkey is
enabled (its `key_id` exists in `enabled_keys`).

**Edge case: setup vs entrypoint.** `entrypoint_setup` is the _only_ path that can flip
`is_initialized` and enable the first key. Subsequent calls to `entrypoint_setup` will fail because
`is_initialized` cannot be written twice. There is a matching `recover_account_setup` for accounts
that were never initialized — needed because a user can lose their passkey before ever sending a tx.

#### 2.1.1 Recovery via master-secret-key derivation

Problem: passkeys are domain-bound. If `auth.zk.money` is unreachable (or the user's iCloud Keychain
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
test mode it sits in plain `AsyncStorage` — that is why a release build refuses to run with
`IS_TEST_ACCOUNT=true`.

### 2.2 Fee payment

L2 transactions pay fees in "fee juice". The wallet uses one of several fee-payment contracts
(FPCs), chosen at tx-build time by `ClientFeeService`. On a deployment cut from this tree only
ClaimFPC is reachable: both mobile rails resolve through the ObsidionFPC address that newly
generated profiles omit (§2.2.2).

#### 2.2.1 SponsorFPC (simple)

The vanilla Aztec sponsor pattern. The FPC pays fees unconditionally on behalf of any caller. Used
in dev/simulator mode and as a fallback. Configured via `EXPO_PUBLIC_USE_SPONSOR_FPC=true`. NEVER TO
BE AVAILABLE IN PRODUCTION

#### 2.2.2 ObsidionFPC with `fee_entrypoint_sponsor_zk`

EXCLUDED FROM THE CURRENT BUILD AND DEPLOY. `obsidion_fpc` and the `app_attest_chain` circuit it verifies are both excluded from the default contract build, and the deploy publishes no instance, so newly generated profiles omit it. Mobile bundles only the frozen v4 App Attest manifest as a result, and `getAppAttestCircuitManifest` throws on v5. That reaches further than the profiles this deployment emits: `staging-v5` still publishes an ObsidionFPC address, so fresh App Attest enrollment and re-enrollment against the current staging deployment no longer work either. Already-cached proofs still verify against the frozen `APP_ATTEST_VK_BASE64`. Fresh v5 enrollment is unsupported until the replacement FPC lands. Profile versions published earlier are immutable and still carry their shipped addresses — `staging-v4` and `staging-v5` both do. Mobile cannot pay fees against such a deployment at all: `getDefaultSendOptions` resolves the ObsidionFPC address before it consults the fee provider, so with no address it raises `FeeUnavailableError` — and that gate sits ahead of `SimulatorFeeProvider` too, which is why sandbox `USE_SPONSOR_FPC` mode also stops working. Mobile is deprioritized and gets a replacement FPC when it resumes. The Noir sources and the TypeScript binding stay in the tree. Reviving the runtime path takes `pnpm build-contracts -c obsidion_fpc -c app_attest_chain`, plus restoring by hand: `src/artifacts/lazy/obsidion_fpc.ts`, its `HARDCODED_ARTIFACT_IMPORTS` entry, and the v5 manifest import in mobile's `appAttestCircuit.ts`. The mechanism below describes that source.

Goal: same outcome, no backend in the loop. The device proves it owns a Grumpkin private key bound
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
   user's Grumpkin pubkey (noir-lang/schnorr v0.4.0 Poseidon2-challenge scheme; signature travels as
   the `[Field; 4]` s/e limb encoding of TS `SchnorrSignature.toLimbFields()`).
9. Emit the same nullifier shape for replay protection.

Two entrypoint shapes:

- `fee_entrypoint_sponsor_zk` — user's account is at the top of the stack and drives execution; FPC
  pays in setup phase.

#### 2.2.3 ClaimFPC — NameClaim-gated campaign sponsorship (web wallet)

For clients without App Attest (the web wallet), a SEPARATE campaign FPC
(`packages/contracts/contracts/fee_paying/claim_fpc/`) sponsors fees, independently of ObsidionFPC's
App-Attest surface. The FPC itself is the tx entrypoint (`from: NO_FROM`,
`maybe_msg_sender() == none`) and controls the whole callstack — the griefing defense. The SHIPPED
policy is a single `ByAny` entry, so sponsorship is open: any private, non-FPC call an eligible user
batches is dispatchable, and the spend brakes are that entry's flat per-batch budget, the
fee-per-gas ceilings, and the per-user daily allowance (funds cannot be stolen through dispatch —
fee juice is non-transferable and user assets stay authwit-gated — so metered waste is the whole
exposure). The per-call whitelist is the same contract's other mode, one deploy constant away
(`CLAIM_FPC_POLICY_MODE`, §5) with its measured gas inventory intact — openness is the CONFIG this
deploy ships, not a capability the contract lost.

**Eligibility (`subscribe_with_name_claim`)** is chained from public L1 artifacts, verified
in-circuit (6 keccaks + 2 secp256k1 verifies, `src/eligibility.nr` replicates the L1 bytes exactly):
the domain owner's full pubkey is pinned in the config (the deploy-time audit is
keccak(pubkey)[12..] == `Registry.domainOwner`; the circuit verifies, never recovers, so no per-call
pubkey witness is needed); the user's bootstrap pubkey CREATE2-derives their `OxideAccount` (OZ
ERC-1167 clone-with-immutable-args, salt 0, byte-for-byte
`OxideAccountFactory.predictAccountAddress`); the domain owner's EIP-712 signature over
`NameClaim{name_hash, oxide_account, nonce, deadline}` is verified against the Registry's domain
separator; and a bootstrap-key signature over `keccak("OBSIDION_L2_BINDING_V1" ‖ l2_address)` binds
THIS L2 account. `deadline` is signed data only, never enforced — after a rollup-version migration
the witness set must still reconstruct from the master secret + public L1. Nullifier:
`poseidon2([oxide_account], DOM_SEP__CLAIM_SUBSCRIPTION)` — one subscription per claimed account per
rollup version. The claiming tx mints the user's `SubscriptionNote{uses}` in the setup phase, so the
note is non-revertible together with the claim nullifier — a reverting sponsored call cannot burn
the one-per-account claim without minting the subscription. Account onboarding is NOT
an FPC concern: the FPC knows nothing about accounts (no typed imports, no key forwarding) — the
batch simply includes a client-built call to the account class's no-payload setup constructor
`entrypoint_setup_intents_only` (§2.1), followed by the sponsored calls it authorized. A fresh
user's first-ever tx initializes the account AND executes its first sponsored batch, with zero
funds.

**`sponsor`** (follow-up txs) calls shared
`consume_subscription` — pops the user's `SubscriptionNote` (the note itself is the identity
binding: only the owner's PXE can produce it, so quota-burning on someone else's behalf is
structurally impossible) and the note chain is also the rate limiter: the note carries
`{uses, refilled_at}`, each use re-mints `uses-1`, and an exhausted note refills to
`config.max_daily_tx` once `config.refill_period` seconds of chain time have passed since
`refilled_at` (anchor-timestamped; a popped note only exists in anchors at or after its insertion,
so the elapsed check cannot be gamed with a stale anchor). Pure refresh lives in
`notes.nr::refresh_subscription_note`. No client-side state, no date argument, no per-day nullifier
for the subscription itself — the client passes nothing and there is nothing to reset. `sponsor`
caps tx expiration at anchor+TTL for mempool hygiene; the SIPA broadcast tightens that to epoch-day
freshness from inside the batch (`set_expiration_timestamp` keeps the minimum, so the two compose).

**Which entrypoint a batch rides is a question for the chain, not for client state.** Three facts
gate a sponsored tx and they are orthogonal: the L1 name claim (permanent, per tag), the L2 account
initialization (per account, `getIsInitialized()`), and the subscription (per **ClaimFPC INSTANCE**
per account, since the notes live in the deployed contract's storage — a redeployed FPC leaves every
existing user unsubscribed at once). `has_subscription(user)` is the utility that answers the third;
it is deliberately separate from `get_subscription_uses`, whose `0` means either "no note" or "note
exhausted until refill", and subscribing over a live note re-nullifies a spent nullifier and
reverts. It views notes through the caller's own PXE, so the asker must hold the FPC instance and
class before it asks — an unregistered FPC throws rather than answering `false`.
The eligibility witness is not a fourth fact but a derivation: `nonce`/`deadline`/signature
are published by the Registry's `NameClaimed` log and the binding signature is minted from the
master key per call, so `readNameClaimLog` (sdk) rebuilds it from L1 whenever the device's
`NameClaimStore` cache (front-core, per L2 account) is missing — a browser wipe or an FPC redeploy
costs one log query, not the account's sponsored fees. The cache is never cleared on a successful
subscribe: the nullifier is siloed by the FPC's address, so the same artifacts subscribe again on
the next instance. Reading L1 rather than replaying account-service's `domain_claims` ledger keeps
fee eligibility off the trusted-server path.

**Config is fixed at `configure` time; there is no admin surface.** The DEPLOY carries no config at all — the constructor's only argument is the poseidon2 hash of an operator password, so the address is fully deterministic: universal deploy (zero deployer) at the fixed versioned `CLAIM_FPC_SALT` (sdk `claimFpcRefuel.ts`), computable offline from (artifact, salt, password hash). That is what breaks the circular dependency with oxide's skim pool: the pool needs the FPC's address at ITS deploy time, while our config needs oxide's addresses — so the address is handed over first and the config lands later. `configure(password, config)` is the one-shot enable: a PRIVATE entrypoint proves knowledge of the password preimage against the committed hash (private so the password never appears in calldata — a public check could be front-run with a hostile config, permanently bricking the deterministic address, since config is one-config-ever) and enqueues the `#[only_self]` public `_configure`, which stores the one `PublicImmutable<Config>` (WithHash-backed: a private read is ONE historical storage proof); the initialization nullifier makes a second configure revert, and until the first one lands every entrypoint fails its config read, so a deployed-but-unconfigured FPC is inert (`is_configured` is the utility deploy tooling gates on). Each entrypoint reads that config. The config carries the L1 constants (domain owner, Registry domain separator halves, factory + implementation addresses), `max_daily_tx` + `refill_period` (the per-window allowance and its length; 86400s in production, short in test deployments), fee-per-gas ceilings, and one `policy_root`. The sponsorable-call policy itself is a public canonical manifest served from the config profile's contract entry, not secret or trusted mutable state. It is a fixed-depth binary Poseidon2 tree with 64 leaves (`depth = 6`): each real leaf commits `[kind, target, selector, max_fee]` under leaf separator `1239`, unused leaves are the canonical zero/empty entry, and internal nodes hash `[left, right]` under separator `1240`. Moving the entries out of `Config` removes their constructor public-data writes—the original eight-entry struct exceeded Aztec's transaction storage-write ceiling—while preserving atomic immutability because changing any entry changes the root and therefore requires deploying and funding a new FPC. The SHIPPED policy is a SINGLE entry of the fourth kind, `ByAny(max_fee)`: it matches ANY dispatched private call except one into the FPC itself (non-self is load-bearing — a dispatched call runs with msg_sender == the FPC, which would satisfy `#[only_self]`, so no batch can reach `_configure` or re-enter an entrypoint), and its `max_fee` is a PER-BATCH budget the circuit counts AT MOST ONCE however many calls match through it. Openness is safe because dispatch cannot move funds — fee juice is non-transferable and user assets stay authwit-gated — so the budget bounds the only exposure, metered waste, and no product flow, contract class, or oxide address needs a policy change to become sponsorable (an oxide deployment roll no longer touches the sponsorship surface; the eligibility constants remain deployment-coupled). The specific kinds (`ByAddress`, `ByClass`, `BySelf`) stay in-circuit — and their whole off-chain apparatus stays in-tree: the per-call entry builder, the measured gas inventory behind its budgets, and the client declaration that matches them (§5). A deploy that wants per-call ceilings back flips `CLAIM_FPC_POLICY_MODE` and changes nothing in the contract. Changing the policy is still the salt bump: a `CLAIM_FPC_SALT` version bump, a fresh deploy + `configure` against the new manifest, and re-sharing the new counterfactual with oxide so their skim pool repoints and re-funds. The old instance stays on-chain and is simply abandoned; its address cannot be reused, since the address is a pure function of (class, salt, password hash).

Every non-empty call carries a `PolicyMerkleProof{entry, leaf_index, sibling_path[6]}` plus the existing `ClassWitness`. The contract constrains `leaf_index < 64`, recomputes the root bottom-up according to the index bits, and requires equality with `config.policy_root` before interpreting the committed entry as `ByAddress(target, selector)`, `ByClass(class_id, selector)` (the `ClassWitness{class_id, salted_initialization_hash, public_keys}` proves `target == AztecAddress::compute_from_class_id(...)`, covering per-link paylink escrows and fresh account instances), `BySelf(selector)`—a call back into the FPC's own `#[only_self]` code, where the target is the FPC by definition and `entry.target` must be zero — or `ByAny`: any private call whose target is NOT the FPC, zero target and selector (the shipped policy's one entry; the other kinds have no committed leaves today). Each committed entry carries its own `max_fee` — a PER-BATCH budget counted at most once for `ByAny`, a per-call marginal for the rest (the accounting is one pure function, `add_entry_budget` in `config.nr`, with nargo tests for both rules) (the batch cap is the contract's own `CLAIM_FPC_OVERHEAD_GAS` — the
entrypoint's overhead, an `#[abi(fpc_gas)]` global in `claim_fpc/src/main.nr` pinned to the protocol's metering constants by the sdk's `meterClaimFpcOverheadGas` derivation (asserted equal to the artifact global in `claimFpcGasInventory.test.ts`) — priced at the config's `max_fee_per_{da,l2}_gas` and charged once per batch, plus the `ByAny` budget once if any call matched through it, plus the SUM of the specific entries' MARGINAL max_fees; asserted in private so an over-limit tx cannot even be proven. The overhead is a property of the FPC's code, not a deploy input: a config carries only the price, never the gas). **The cap bounds what a tx DECLARES** — `(gas_limits + teardown_gas_limits) × max_fees_per_gas` — not what it spends, so a sponsored send has to declare limits the budget was derived from, and WHICH numbers those are follows the deployed policy: `claimFpcSponsoredFee(policy, calls)` (sdk `claimFpcBatchGas.ts`) declares the shared `CLAIM_FPC_MAX_BATCH_{DA,L2}_GAS` constants (`@obsidion/core` — the same numbers the deploy prices into the `ByAny` entry's per-batch budget) when the manifest carries a `ByAny` entry, and the per-call inventory (overhead + each call's marginal) when it does not — `claimFpcPolicySponsorsAnyCall` is the one test, so a client is correct under either deployment without a release. `ObsidionWallet.sendTx` forwards those limits into its gas-estimation pre-simulation, where the assert also runs. Left to upstream defaults an estimation pass declares three times `MAX_PROCESSABLE_L2_GAS`, already past the ceiling, and a send the network's per-tx admission limit, which at today's testnet fee fits the caps' ceiling with ~1% to spare and so breaks on the first uptick (an order of magnitude over a per-call inventory, i.e. rejected outright there); `claimFpcGasInventory.test.ts` pins both. Declaring the policy's own numbers costs nothing (a private tx is charged its METERED gas, and teardown — charged at its limit — is zero), and the assert reduces to the comparison it is meant to be: the tx's fee-per-gas against the config's, so the headroom is `max_fee_per_l2_gas / (padded min fee)` (~3× on testnet today) and sponsorship pauses — by design — only when a sustained base-fee spike closes it. Every non-empty call in the
`MAX_SPONSORED_CALLS = 4` batch must match its supplied committed entry; dispatch is a pure ordered loop — private legs
by args hash, public legs ENQUEUED by calldata hash (`FunctionCall.args_hash` IS the calldata hash
when `is_public`), with the preimage riding the tx's hashed args either way. Committed entries bind public
and private legs alike, because what the policy matches is the BOUND selector (`bound_selector`,
config.nr): for a private call that is `function_selector`, which the protocol dispatches on, but a
public call is enqueued by CALLDATA HASH and the target's `public_dispatch` reads the function from
the calldata's FIRST FIELD — so `function_selector` is decorative there, and a caller who names a
committed selector while dispatching other calldata would otherwise execute something else entirely.
The FPC therefore takes a public leg's selector FROM the calldata, and binds that calldata to the
hash being dispatched: the caller supplies the preimage (fixed-width `MAX_PUBLIC_CALLDATA_FIELDS` =
16 per call slot, with its true length), and the circuit asserts
`poseidon2_hash_subarray([DOM_SEP__PUBLIC_CALLDATA, ...calldata], len + 1) == args_hash` — that
subarray form is `hash_calldata_array` for the same preimage, pinned by a nargo test. Substituting a
preimage changes the hash, and the hash is what executes, so the matched selector is the one that
runs (nargo tests cover the substitution and the shortened-length attempts). A public leg's calldata
must fit the 16-field bound, since the circuit holds it whole; private args are unaffected, as only
their hash rides the batch. Public legs cost the PUBLIC metering regime
(`PUBLIC_TX_L2_GAS_OVERHEAD` 540k against the private 440k, plus 20k AVM startup per enqueued call
and roughly double the per-side-effect rates), all of it inside the declared caps — an AVM-heavy leg
runs out of gas rather than overspending the FPC — and a per-call policy that commits a public entry
owes it a measured gas budget like any other flavor (§5). `hide_msg_sender` is rejected for every
leg: consumers must see the FPC as `msg_sender` to verify the authwits the user signed. Nothing is special-cased: the account's
`authorize_intents` / `entrypoint_setup_intents_only` ride the batch like any other call — matched
by the shipped policy's `ByAny` entry; a per-call policy commits their `ByClass` leaves instead,
which is also how such a policy selects which ACCOUNT CLASSES may be sponsored (ONE user signature
over the intents-only hash authorizes the whole batch; the capsule and witness are PXE-side). **The FPC has exactly THREE entrypoints** — `subscribe_with_name_claim`, `sponsor`,
and the fee-juice `refuel` (below, no eligibility by design) — and everything else it can pay for is
a whitelisted batch member, including its own SIPA broadcast. Capability therefore composes through
the whitelist rather than through new entrypoints (no `subscribe+X` / `sponsor+X` combinatorics),
and each batched call is its own circuit, so a batch pays only for what it carries. Changing
anything — policy, limits, keys — still means deploying and funding a new FPC (an unfunded FPC is
inert, so funding is the kill switch), but with the deterministic address the fresh instance gets
there by bumping `CLAIM_FPC_SALT`'s version (or the password), never by re-running the same deploy
with different args. The FPC owns no private notes of its own (users own the `SubscriptionNote`s),
so it needs no PXE key registration.

**Skim funding + `refuel` (permissionless fee-juice top-up).** Past bootstrap, the FPC is funded by oxide's portal skimming a cut of user deposits and withdrawals into an L1 pool — and because that is the real funding path, the deploy's bootstrap float is deliberately SMALL on testnet+ (100 FJ, with deploy reruns re-funding only under 10 FJ so they never stack float): it drains within hours of real use, which is what exercises the refuel race on staging; sandbox keeps the fat 1000 FJ default, since its e2e suites spend from the deployed FPC and have no skim pool to refuel from. Racers consume the pool for an L1 bounty and, in the same tx, deposit the skim through the canonical `FeeJuicePortal.depositToAztecPublic(to = FPC, amount, secretHash)`. The claim secret is PUBLIC (oxide's `PORTAL_CONSTANT_SECRET`, mirrored on-chain as `config.claim_secret`) — it gates nothing, because the L1→L2 message content hash already binds recipient and amount; it only lets anyone finish the L2 leg. That leg is the FPC's `refuel(amount, message_leaf_index)` entrypoint: top-of-stack (`maybe_msg_sender() == none`, so a wrapper account can't ride the cap for its own calls), no subscription, no signature — it reads config, caps the declared fee at min(`REFUEL_OVERHEAD_GAS` priced at the config's fee-per-gas, `amount`) so it is never net-negative, sets itself fee payer, and calls the canonical FeeJuice's `claim_and_end_setup`, which consumes the message and credits the balance NON-REVERTIBLY during setup — the claimed juice pays for its own claim, so refuel works exactly when it matters, with the FPC near empty. Losing the race costs nothing: the duplicate message-consumption nullifier drops the tx before any fee is charged; the griefing bound is one overhead-cap of sequencer fees per funding message, which the pool's minimum skim (enforced L1-side) dominates. Client side, `FpcRefuelService` (sdk) is fired-and-forgotten from every sponsored web gateway's post-tx tail (strictly after the primary send resolves — the wallet serializes local proving): it reads the FPC's fee-juice balance straight off public storage (`computeFeePayerBalanceStorageSlot` + `getPublicStorageAt`, no wallet needed), and below the threshold (`DEFAULT_FPC_REFUEL_THRESHOLD` = 100 FJ, `VITE_FPC_REFUEL_THRESHOLD` override) scans the portal's `DepositToAztecPublic` L1 logs for deposits addressed to the FPC, filters to ripe (`isL1ToL2MessageReady`) and unconsumed (`computeFeeJuiceMessageNullifier` against the nullifier tree, with the secret read from the FPC's own config so client and circuit cannot skew), and sends ONE `NO_FROM` refuel tx for the oldest — debounced internally, never surfacing into the user's flow. The refuel needs no policy entry (it is an entrypoint, not a batched call) and no witness handoff from the L1 racer: everything is recoverable from chain state.

Note tagging is TS-side (`sendMessagesAs`), never `set_sender_for_tags` (removed in Aztec v5).
SDK-side, `packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts` builds the `NO_FROM`
`ExecutionPayload`s (over the shared call-batch/capsule helpers in `sponsoredCall.ts`: Noir
`FunctionCall` structs with `HashedValues` preimages on `extraHashedArgs`, the intents-only
signature hash, the `CAPSULE_SLOT` intent capsule). It parses the public manifest, rebuilds all 64 leaves and the root, precomputes the six-sibling witnesses, selects each call's leaf — a `ByAny` entry when the manifest commits one, since that leaf DISABLES per-call matching for every call that is not into the FPC itself, else the matching `ByAddress` / `ByClass` / `BySelf` entry — and rejects an unmatchable call (in the shipped policy: one targeting the FPC itself) before simulation; it also carries each public leg's calldata in the clear for the circuit to bind (`buildSponsoredCallBatch`, sdk); the contract remains the authority and rejects a forged entry, fee, index, or path. Binding usage requirement: `NO_FROM` sends carry
EMPTY PXE note scopes by default and the note store returns zero notes for an empty scope set —
callers must pass `additionalScopes` naming every address that OWNS notes the batch reads, or every note read in the tx silently sees nothing. For a ClaimFPC batch that is the user alone (`[user]`, and `sendMessagesAs: user` already implies it) plus any note-owning contract whose keys PXE holds: a paylink instance owns both its `PaylinkNote` (which the contract itself tags `with_sender(self.address)`) and the escrowed token note (which the token delivers under the tx-level `sendMessagesAs` — see escrow note discovery below), so paylink batches scope the instance too. The FPC address is never one of them — users own the `SubscriptionNote`s, delivery is unconstrained under the tx-level tag sender, and PXE holds no FPC keys, so scoping it only buys one `sync_state` brillig run per contract per anchor block that finds nothing. `refuel` reads no notes and sends with no scopes at all. `NO_FROM` is a first-class sender in `ObsidionWallet.sendTx`: it rides the SAME single-sim
pipeline as account sends (`simulateTxAssumingSynced` and `buildSendRequest` dispatch to upstream's
`DefaultEntrypoint`; staged `finalize`, gas-delta enforcement, and the parked-prove machinery apply
uniformly; pending-record persistence is skipped — no user fee leg to bump on a sponsored batch).
This is load-bearing for the sponsored×TEE composition: `buildSponsoredTeeOperation` (sdk) assembles
TEE-attested oxide-token operations as ClaimFPC batches (`[account auth, op, publish_da]` — the
token's randomness index is transient-storage-backed, so no reset call opens the batch — capsules
riding the payload via `buildClaimSponsorPayload`'s `extraCapsules`), and NO_FROM sends ride the
SAME staged single-sim finalizer as account sends, so the sponsored batch publishes DA and its
minted notes stay discoverable (`packages/sdk/test/fpc/claimFpcOxideTee.test.ts` proves sponsored
create + claim of a real-token paylink, single sim each).

Status: sandbox e2e green (`packages/sdk/test/fpc/claimFpc.test.ts`, synthetic
domain-owner/bootstrap identity): claim + account setup + first transfer in ONE sponsored tx,
sponsor decrementing the note allowance, negative paths (exhausted allowance refusing then refilling
after the window, a call targeting the FPC itself refused, a forged inclusion witness rejected by ClaimFPC, a declared fee above the `ByAny`
budget rejected, tampered claim signature), a PER-CALL policy FPC beside the open one (its committed
calls dispatch with the inventory declared as limits, anything uncommitted refused), a PUBLIC leg in
a sponsored batch (an enqueued `TestToken.decimals` view beside a private call), and SPONSORED DIRECT-PAYLINK
CREATION **and CLAIMING** under the `ByAny` entry — the batch dispatches `deposit` / `claim` on
a counterfactual escrow; on creation the
escrow pulls funding from the user through the collapsed authwit, and the sdk e2e then claims the
same link back through a second sponsored batch. To make creation sponsorable,
`PaylinkDirect.deposit` takes an explicit `sender` (the funding account; refund rights bind to it)
and delegates authorization entirely to the token's standard gate on the pull: a self-created link
(account entrypoint, msg_sender == sender) needs nothing, a sponsored one (msg_sender is the FPC)
consumes the sender's authwit — ONE flow, no zero-address branch. `PaylinkService` injects the
creator as `sender`. To make CLAIMING sponsorable, `PaylinkDirect.claim` takes an explicit
`recipient` (the payout target) instead of paying `msg_sender` — which would have paid the FPC on a
sponsored claim — and the claim is authorized BY the recipient via
`#[authorize_once("recipient", "authwit_nonce")]`: a self-claim (account entrypoint, msg_sender ==
recipient) needs no authwit and passes `authwit_nonce = 0` (the macro asserts zero on the self
path); any other callstack (a sponsoring FPC, a wrapper) consumes the recipient's authwit over a
fresh-nonce'd call, so a foreign callstack cannot redirect the payout to an unconsenting address —
and the nonce makes each such authorization single-use, so a claim authwit cannot be replayed for a
later call on the same account. The sponsored claim batch therefore carries `authorize_intents` over
the claim intent — a unique NON-empty set; an empty-intents authorization must never ride a second
batch for the same account, because `authorize_intents` initializes the intents-hash note slot and
the empty set is a constant (collides with the setup-only onboarding batch as "Existing nullifier").
`claim` dispatches under the policy's `ByAny` entry like every sponsored call, the paylinkDirect class-id pin in `@obsidion/core`
is refreshed for the new artifact, and `PaylinkDirectClaimService` passes the recipient.
`PaylinkEmail.deposit` takes the SAME explicit `sender` (same authwit-gated pull, same one-flow
shape), so email-locked CREATION is sponsorable too, and the paylinkEmail class-id pin is
refreshed for the new artifact. `PaylinkEmail.refund_pre_claim` / `refund_post_claim` take the same
`sender` + `#[authorize_once]` treatment — `execute_refund` still binds the payout to the note's
sender_hash, so the authwit adds consent without widening who can be paid — which is what makes both
refunds sponsorable. `PaylinkDirect.refund_pre_claim` / `refund_post_claim` take the same
`sender` + `#[authorize_once]` treatment (they previously derived the sender from `msg_sender`, which
paid the FPC on a sponsored call). Web create sets `from_claimable = chainNow + PAYLINK_GRACE_PERIOD_SECONDS` (`@obsidion/core/constants`, default 0 = claimable immediately; `VITE_E2E_PAYLINK_GRACE_SECONDS` overrides it in e2e). The activity detail modal offers **Cancel paylink** during that grace window (`refund_pre_claim`) and **Reclaim funds** after `untilClaimable` (`refund_post_claim`), both flavors, and nothing while the claim window is open. Email refunds
matter more than direct's when a mistyped address is claimable by nobody, and the web
account has no fee rail — the sponsored refund is its only exit.
`PaylinkEmail.claim` gets the SAME recipient treatment: it drops
the separate `caller` arg — the zkJWT proof is verified with `recipient` in the caller slot, so
the proof binding and the payout target are structurally one value — and is authorized BY the
recipient via the same `#[authorize_once("recipient", "authwit_nonce")]` (self-claim passes nonce
0; a sponsored claim consumes the recipient's authwit over the fresh-nonce'd call). Its tx
enqueues a THIRD public call on top of the direct claim's two `check_timestamp`s — the bound
OidcKeyRegistry's `assert_valid` view, carrying the JWK/AUD allowlist check + iat freshness. The zkJWT vkey the
claim sends is pinned beside its hash (`ZKJWT_VK_BASE64` in `@obsidion/core/constants`, written by
the same `refreshZkJwtVkeyHash` bb output as `ZKJWT_VKEY_HASH` and the committed binary vk; Check D
enforces all three agree; sdk `getZkJwtVkey()` hash-checks on first use) — shipping the key spares
clients bb.js's `getVerificationKey`, which costs a second prove.

The web wallet runs the sponsored rail for real over the SAME `PaylinkService` as mobile: the
ClaimFPC-sponsored, TEE-attested create/claim orchestration lives in
`PaylinkService.createSponsoredPaylink` / `claimSponsoredPaylink` (each wrapping
`buildSponsoredTeeOperation` — create resolves the funding-pull note via
`account.makeSpendMetadataResolver()`, claim via the escrow-keyed
`makePaylinkSpendMetadataResolver`), an additive convergence that leaves mobile's self-paid
`createPaylinkContract` / `claimPaylink` byte-for-byte untouched. `createSponsoredPaylink` covers
both flavors: an optional `email` arg (address + OidcKeyRegistry address + zkJWT vkey hash) flips
the escrow to `paylinkEmail`, routing the deposit args through the flavor processor; the web
NewLink screen exposes it as "Require email to claim" and the fragment carries the flavor + email
hint, and an optional `from_claimable` opens a grace window. Web create passes `chainNow + PAYLINK_GRACE_PERIOD_SECONDS` (`@obsidion/core/constants`, default 0 = claimable immediately; `VITE_E2E_PAYLINK_GRACE_SECONDS` overrides it in e2e).
`claimSponsoredPaylink` covers both flavors too: an email claim passes `options.zkProof` (a
claimer-bound zkJWT proof) and the method builds the proof-carrying claim interaction with the
recipient + fresh authwit nonce appended. The web /link view claims email links in the browser
when a Google OAuth client is configured: the proof comes from an encrypted cache
(`ZkJwtStorage` over an MSK-derived WebCrypto AES-GCM `EncryptedStorageAdapter`, key domain
`zkjwt-store`) or fresh — a Google OIDC id_token popup whose `nonce` is
`poseidon2(preimage, claimer address)` (same relay-through-localStorage shape as the X popup;
COOP severs `window.opener`), then witness + UltraHonk proof in the browser
(`zkJwtProver.ts`, the ACVM/noirc_abi WASM `web/` entrypoints + bb.js `noir-recursive`, mirroring
the SIPA resolution prover). Both claim surfaces guard against a wrong-account sign-in before the
prove: the Google request carries the link's email hint as `login_hint` (pre-selecting the right
account in the chooser), and the sdk's `assertJwtEmailMatchesCommitment` hashes the id_token's
email against the link's commitment, failing fast with a named-email error instead of after a
wasted prove (the circuit still enforces the match authoritatively). Apple stays app-only on web:
its email-scoped flow requires `response_mode=form_post` — a server endpoint this stack doesn't
have — so an unconfigured deployment (and any non-Google-account email) still hands off to the app.
`refundSponsoredPaylink` (both flavors, mirroring the claim leg with the refund intent; `gracePeriod` selects `refund_pre_claim` vs `refund_post_claim`)
backs the creator-side "Cancel paylink" / "Reclaim funds" CTAs on both the /link view and the activity detail modal
(§3.8), offered while `now < fromClaimable` or once an unclaimed link this device created sits past `untilClaimable` (web create defaults `PAYLINK_GRACE_PERIOD_SECONDS` to 0, so production's only refund window is post-expiry; the stored create row supplies creator identity and expiry, looked up by link
secret PLUS flavor — flavor is part of the row identity, and of the key hash, so a direct and an email link created the same day never share a secret. The /link view withholds Claim while chain `now < fromClaimable` — a countdown from the escrow note's window via `sync_note` (the contract would reject anyway) — and a creator link this device made takes Cancel during grace or Reclaim after expiry over the claim CTA). The browser-side wiring — config resolution, the onboarding wizard, the paylink/SIPA
glue, the PXE boot chain, the vite plugins, the Playwright e2e — is §3.8.

ClaimFPC deploys through the SAME network-generic pipeline as every other contract: it is a
contract step (plus a `configure` action and a fee-juice fund step) in the deploy graph
`pnpm run:deploy -n <sandbox|testnet|mainnet>` runs, so it gets the framework's on-chain
inventory idempotency and funding like everything else — and, when the pipeline's
`MANIFEST_SLICE_PATH`/`DEPLOY_SOURCE_COMMIT` handoff is set, its entry in the deployment
envelope the profile publisher consumes (a direct run is chain-only);
`ContractService` then resolves its address like any other contract on every client. The deploy's own fees follow the framework's policy — sandbox pays via the canonical SponsoredFPC, testnet+ through the PasswordFPC that bootstrapped itself before the graph ran (§5.2), so the admin signs every deploy transaction while holding no fee juice at all. (For runtime `ObsidionWalletBackend` consumers, note that handing `.send()` a literal `{ from }` REPLACES the wallet's default send options rather than merging into them, silently reverting the fee payer — the standalone PublicChecks publish script resolves the defaults explicitly for exactly this reason.) The deploy graph runs the TWO-PHASE shape the deterministic address requires: a universal-deploy contract step at the network's ClaimFPC salt whose only initializer arg is the `CLAIM_FPC_PASSWORD` hash (sandbox uses the fixed `SANDBOX_CLAIM_FPC_PASSWORD`; `claimFpcPasswordHash`, sdk, mirrors the circuit's FieldCompressedString packing), then a `configure(password, config)` action — gated on the `is_configured` utility, so a run that died between the phases resumes at configure. Both phases are idempotent by chain state. The counterfactual comes from OXIDE: they derive it from a salt they seed at their L1 deploy and publish `(fpcBeneficiary, fpcBeneficiarySalt)` in their env manifest, because their FPCFunder's beneficiary is immutable and is baked before our config exists — `resolveClaimFpcPin` (backend) reads that pair and `CLAIM_FPC_ADDRESS_PINS` (`@obsidion/core/constants`, `{salt, passwordHash, address}` per network) is the fallback for manifests predating it, taken with a loud warning. Both deploy paths rederive the address from their salt and our artifact and password and refuse a divergence, which is what catches an artifact or password drift; the sdk's `claimFpcAddressPin` test recomputes every fallback pin from the freshly built artifact. Salts are per network (`CLAIM_FPC_SALT_V3`, `CLAIM_FPC_SALT_V4`) so one network needing a fresh instance cannot move another's address. The only ClaimFPC-specific piece is its one-shot `configure` config,
built by `packages/backend/src/claimFpcConfig.ts`: the Registry EIP-712 domain separator, the
`OxideAccountFactory` + its clone `implementation()` read off L1, the domain-owner public key, the public skim-pool claim secret (oxide's `PORTAL_CONSTANT_SECRET`, imported from the vendored `@oxide/oxide-lib` — the same constant whose hash their `fpcFunder`/`OxidePortal` skim attaches to every FeeJuicePortal deposit), and
the sponsorable-call policy manifest. `buildClaimFpcConfig` builds the fixed 64-leaf tree over whichever policy `CLAIM_FPC_POLICY_MODE` (same file) names, puts only its root in the config, and returns the JSON-safe manifest for publication beside the registry address. At `"open"` — what ships — that tree holds a SINGLE `ByAny` entry whose per-batch `max_fee` is DERIVED, never hand-set: the shared `CLAIM_FPC_MAX_BATCH_{DA,L2}_GAS` constants (`@obsidion/core` — sized to roughly 2× the most expensive measured real product flow, rationale on the constants; the SAME numbers every sponsored tx declares as its limits) priced at the deployer's fee-per-gas knob (`MAX_FEE_PER_DA_GAS` / `MAX_FEE_PER_L2_GAS`, `claimFpcConfig.ts`; knob values set from live base-fee stats — `api.clustec.xyz/networks/{testnet,mainnet}/fees/stats`), which also ships IN the config as `max_fee_per_{da,l2}_gas` so the circuit can price the overhead itself — the fee decisions such a deploy reviews are the price per gas and the caps, never per-call budgets. At `"per-call"` the tree holds `buildClaimFpcPerCallEntries` instead: one entry per sponsorable (address|class, selector) — the oxide-token `transfer` / `withdraw` / `publish_da`, both paylink flavors' `deposit` / `claim` plus the email `refund_post_claim`, the alpha account's `entrypoint_setup_intents_only` / `authorize_intents`, and the SIPA `broadcast_sipa` — each `max_fee` that call's INVENTORY gas at the same knob, and `deploy.ts` resolves the oxide token and broadcaster those entries name (`resolveClaimFpcPerCallPins`, which fails the deploy loudly on a manifest missing that surface). A policy carrying a `ByAny` entry would have to budget any specific entry it also commits at or above the caps, since clients declare the caps for every batch under such a policy (noted on `claimFpcDeclaredGas`); neither mode builds such a mix.

That inventory is a code-level fact, not a guess — and it is also what SIZES the caps. `deriveClaimFpcGasBudgets` (sdk) derives every per-call budget from a side-effect model (`claimFpcGasModel.ts`: a private tx is metered on countable side effects, so fixed-shape calls get their exact marginal, spend-bearing ones the oxide token's full recursion ladder with `publish_da` at its capsule-schema ceiling, and the paylink claims — which enqueue public `check_timestamp` views — the PUBLIC regime with their AVM opcode residual solved from a measured tx) and cross-checks all of it against the MEASURED table (`CLAIM_FPC_GAS_TABLE`, whole sponsored txs keyed by batch shape, regenerated by running the sdk `test/fpc/` suites against a fresh sandbox with `CLAIMFPC_GAS_REPORT=1`; the recorder rides each suite's real sends as a staged-`finalize` wrapper, capturing the same `totalGas + teardownGas + finalize delta` that `sendTx` turns into gas limits, so measurement adds zero extra simulation). Fixed shapes must match the table to the gas, worst-case budgets must dominate it per dimension, the `publish_da` chunking must reproduce the measured claim pair exactly, and a missing measurement or failed cross-check throws where the numbers are used. `claimFpcGasInventory.test.ts` runs the whole derivation in CI and additionally asserts the shipped caps dominate every measured shape AND every inventory sum — which is what makes one flat declaration safe for every real product batch, and what turns a re-measurement that outgrows the caps into a red test instead of a rejected send. Client-side, `claimFpcCallGas` maps a batched call to its budget for the per-call declaration (both paylink flavors name their claim `claim`; the email one is recognizable by the zkJWT vkey+proof in its flattened args, and `refund_post_claim` reuses the claim budget, since it is the same escrow-note spend with one timestamp check instead of two plus the registry view).

The entrypoint's own overhead stays the CONTRACT's number — `CLAIM_FPC_OVERHEAD_GAS`, the `#[abi(fpc_gas)]` global in `claim_fpc/src/main.nr`, which the circuit prices at the config's fee-per-gas and charges once per batch, so a deploy cannot state it wrong. Its literals are pinned two ways, both CI-enforced: against the kernel's METERING CONSTANTS (`meterClaimFpcOverheadGas`, sdk — the Noir↔TS drift canary, asserted equal to the compiled artifact's `#[abi]` global by `claimFpcGasInventory.test.ts`; the artifact value is read back by `claimFpcOverheadGas`, contracts), and against SIMULATION: the sdk `fpc/` suite sponsors a batch whose only call is `TestToken.noop`, a side-effect-free private function — a private tx is metered on its side effects, so that tx IS the overhead — and asserts both the simulated gas and the side effects the number is built from (the tx-request nullifier plus the spent SubscriptionNote, the refreshed note with its 16-field delivery log, the fee payer's public data write). Those constants come from the OXIDE TUPLE rather than any
sandbox-local file, which is what makes the path network-generic — `loadOxideTupleForDeploy` reads
the local `sandbox.json` on sandbox and the `OXIDE_MANIFEST_URL`/`OXIDE_VERSION` env pair's manifest
elsewhere (deploy runs ContractService with the oxide overlay deliberately disabled, so it cannot go
through `getOxideClient()`). Because that config is immutable on-chain and every input is
deployment-coupled, address-based idempotency alone cannot tell a still-correct
ClaimFPC from one bound to a retired oxide deployment — the address does not move when the token,
broadcaster or registry domain does, so a skip leaves it sponsoring nothing and every sponsored call
is simply rejected. The deploy therefore fingerprints the root-bearing config (`hashClaimFpcConfig`) and publishes it as the profile's claimFpc `meta.configHash` beside the deployed address. With the deterministic address, a config change cannot silently land a new instance at the same coordinates: `deployClaimFPC` finds the live, already-configured instance, compares its on-chain config field-by-field against the intended one, and THROWS with bump-`CLAIM_FPC_SALT` guidance — applying a config change is an explicit salt-version (or password) bump, which is what moves the address and lets the fresh instance deploy + configure. The envelope's claimFpc meta also carries the `policyManifest`, and — after an oxide portal roll — `meta.retired`: the displaced generations' `{address, policyManifest}` pairs, carried forward by `carryRetiredClaimFpc` from the previous envelope at the same slice path (deduped by address, entries equal to the live address dropped). A retired instance stays live and keeps sponsoring the calls its immutable policy pins, so `loadClaimFpcPolicyForTargets` (sdk) can select it by BY_ADDRESS coverage for cross-generation flows like the intra-rollup migration's historic-token exit. The profile serves all of it in the version's flat `meta`, `ContractService` serves it from the config snapshot, and `loadClaimFpcPolicy` validates the manifest's version/depth, recomputes its declared root before sponsored-call construction, and returns the FPC address out of that same record. "That same record" is `ContractService.getContractRecord`, which returns the address and metadata together so a consumer cannot compose them itself and pair a policy that parses cleanly with a different deployment's FPC — every sponsored call would then fail simulation. The on-chain root check is still decisive if both served fields are tampered with. The
fingerprint is structural, so a new config member is covered when it is added; both directions are
tested, since a hash that flapped would redeploy on every run and a user's `SubscriptionNote` is
held against one FPC address. The domain-owner PUBLIC key resolves in precedence order: a
`CLAIM_FPC_DOMAIN_OWNER_PUBKEY` pin, the domainOwner KMS key itself (`CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN` — on KMS
tiers `contracts-deploy.sh` exports it from the `services/account-service/domain-owner-key-arn` SSM fact and
`resolveDomainOwnerPubKey` calls `GetPublicKey`, so the bound pubkey can never diverge from the key the service signs
with), a locally-held private key (sandbox), then account-service's
`/domain/info`, which now publishes `domainOwnerPubKey` alongside the address — ClaimFPC verifies
NameClaim signatures in-circuit, so an address is not enough, and a public key is not a secret. A
whitelisted class, selector, or fee change still means a fresh instance (bump `CLAIM_FPC_SALT`);
the policy is configure-time immutable.

Pending: an actual testnet ClaimFPC deployment (the pipeline supports it; nothing is deployed to the
v5 testnet registry yet). Account-service's X-session gate still ships (§3.5), but the web client no
longer calls it (removed ahead of the deposit-gated registration rewrite,
docs/proposals/registration-fee-plan.md) — registering an X app plus its `OXIDE_ACCOUNT_X_*` secrets
for staging is moot until a caller returns. The
contract-deploy workflows read no pubkey pin at all: both tiers hold the domainOwner in KMS, `contracts-deploy.sh`
reads the `services/account-service/domain-owner-key-arn` fact, and the resolver fetches the pubkey from the key
itself (`CLAIM_FPC_DOMAIN_OWNER_PUBKEY` survives only as an unseeded break-glass env override). The
fetch requires `/obsidion/<env>/deploy/` `CLAIM_FPC_PASSWORD` (the configure gate — deploy.ts fails closed via `assertFpcPassword` off-sandbox). Every deploy run covers ClaimFPC, so seeding the password is the manual prep before any contracts dispatch (`iac/scripts/seed-secrets.sh` generates it straight into SSM). The password reaches `deploy.ts` the same way every deploy secret does: the workflow's OIDC role runs `.github/scripts/fetch-deploy-params.sh`, which reads SSM Parameter Store (eu-west-2, `--with-decryption`), masks each value, and exports it into `GITHUB_ENV` for the deploy step's `process.env`. `common/AZTEC_NODE_API_KEY` (§3.2) rides the same fetch as an OPTIONAL param, so a tier whose node is open deploys with a warning rather than a failure. No key is declared in Terraform at all — `iac/modules/backend-tier`'s secrets modules compute IAM path/ARN patterns only; the key-level surface is `iac/secrets/manifest.json` (optional there, so an open-node tier deploys with a warning). An operator-created parameter under `/obsidion/<env>/common/` needs no Terraform change to reach the running services either — `loadSecretsIntoEnv` scans the bundle by path (`GetParametersByPath`), not against a declared key list. The skim-pool claim secret needs no SSM parameter or env var: `buildClaimFpcConfig` imports oxide's `PORTAL_CONSTANT_SECRET` from the vendored `@oxide/oxide-lib` (the preimage is the constant 0; its hash is pinned in their generated constants and verified equal to our aztec pin's `computeSecretHash(0)`). `REFUEL_OVERHEAD_GAS` is MEASURED and pinned: refuel is a fixed-shape tx, so the contract global carries the measured whole-tx gas exactly (da 224 / l2 659123), `claimFpcRefuelFee` declares exactly that artifact global as the limits, and the sdk e2e asserts a real send's simulated gas == the artifact global plus the tx-effect shape the number is built from. The configure + refuel path is sandbox-e2e'd in `packages/sdk/test/fpc/claimFpcRefuel.test.ts`: the password gate (wrong password rejected, second configure rejected), a portal deposit with the config secret claimed by a bare `NO_FROM` refuel whose fee comes out of the claim, and the `FpcRefuelService` discovering the deposit from L1 logs (filtering to the config secret's hash and skipping messages whose siloed consumption nullifier is already in the tree — admin funding bridges to the same address with one-off secrets and consumed skims both fall out here) and topping the FPC up end to end.

**Subscription-gated SIPA self-broadcast.** ClaimFPC has NO SIPA code: the vendored
`SIPABroadcaster.broadcast_sipa` is itself a batch member matched by the policy's `ByAny` entry,
exactly like the token's `transfer` (a per-call policy commits it `ByAddress`, which is why
`resolveClaimFpcPerCallPins` fails a deploy whose oxide manifest lacks the SIPA surface).
The broadcaster's function is permissionless — no msg_sender gate, no authwit, no nullifier — so
the call needs no class witness and no signature; the FPC only pays. Eligibility is the dispatching
entrypoint's `SubscriptionNote`. Being a batch member is what lets a **first-ever broadcast ride
`subscribe_with_name_claim`**: one tx mints the fee subscription, initializes the account, and
publishes the deposit address, so the SIPA rail needs no standalone subscribe tx of its own (§3.8).
Later broadcasts ride `sponsor` as a one-call batch, spending one `SubscriptionNote` use — quota,
fee payment and phase handling all belong to the entrypoint, and the owner's PXE supplies the
subscription note via `additionalScopes: [fpc, user, …]`. Accepted loosenesses, both bounded by the
sender spending its own quota: nothing binds the `recipient` arg to a stealth key the sender holds
(a subscribed account can broadcast a junk note attributing an address to anyone — noise in the
recipient's discovery, not a drain), and nothing dedups re-broadcasts of the same resolution — two
identical `SIPANote`s land, `syncSipaDeposits` dedups by shared secret and the deposit store is
keyed by address, and the allowance is exactly what un-wedges a client whose publish landed but
whose cache stamp did not (it just re-broadcasts). `resweepable` is client-passed
(`SELF_BROADCAST_RESWEEPABLE`, sdk — a self-broadcast address that receives a second deposit stays
sweepable, as oxide's own CCIP resolutions do); the flag is one of the SIPA's six CREATE2 immutable
args, so every client predicts the address with the same value it broadcasts. Client-side:
`SipaSelfResolver`
(`packages/sdk/src/services/sipaSelfResolve.ts`) derives (day, nonce) → message secret → recipient
hash → recovery address from the user's stealth key and the resolver's registry pubkey (the ECDH is
bilinear, so the resolver derives the same secret from its own key and can sweep) — the stealth
ECDH helpers moved from front-core to sdk (`services/sipaStealth.ts`; front-core re-exports for its
existing consumers) — and the batch member is the single generic broadcast built by
`buildSipaBroadcast` (sdk `services/sipaIntents.ts`): the collapsed
`SIPABroadcaster.broadcast_sipa(recipient, shared_secret_salt, intent_hash_hi, intent_hash_lo, implementation, recovery_address, deposit_pool, deposit_fee_store, resweepable, intent_payload_bytes_len, intent_payload)`, where the opaque `intent_payload` is `packIntentPayload(encodeIntentPayload(intentData, proofs))` (`@oxide/oxide-lib/intent_payload.js` + `@oxide/l1-contracts`) — a deposit's is just its `recipientCommitment`, a registration adds the record and proofs. `broadcast_registration_sipa` is gone; registration is one more intent on the same call, the same pattern as every other sponsored call. **The web wallet's deposit
rail runs on this path, and the CCIP one is gone from it**
(`packages/web-wallet/src/features/deposit/sipaGateway.ts`): a Receive resolves nothing over HTTP —
it derives the address from the user's own stealth key and sponsors the broadcast, so the resolver
gateway leaves the browser's dependency set entirely and the CORS/proxy problem it posed
(`/svc/resolver`) goes with it. Everything downstream is untouched: the
minted note is a real `SIPANote` on the same broadcaster, so `setupSipaDiscovery` /
`syncSipaDeposits` / `claimSweptDeposit` do not know the difference. Resolver
SELECTION has to agree between the deploy and every client, so
`resolverSelectionPolicy` + `PREFERRED_RESOLVER_OWNER` live in sdk beside
`selectManifestResolverOperator`, where signup and discovery read one definition.
Client-side bookkeeping: each address is single-use, so a view derives its own and no two senders
share one; the cost is one subscription slot per view, bounded by the same
`max_daily_tx` as every other sponsored use. The only entry carried across views is a derivation
whose broadcast never landed — abandoning it would strand anything already sent to it, so the next
view finishes publishing it, whatever day it came from (`(day, nonce)` regenerate the derivation
exactly). Sandbox e2e
(`packages/sdk/test/fpc/claimFpcSipaBroadcast.test.ts`): ONE tx that subscribes, initializes the
account and broadcasts (asserting the note is discoverable, the account initialized, and the
allowance at `max_daily_tx - 1` — one tx, one use, not two), a second broadcast on `sponsor` taking
it to `- 2`, a re-broadcast of the same resolution landing a second identical note (downstream
dedup is front-core-unit-covered), a per-circuit gate profile, and the
full L1 loop — `SIPAFactory.predictSIPA`, fund the counterfactual address,
relayer-shaped deploy+sweep through `Pool.tippedDeposit` into the portal, then `store_deposit` from
the note's secret.

**Sensitivity:** the device cache holds the Grumpkin private key and the cert chain proof; both are
loaded from secure storage per-session.

### 2.3 Paylink — two flavors

A paylink lets a sender escrow tokens against an off-chain identity claim. Both flavors share a
pipeline:

1. **Sender** computes a flavor-specific commitment to the recipient identity.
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
   `{secret, initHash, txHash, paylinkType, amount, commitment?, email?, taggingPublicKey}` — rides
   inline in the URL fragment as plaintext CBOR
   (`packages/sdk/src/services/paylink/paylinkInlineCodec.ts`). The email flavor additionally
   carries the plaintext recipient email (`email?`, ≤ `EMAIL_LEN` bytes) as a claimer-side display
   hint — the claim sheet shows which account to sign in with; enforcement stays with the on-chain
   commitment. Anyone holding the link can read the email, which is acceptable because the link is
   already a bearer secret addressed to that recipient. Both of a paylink's secrets are derived from
   the creator's master secret and a `(day, n, flavor)` nonce
   (`packages/sdk/src/services/paylink/paylinkKeys.ts`), under separate frozen domain separators —
   creation requires that master secret (or bring-your-own `paylinkKeys`); there is no random-key
   fallback. `day` is days since the unix epoch at creation, `n` the first free slot that day for this flavor, probed against
   the chain and the local PXE (two devices racing the same slot revert on the duplicate
   initialization nullifier and retry). Flavor is mixed into the hash so a direct and an email paylink made on the same day never share a secret. Because the contract instance is initializerless,
   `initHash` is always zero and the escrow address is a pure function of the key material — which is
   what makes master-secret-only recovery possible (see Refunds). A link
   holder knows `secret` but not the master secret, so the tagging secret stays creator-only;
   `taggingPublicKey` is therefore always carried and is the _only_ public key the link holds — the recipient derives the
   other three master public keys (nullifier, incoming-viewing, outgoing-viewing) from `secret`,
   combines them with `taggingPublicKey` to reconstruct the address, and never learns the tagging
   secret. In v5 `PublicKeys` exposes only `ivpkM` as a raw point and keeps the other master keys as
   hashes, so the SDK caches the derived raw paylink master keys locally and answers PXE
   key-validation lookups by `pkMHash`. There is no server and no encryption: the link is a bearer
   secret, so an encryption layer protected nothing. The fragment is never sent to a host, keeping
   the payload out of request logs and `Referer` headers.
4. **Recipient** opens the link, decodes the fragment locally (no network call), and reconstructs
   the escrow contract address. Claimable balance, token, and claim window are read from the
   on-chain note.
5. Recipient calls `claim(...flavor_proof...)`. The contract verifies the flavor proof commits to
   the recipient's identity, nullifies the paylink note (marking it "claimed"), and transfers tokens
   to the recipient.

**Universal-link interception:** paylink hosts are `paylink.zk.money` (Ethereum + Aztec mainnet) and
`paylink.test.zk.money` (Sepolia + Aztec testnet), split into two paths — `/claim#<payload>` for
**payment links** (funds to collect) and `/request#<payload>` for **payment requests** (a bill to
pay). iOS treats these as universal links via the Associated Domains entitlement
(`applinks:paylink.zk.money`, `applinks:paylink.test.zk.money` in
`packages/mobile/wallet-mobile/ios/walletmobile/*.entitlements` + `app.json`), so tapping a paylink
opens the app when installed. The domains are served by `packages/paylink-web` — a static site on
Vercel whose current job is serving the `apple-app-site-association` file
(`.well-known/apple-app-site-association`, pinned to `Content-Type: application/json` via
`vercel.json`, scoped to the `/claim*` and `/request*` components) that binds the domains to app ID
`YL5MS3Z639.xyz.obsidion.mobile`. With the app uninstalled the browser falls back to that (currently
blank) page — `vercel.json` rewrites `/claim` and `/request` to `index.html` so the bare path (the
payload is fragment-only, never sent to the host) renders instead of 404ing; the paylink UI will
land in this package later. DNS CNAMEs to Vercel live in `iac/accounts/prod/dns.tf`. Before
redirecting, the page fires an identifier-free landing beacon to zkmoney-api `/events`
(`paylink_landing_view`): only the path (`/claim` vs `/request`) and a static page version — no
fragment, no id, no cookie, which is what makes it acceptable pre-consent. It ships via
keepalive fetch with `credentials: "omit"` (sendBeacon cannot promise cookie-freeness — its spec
pins credentials to include) and a text/plain body (a CORS-simple request — no preflight to race
the redirect — which is why zkmoney-api parses text/plain as JSON). Ingest requires
`x-metrics-key`, which a public static page cannot hold, so the beacon POSTs cross-origin to the
web wallet CDN's `/svc/usage` proxy (§3.8), which stamps the key server-side — the CORS-simple
shape is what lets the browser send that cross-origin POST without a preflight, and the beacon
never reads the response. Only the prod landing domain reports through the prod wallet origin,
with test/preview/localhost all landing in staging. The URL fragment never leaves the client on
any code path; only the client-side redirect carries it.

**WebAuthn RP domain (`auth.zk.money`):** passkey credentials are a separate association from
paylink universal links, so they live on their own host. `auth.zk.money` is the WebAuthn Relying
Party — `PASSKEY_RP_ID` in `packages/mobile/wallet-mobile/src/platform/passkey/rp.ts`, mirrored by
the `webcredentials:auth.zk.money` entitlement (both `*.entitlements` + `app.json`). It is served by
`packages/auth-web`, a second static Vercel site (kept separate from paylink-web so the RP files are
not co-served on paylink domains) whose `.well-known/apple-app-site-association` names the app as a
`webcredentials` app, and whose `.well-known/webauthn` related-origins file grants other origins
(currently `recovery.zk.money`) the right to use this RP. The RP cutover from the prior
`obsidion.xyz` binding invalidates existing passkeys; the synced passkey identity map
(`PasskeyIdentityMapStore`) handles this via a schema-version bump (`IDENTITY_MAP_VERSION` 1 → 2) —
a pre-cutover document is dropped on read and each entry is now tagged with the RP it was registered
under, so obsidion.xyz-era credentials never resolve and the user re-registers under
`auth.zk.money`. Deploy order is load-bearing: `auth.zk.money` must serve its AASA and Apple's CDN
must cache it (~24h) before an app build carrying the flipped RP ships, or passkey ceremonies fail.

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

| Flavor                    | Identity → commitment                                                                            | Claim proof                                                      | Registry contract?      |
| ------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | ----------------------- |
| **Email** (`sendToEmail`) | `poseidon2(31-byte little-endian packed email bytes)`, fixed 3-field domain for `EMAIL_LEN = 64` | Google/Apple zkJWT; packed `iss`/`sub`/`email`/`aud` commitments | Yes (`OidcKeyRegistry`) |
| Direct                    | 0                                                                                                | N/A                                                              | No                      |

**Direct paylink note sync:** `PaylinkService.sync_notes` wraps PaylinkDirect's `sync_note()`
`#[utility]` read — reconstructs the escrow contract in the PXE and runs `view_note` without
spending the note. Used on cold reconstruct paths (benchmark / claim prep) to discover the escrow
note before claim or refund. Returns a display-ready `PaylinkNoteView`: raw on-chain fields plus
`amount`, `claimableFrom`/`claimableUntil`, `validUntil` (ISO), `expiresAt`, and claim-window flags
(`isInGracePeriod`, `isClaimable`, `isExpired`, `status`).

**Escrow note discovery (cold claim):** the escrow owns two notes, and only one of them tags itself. The `PaylinkNote` carries a contract-side `with_sender(self.address)` in `deposit`, so any link holder finds it. The escrowed token note does not: the oxide token delivers balance notes with a bare `MessageDelivery::onchain_unconstrained()`, which takes the tx-level tag sender. PXE note discovery scans `getSenders() ∪ keyStore.getAccounts()`, and reconstructing a paylink installs it as a keystore account — so a claimer can derive tags for the escrow, for its own account, and for nothing else. Get that note's tag wrong and the claim reverts inside the token with "Balance too low" AFTER the `PaylinkNote` read has already passed.

The two create paths solve it differently, and the difference is forced:

- **Account-paid (`createPaylinkContract`)** dispatches with `sendMessagesAs = paylink`, so the note is tagged `(paylink → paylink)` and the reconstructed escrow is the sender. The same tx-level sender also flips the creator's change note to `(paylink → creator)`; its discovery then depends on the creator's paylink registration being live at the next balance sync (refund reconstructs the paylink first, so it is unaffected).
- **ClaimFPC-sponsored (`createSponsoredPaylink`)** cannot do that. Its tx also carries the refreshed ClaimFPC `SubscriptionNote`, and `patchKeyStore` installs paylink accounts in memory only — so after a reload an escrow-tagged `SubscriptionNote` is undiscoverable, `needsSubscription()` reads no note, and the wallet answers by replaying the one-per-account subscribe nullifier (`web-wallet/src/features/onboarding/accountSetup.ts`): every later sponsored tx dies on a nullifier collision. It therefore keeps `sendMessagesAs = user` and hands the escrow's tag to the link instead. `computeEscrowTagSecret` returns the `(creator ↔ escrow)` ECDH point — computed from the escrow's side, the side a link rebuilds — which rides the fragment as `escrowTagSecret`, and every claim path registers it via `registerEscrowTagSecret` as an `arbitrary-secret` tagging source. `AppTaggingSecret` silos and directs a registered point exactly as it does a sender-derived one, so the tags coincide; `test/paylink/direct/escrow-tag-secret.test.ts` proves it against the real token. The point is scoped to one ephemeral escrow and the link already authorizes spending it, so it leaks nothing the link did not. Cost: registering a source clears the contract-sync cache, so a claim pays one extra sweep.

Refund never needs the point — it is creator-only, and the creator's own account is the tag sender. Links minted before the field existed carry no point and stay claimable by their creator alone. Speed-up of a pending create would re-tag `(creator → paylink)` — currently UI-unreachable, so left as a guarded TODO rather than threaded through `PendingTxRecord`.

**Refunds:** the deposit calldata includes `from_claimable` and `until_claimable` timestamps. If the
recipient never claims, the depositor can claim back. Refund is depositor-only and rebuilds the
paylink key material from `secret` plus the **tagging secret**, so the reconstructed address matches
the deposit's and the spend carries the real master tagging secret key. A claimant instead
reconstructs the address from `secret` + the `taggingPublicKey` carried in the link and never needs
the tagging secret. Refund needs four inputs — `secret`, `initHash`, `txHash` and `taggingSecret` —
of which the share link carries the first three; the tagging secret never rides the link. It reaches
a refund by two routes: the stored paylink row (`PaylinkTransaction.taggingSecret`), or the
master-secret-only recovery scan (`PaylinkService.recoverPaylinks`), which needs no link and no
local state — derive the `(day, n, flavor)` key grid, compute each counterfactual address (zero
`initHash`, keys as the only variable input), probe its private initialization nullifier in the
public nullifier tree, and read the deposit `txHash` out of the hit block's tx effects. A depositor
therefore enumerates and refunds every paylink they ever created from the passkey alone.

**Email commitment migration:** zkJWT email claims now hash bounded strings by packing bytes into
31-byte little-endian field chunks and hashing the fixed max chunk count for each claim (`iss`: 2,
`sub`/`email`: 3, `aud`: 5). Bytes at or beyond the actual JWT claim length are ignored while
packing. This deliberately changes `pre_email_hash`, `sub_hash`, `email_hash`, `aud_hash`, and
`h_iss`, so old email paylinks, zkJWT proof caches, registry `sub_hash` mappings, and allowlist
entries must be reseeded rather than migrated in place.

**OIDC key registry (`OidcKeyRegistry`):** the email flavor's zkJWT proof is verified against an
on-chain registry of trusted Apple/Google JWKS. The zkJWT circuit emits the issuer hash `h_iss` (7th
public input, packed identically to the registry's `processIssuer`), and keys are scoped per issuer
behind a monotonic generation counter — validity is `jwks_allowlist[poseidon2(h_iss, gen, jwk_id)]`
at the issuer's current `gen`. Rotation is one atomic
`set_issuer_jwks(h_iss, [jwk_id; MAX_KEYS_PER_ISSUER=10], count)` call that bumps the generation and
rewrites the whole current set; invalidating an issuer is bumping the generation with no writes
(O(1)). The generation lives on-chain only and is never a proof input, so a routine re-sync that
re-lists the same keys keeps already-issued proofs valid. Two roles: a hot **operator** (the backend
JWK cron) rotates keys/auds; a cold **guardian** can invalidate issuers, pause claims, and rotate
the operator, but cannot write keys. `PaylinkEmail` binds the registry address + zkJWT `vkey_hash`
at deposit and reads them at claim. The claim-time check `assert_valid(h_iss, aud, jwk_id, iat)`
also gates token freshness — it asserts `now <= iat + IAT_ALLOWED_DELAY` (14 days) so a cached zkJWT
proof cannot claim indefinitely after the email is reassigned to a new owner. Freshness lives here,
folded into the single enqueued public view `claim` already makes, so `claim` pays no extra public
call to read the block timestamp; it runs after the aud/jwk asserts so those revert reasons surface
first. (The contract is `OidcKeyRegistry`; the `oidc-jwk-cron` worker maintains it — see §3.5.)

**Claim status model:** "claimed" is _not_ a stored bit. It's `nullifierExists(paylinkNullifier)` —
derived from the nullifier tree. This prevents double-claim trivially.

**No backend:** paylinks are fully serverless — the payload lives only in the link, nothing is
stored off-device. The decoder fails closed on malformed/oversized fragments (hard ≤512-byte cap
before CBOR decode). A leaked link is recoverable by the sender via the on-chain `refund_pre_claim`
/ `refund_post_claim` path.

**Payment requests (the paylink inverse).** A payment request is a _pull_: the requester asks to be
paid _X_ and someone else fulfils it by sending money to the requester. Nothing is escrowed and no
contract is deployed — a request is off-chain metadata plus a notification, resolved by reusing the
existing L2-send rail (`usePaymentFlow` → `resolveTagViaRegistry` → `TokenService.sendToken`). Two
paths share that fulfilment: a **contact** request (announced to a saved contact) and a **shareable
link** (`…/request#<fragment>`, openable by any app user). Both are threaded by a `requestId` join
key so a fulfilment matches its request across devices. Delivery uses two codecs. Contact requests +
their fulfilled/declined signals ride a custom XMTP content type
**`obsidion.xyz/payment-request:1.0`** (`packages/sdk/src/xmtp/AztecPaymentRequestCodec.ts`) — a
`kind`-discriminated `request` / `request-fulfilled` / `request-declined` union (JSON payload,
mirroring `aztec-send-transfer` / `connect-back`), with generic per-kind fallbacks to avoid leaking
request details to non-Obsidion clients. Link requests carry the request inline in the URL fragment
as integer-keyed CBOR (`packages/front-core/src/core/paymentRequest/requestInlineCodec.ts`) — same
fail-closed ≤512-byte posture as the paylink codec, with the amount as a 16-byte u128; expiry is
checked **soft at the UI**, never in decode. The encoder emits **wire format v3** (v1/v2 remain decode-only): the `requestId` is a 254-bit BN254 field carried as 32 raw bytes (minted via
`Fr.random()`, hex-stringified in stores and XMTP signals — sized to ride a future transfer-log
`reference` field so a payment can one day link back to its request on-chain), the requested token
is identified by its required L2 `tokenAddress` (the env tuple's one L1↔L2 pair makes the L1
counterpart derivable; this is also what fulfilment verification compares), an optional
`requesterAddress` lets the payer pin the recipient against tag re-registration, and an optional 20-byte `sipaAddress` is the requester's self-broadcast L1 SIPA so an accountless payer can paint the deposit QR from the fragment. Web mint derives a fresh SIPA, sponsors `broadcast_sipa`, and **does not persist or reveal the URL until `sendTx` returns** — the link is a bearer document that leaves the device, unlike Receive which can publish in the background. Mobile mint still emits v3 without `sipaAddress` (no on-device self-broadcast rail yet). A packet with an embedded SIPA fulfils from L1 by transferring to that address (the relayer already watches published SIPAs with no listen timeout); packets without one still CCIP-resolve a fresh SIPA from the embedded tag at consume time. The SIPA is the L1 payee: a later tag re-registration is a warning on the accountless surface, not a gate.
**Payer-side v3 enforcement** is uniform across mobile and web: the packet's `networkId` compares against the live **rollup address** (never the `aztec-<network>` label the XMTP signals use), a present `tokenAddress` must equal the wallet's oxide token (mobile: the oxide tuple's `l2Token` via `loadOxideManifestTuple` in the link-open gate; web: `tuple.l2Token` in `validateRequestPacket`), and a present `requesterAddress` is pinned at the send-time tag resolution — the one place funds are aimed (mobile: `usePaymentFlow`'s `expectedRecipientRef` right after `resolveResult.l2Address`; web: `sendToContact`'s `expectedL2Address` arg) — with a mismatch aborting the send. v1/v2 links (no addresses) are tolerated in with-account flows and rejected on the accountless web surface, where the token pairing would be unverifiable. Declines stay unpinned — a declined signal to a re-registered tag moves no funds. The orchestration lives in front-core
(`RequestBroadcaster.announce/signalFulfilled/signalDeclined`, `RequestReceiver` over an injected
`RequestStoreWrites` port); the shared `XmtpInboxReceiverDriver`
(`packages/front-core/src/xmtp/inboxDriver.ts`, consuming the platform XMTP client behind the

`XmtpClientManagerLike` port in `xmtp/types.ts`) dispatches inbound `payment-request` messages to
the receiver, and `RequestDelivery.announce` (a no-op stub in `requestStorage.ts`) is reassigned at
bootstrap to the real `RequestBroadcaster` seam. The payer's accept surface is the **RequestPay
review sheet** (`NativeRequestPayView` on `PaymentLandingScreen`), opened for both a fixed-amount
link (`?openRequest`) and a stored incoming request (`?openRequestId`, from the Home card / pending
/ activity rows); its Send drives `usePaymentFlow` (arming the confirm gate on open, re-arming if a
proving cancel returns to review), and its Decline flips the stored row via `useDeclineRequest` (or,
for a link with no local row, resolves the requester and signals directly) before showing the
declined step. When a fulfilling send confirms, the payer signals `request-fulfilled` back; on the
requester's side that signal is **binding- and verification-gated, never trusted alone**. Sender
binding (`RequestTagBindingResolver`, wired on web via `verifyTag` and on mobile via
`resolveTagViaRegistry`): the DM peer must own the Registry's published XMTP binding for the tag it
claims — the wire `requesterTag` on an announce, the stored row's `contactTag` on a flip — with a
mismatch skipped and a resolver transport failure deferred. Fulfilment verification
(a `TransactionStorage.findByTxHash` lookup + the store's `findById`/`recordFulfillmentClaim`): the
receiver looks the cited tx hash up among verified `action:"receive"` rows (written only after the
transfer verifier proved the on-chain `TransferEvent`) and flips the row `pending → fulfilled` (chat bubble →
Received) only when the verified transfer's token + amount satisfy the request; if the transfer
hasn't verified yet, the signal merely records the claimed hash on the still-pending row and
`requestFulfillmentReconciler` (`packages/front-core/src/xmtp/requestFulfillmentReconciler.ts`,
subscribed to `globalEventEmitter.incomingTransfer`, which fires from both the driver and the
pending-hint-poller ingest paths) completes the join when it lands. A claimed SIPA deposit is the L1 twin: `sipaRequestFulfillment` (`packages/front-core/src/core/paymentRequest/sipaRequestFulfillment.ts`) matches `SIPADepositStore` records to outgoing rows by mint-time `sipaAddress` (net ≥ requested; any-amount on first claim) and completes the same `applyStatus(fulfilled)` join — web arms it from `useSipaDeposits`, independent of XMTP. Mint already published that SIPA, so note discovery (`broadcast`) is not payment. Packets without `sipaAddress` (mobile mint / CCIP consume-time resolve) still have no L1 join. Verification also lets an
unbindable link row (`contactTag: ""`) accept fulfilment from any peer — the on-chain check
replaces the binding there — and only ever applies to `direction:"outgoing"` rows (the payer flips
their own incoming row locally). A decline signals `request-declined` (→ Declined); declines have
no on-chain backstop, so they stay strictly binding-gated. The confirming send also **auto-adds the requester as a contact**
(`PaymentLandingScreen` stages `packet.requesterTag` when the link is armed, and on send
confirmation resolves it via `resolveTagViaRegistry` + writes it to `ContactStorage`, mirroring the
QR-scan handoff add) — the requester tag always rides in the request packet, so a request link's
sender is always known. The escrow `/claim#` link carries no creator tag, so a claim has no sender
to auto-add. **Single-fulfilment:** the first _verified_ fulfilment for a link's `requestId` closes
the one row under a monotonic status guard; later payers still transfer on-chain but aren't linked
to the closed request. "Any amount" links store amount 0 and fulfil on the first payment. No backend
and no new contract. (Out of scope for now: a no-app web landing page, and multi/donation links.)

**Funnel analytics — the privacy transform.** L2 hides paylink activity by design, so drop-off and unclaimed aging are only measurable if the app reports them; the transform below is what keeps that reporting from becoming the leak the protocol avoids. The web wallet emits four consent-gated events — `created` from the creator's device, `link_opened` from any link holder's device when the link first shows — the `/link#…` page, or the Home claim prompt that `/link` hands a signed-in visitor to (the claim-funnel top, so an opened-but-never-claimed link is measurable), `claimed` from the claimant's, `refunded` from the creator's again when a recovery returns the escrow — to zkmoney-api's `/paylink-events`, carrying only a stage, a flavor, an amount **range**, an app version, and a join key. Exact amounts, precise timestamps, addresses, tags, and every raw link value (`secret`, the tagging public key, the URL/fragment) stay on the device — only the hash derived from the tagging key crosses the wire; failures reuse the closed `FailureCode` enum, never error text. Emission sits outside each transaction's `try/catch` and swallows its own failures, so a funnel event can never fail a settled payment.

The join key is derived in two stages because no safe public paylink identifier exists: the link fragment is a bearer secret, and paylink contracts are initializerless, so there is no per-link on-chain value both parties share — the value they do share is the link's tagging public key, required in the inline payload and held by creator and claimant alike, but never published on-chain. The device sends `paylink_ph = SHA-256("zkm/paylink-analytics/v2\0" || rollup_address_bytes || tagging_public_key_bytes)` — the tagging key in the inline codec's 64-byte point encoding; no flavor byte, because flavor is already an input to the deterministic `(masterSecret, day, n, flavor)` key derivation, so a direct and an email link built the same day carry different tagging public keys and the hash separates them on its own (flavor stays a separate event column, for funnel segmentation); the rollup address (raw 20 bytes) because the same deterministic key material recurs across networks — and the service stores `paylink_pid = truncate(HMAC-SHA256(ANALYTICS_PEPPER, paylink_ph), 128 bits)`. Be honest about what each stage buys: the client hash keeps the raw key off the wire, and because the tagging key rides only the bearer fragment, the hash is computable only by link holders — a chain observer cannot reconstruct it. **The server-held pepper breaks the stored pid back to that hash**, so a link holder cannot join their link against exfiltrated rows either — which is why the route logs zod issue paths and pg error codes but never request bodies, and why access logging stays off for the distribution: a logged `paylink_ph` beside an IP and a precise arrival time would reconstruct exactly what the stored coarsening hides. Rotating the pepper is destructive rather than merely deferred — a link created under one pepper and claimed under the next yields two pids that never join, surfacing as a false expiry spike — so rotation needs a dual-pepper window at least as long as the 30-day claim window; the `pepper_version` column exists so that history partitions instead of corrupting.

**Tx timing analytics.** Alongside the funnel, the web wallet reports how long each transaction's lifecycle phases take. The sdk's benchmark registry correlates the two instrumentation legs of a tx by operation id — the TEE leg (the `enclave` phase, i.e. the oxide TEE signing span inside the staged-execution finalizer, captured by both the account-entrypoint and ClaimFPC-sponsored builders) and the prove leg (`sync`, `simulation`, `userWitgen`, `kernelWitgen`, `proving`, from `sendTx` post-submit) — and emits one sample per completed tx. The web wallet binds the sdk's capture flag to the live analytics consent gate (a runtime predicate override — the browser has no build-time env for the mobile benchmark flag): a user with analytics off runs no timing spans at all, and flipping consent in Settings takes effect on the next tx in either direction. Each sample is sunk as a `tx_timing` event on `/events` (emission re-checks the same consent gate): flow kind (`send` / `withdraw` / `paylink-create` / `paylink-claim`), status, rounded per-phase millisecond durations, and the count of notes the tx nullifies (`notes_used` — count only, never values or owners, captured from the TEE leg's collected effects so time-vs-note-count correlation falls out of the samples). No payment data, so it rides the ordinary device-id-keyed events table (§3.8 Usage analytics), deliberately not `/paylink-events`. Web flows mint the operation id at the call site (paylink create/claim, contact send); a flow that doesn't thread one contributes nothing.

**SIPA deposit funnel.** The web wallet also reports the Add-funds funnel as consent-gated events on `/events`: screen opened, address resolve started/succeeded/failed (with duration and whether the address came from the unpublished-derivation cache — the pre-warm hit signal), per-stage laps (the "broadcasting" lap is the sponsored `broadcast_sipa` prove-and-submit, the headline number), publish succeeded/failed (sponsored broadcast duration), the sender-side funding send (duration + amount range), and each sweep reaching balance-visible (discovery→claim duration). No event ever carries the deposit address, the tag, or an exact amount; failures reuse the closed `FailureCode` enum.

**Withdraw funnel.** The web wallet reports the withdraw flow as consent-gated events on `/events`: screen opened, confirmed, submitted (confirm→L2-mine duration + amount range — the sponsored send resolves only after the L2 receipt, so submit and mine coincide), then the L1 leg off the persisted withdrawal record's own timestamps: finalization-ready (confirm→ready duration) and finalized (the L1 wait, ready→release — the number users feel — plus total). The L1-leg reporter diffs record phases against a localStorage reported-map keyed by the withdrawal's random local id, so an L1 wait that outlives the tab still reports once on the next mount and never twice. No event carries the recipient, an exact amount, or any tx hash.

**Contact-send event.** The web wallet reports each settled contact transfer as a consent-gated `send_submitted` event on `/events`: confirm→mine duration and the amount range. Failures emit the closed-enum `action_failed`. Never the tag, recipient, or exact amount; the per-phase proving breakdown rides the tx timing pipeline.


Ingest is append-only with no unique constraint, because `paylink_ph` is derivable by anyone holding the link fragment and an idempotency key would hand any link recipient a way to pre-insert a fabricated row that permanently displaces the genuine one. Duplicates collapse at read time instead (`DISTINCT ON` the earliest row per pid+stage, so the reported bucket and hour always come from the same row). CHECK constraints pin the closed enums at the schema level, not just in the route's validator. The `zkmoney_reporting` group role is created master-side by `rds-bootstrap.sh` rather than by the migration, because the per-service login role that runs migrations has no `CREATEROLE` (a local postgres simply lacks the role and the migration warns instead of failing); analysts read the funnel by being granted into that group. `ts_hour` is `date_trunc('hour', now())` at insert and the only time column, so no precise timestamp ever exists to correlate against an L2 tx. Everything derived — time-to-claim buckets, expiry (created + 30 days with no claim or refund sibling), open→claim conversion (`paylink_open_to_claim_weekly`, joining first-open to a claim not in an earlier hour per pid — hour resolution, so a same-hour claim counts as after, matching the time-to-claim view's `same_hour` semantics; both counts publish as unconditional k=5 floors — multiples of 5, true value in [v, v+4] — because exact counts would recombine with the exact claimed cells other granted views publish and reveal a sub-5 unclaimed complement by subtraction: certifying one against any exact claim count C needs floor ≥ C+1 and floor ≤ C at once, which the floor makes impossible, while the near-100% regime stays readable instead of going NULL), and k-anonymity — lives in the views: all aggregate by ISO week, all suppress groups under five distinct pids, and reporting reads through a role granted those views alone. `link_opened` is deliberately excluded from the generic per-stage funnel view: exact opened cells beside exact claimed cells would let the reporting role subtract a sub-k complement (6 opens next to 5 claims exposes the one non-claimer), so open→claim conversion is reserved for `paylink_open_to_claim_weekly`'s k=5 flooring. The full reporting layer — which PostHog dashboard panel or which view answers each ULT-719 measurable outcome — is mapped in `docs/analytics/dashboards.md`. Three residuals are measured rather than hidden: the fastest time-to-claim bucket is named `same_hour` because hour truncation gives ±1h resolution; an orphan-claims view counts claims whose creator never consented, since a two-device funnel multiplies two independent opt-in rates; and a conflicts view counts pid+stage pairs carrying contradictory amount buckets — the unauthenticated route means anyone who has seen a link can pre-insert a fabricated row the earliest-row dedup then prefers, an accepted risk for an internal funnel that this view makes visible instead of silent. Only the web wallet emits (`direct` and `email` flavors; the `zk` flavor stays schema-reserved), and `refunded` covers both of its creator-side recoveries — the expired-email reclaim and the direct cancel (§3.8) — so the expiry derivation's "no claim or refund sibling" condition is fed by real rows rather than reserved for a UI that did not exist.

**PostHog dual-write (server-side only).** With `POSTHOG_API_KEY` set, zkmoney-api forwards copies to PostHog as a data processor — Postgres stays authoritative, and "the repo takes no third-party trackers" stays true client-side because the forwarding happens entirely in the service (`packages/backend/zkmoney-api/src/posthog/`). Two forwarders with deliberately different strength. The **events passthrough** enqueues each `/events` row after its insert into an in-process buffer (`PosthogForwarder`, batched to `/batch/` with a 10s request timeout, one retry then drop, bounded queue) with `distinct_id` = the client analytics id; every capture disables person-profile processing and GeoIP, so PostHog holds no person profiles and attaches no GeoIP the ingest itself refused to store. Export is stricter than ingest: the Postgres table stays lenient, but only events on the `FORWARDED_EVENTS` allowlist leave for PostHog, and their payload crosses a positive per-key schema (`FORWARDED_PROPS`): every known prop is bound to its actual domain — booleans, rounded non-negative bounded integers for durations/counts, and closed enums for everything string-shaped (stages, flows, codes, action names, reasons, buckets, viewport, paths), so no open string channel exists — while envelope fields are validated as a real UUID (`distinct_id`, else "anonymous"), a closed platform set, and an `app_version` checked against an exact server-owned allowlist of declared client versions (`FORWARDED_APP_VERSIONS`) — the baked 40-hex commit SHA deliberately drops, since shape rules can't tell a SHA from an unprefixed address and even truncated pass-throughs form a chunked-exfiltration channel; deploy identity for SHAs lives in Postgres only. An address, tag, fragment, forged id, or free-text blob POSTed by a buggy or hostile client lands only in the store we control. Fire-and-forget end to end: a PostHog outage can never fail or slow the insert. The **paylink degraded copy** never exports raw `paylink_events` rows — that would bypass the k=5 read-time gate. An hourly job — single-owner across API replicas via a Postgres advisory xact lock, walking the `posthog_paylink_cursor` table as a contiguous id prefix that stops at the first row still inside the delay (so id/timestamp skew under concurrent inserts delays a row, never skips it), draining up to 10k rows per run (the forwarder's queue cap, so a run can never enqueue copies the buffer would drop) with shutdown settling the in-flight run before the final flush — ships rows at least 24h old as `paylink_funnel` events whose `distinct_id` is a second HMAC of the stored pid under `POSTHOG_PAYLINK_PEPPER` (so PostHog's ids join to nothing in Postgres), whose timestamps are day-truncated on top of the stored hour truncation, and whose time-to-claim crosses only as server-computed buckets (`<1h` / `<1d` / `<1w` / `>=1w`; negative deltas as `out_of_order`, orphan claims with no bucket). Unsetting `POSTHOG_API_KEY` turns all forwarding off without errors (the dev/sandbox default); a set key with no paylink pepper forwards wallet events but keeps the paylink copy off — deployed tiers avoid that half-armed state by design: the secrets manifest (`iac/secrets/manifest.json`) generates `POSTHOG_PAYLINK_PEPPER` at seed time even while forwarding is off, so the API key (the manifest's one optional operator-supplied PostHog value) is the only thing an operator adds to arm the full dual-write. The host defaults to PostHog US Cloud (`https://us.i.posthog.com`); `POSTHOG_HOST` overrides. The k=5 weekly views remain the gated precision path for paylink numbers. The dashboards reading these copies are code too: `packages/backend/zkmoney-api/src/posthog/seedSpec.ts` declares every panel in `docs/analytics/dashboards.md` (and its campaign companion) as PostHog query-API insight definitions, and `pnpm posthog:seed` upserts them into the shared project by exact name — idempotent (`--dry` previews, `--prune` soft-deletes seeded insights that left the spec; UI edits to seeded panels are overwritten on the next run, and wallet panels are real per-device funnels while campaign panels are HogQL count ratios, since pings and forwarded facts deliberately share one distinct_id). It is operator tooling, not part of the service: it authenticates with a personal API key (`POSTHOG_PERSONAL_API_KEY` + `POSTHOG_PROJECT_ID`, and `POSTHOG_API_HOST` defaulting to the private API `https://us.posthog.com` — deliberately a separate variable from the ingest `POSTHOG_HOST`).

### 2.4 L1↔L2 token bridge

CEX-style deposits: the user transfers tokens to an L1 address; everything else is automated. The
live flow is SIPA (§3.4.4); the retired CREATE2 stealth flow is described below for reference.

> **Transitional (lazy-deposit migration):** the relayer-side L2 claim is retired — upstream removed
> the explicit `OxideToken.claim` entrypoint in favor of **wallet-side lazy spending**: the SDK records
> an L1 deposit as a `Deposit` (via `store_deposit`) and absorbs it on the
> recipient's first transfer/withdraw. The relayer sweep/claim flow described below fails closed
> pending its Track 2 (SIPA) replacement.

> **Removed from this branch.** The Obsidion-side CREATE2 stealth deposit infrastructure — the
> ens-gateway and bridge-relayer packages, and the client stealth stack — is deleted; SIPA (§3.4.4)
> is the only deposit flow. (The withdrawal feature, also removed with that decommission, has since
> been **revived on oxide's own relayer** — see §2.4.2.) The sections below describe the retired
> deposit architecture for reference; the DEPLOYED gateway/relayer instances keep serving
> legacy-branch builds and their infrastructure is owner-scoped.

#### 2.4.1 CREATE2 stealth deposit + ENS resolution

For maximum L1 privacy: each ENS lookup of `alice.zk.money` resolves to a _fresh_ L1 stealth deposit
address. Same recipient on L2, unlinkable on L1.

The retired `ens-gateway` implemented ENSIP-10 wildcard + EIP-3668 CCIP-Read on a Sepolia resolver
(`ObsidionStealthResolver`):

```
client (viem) → ENS Registry: resolver(namehash("zk.obsidion.test"))
client → Resolver: resolve(dnsEncode("alice.zk..."), callData)
  ↳ revert OffchainLookup(gatewayURL, callData)
client → Gateway: GET /ccip/{sender}/{data}
gateway:
  1. decode → ("alice", inner)
  2. look up alice in UserStore (Postgres)
  3. StealthAddressService.generate(spendingPubKey, l2Address, "alice", viewingKeyNodeXpriv)
     ├── nonce = next sequential for user
     ├── ephemeralKey = derive at path m/.../0'/{nonce}'
     ├── sharedSecret = ECDH(ephemeralPriv, spendingPub)
     ├── stealthTag = sha256ToField(sharedSecret || l2Address)
     ├── recipientHash = sha256ToField(DOMAIN || chain || portal || stealthTag || nonce)
     ├── refundAddr = derive at path m/.../1'/{nonce}'
     └── salt + CREATE2 → depositAddress
  4. sig = sign(resolver || callData || depositAddress || expires) with gateway key
client → Resolver.resolveWithProof(response, extraData)
  ├── recover signer, assert == gateway signer, assert !expired
  └── return abi.encode(depositAddress)
```

`SweepPoller` (background loop in the gateway) polls each persisted stealth deposit address; on
funding, POSTs to bridge-relayer `/sweep-stealth`. Relayer calls
`StealthDepositFactory.deploy(salt, recipientHash, refundAddr, token, portal)`; the constructor
checks the balance and immediately calls the oxide `OxidePortal.deposit(recipientHash, amount)` (via
`IOxidePortal`) — a single L1 tx deploys, sweeps, and bridges.

On L2 the relayer claims via
`bridge.claim_private_stealth_direct(token, portal, ..., recipientHash, stealthTag, nonce, leafIndex)`.
The Noir contract recomputes `stealthTag` from the user's published viewing parameters, asserts it
matches, then mints.

**Registration.** Alice POSTs
`{username, spendingPublicKey, l2Address, viewingKeyNodeXpriv, signature}` to `/register-tag`.
Gateway:

1. ENSIP-normalizes the username.
2. Validates secp256k1 point + HDKey xpriv.
3. Recomputes `messageHash = sha256("OBSIDION_ENS_REGISTER:" || ...)` and verifies the ECDSA
   signature against `spendingPublicKey`.
4. Persists in `PgUserStore`.

**Gateway is honest-but-curious.** It holds the viewing key node, the spending public key, and the
L2 address. It can correlate every stealth address back to the user — but it cannot move funds. If
gateway integrity matters more than liveness for a given user, the user can rotate to a different
gateway or increment the derivation index manually.

#### 2.4.2 Withdrawals

**Withdraw to L1 is live, finalized by OXIDE's hosted relayer.** The user burns their private L2
balance; oxide's own relayer — the same process that sweeps SIPA deposits — finalizes the exit on L1
through the Atlatl **Pool**. The wallet operates no production relayer for this: finalization is
oxide-hosted infrastructure the wallet only observes. Every withdrawal now offers a **flat processor
tip** of `WITHDRAW_PROCESSOR_TIP` (`@obsidion/core/constants`; 0.1 token, the 18-dec asset of §2.4),
at oxide's request; the prover tip stays zero. The tip is not additional spend — the L1 portal
deducts it from the withdrawn amount, so the recipient lands `amount - tip`, and
`OxideToken.withdraw` asserts `processor_tip + prover_tip <= amount`, which makes a withdrawal below
the tip revert. The deduction is surfaced where a withdrawal is reviewed rather than where it is
entered: web's `WithdrawalDetailModal` heroes the mined burn and accounts for where it goes in two
rows, Withdrawal fee / Recipient receives, off a `processorTip` the submit path stamps on the record beside `rawAmount`, so
a record written by a path that does not record it carries no breakdown at all rather than a guessed
one. The withdraw entry screen still quotes the gross, and gating sub-tip amounts before dispatch is
still a tracked follow-up. The sandbox keeps a local runner for parity (§5.6); its
`--allow-unprofitable` / unfunded-**SubsidyManager** posture is a sandbox-economics convenience, not
the production trust model.

**The burn.** `TokenService.exitToL1Private` burns the balance on L2 and emits a public
per-withdrawal log carrying
`{l1Recipient, amount, processorTip=WITHDRAW_PROCESSOR_TIP, proverTip=0, randomness, signature}`. The token's `withdraw`
is `#[authorize_once("from", "authwit_nonce")]` (oxide's delegated-operations model): a self-call
(account entrypoint, `msg_sender == from`) passes `authwit_nonce = 0`, and any other caller consumes
`from`'s authwit over the fresh-nonce'd call.

**The sponsored burn (web).** The web wallet has no fee service, so its exit rides the ClaimFPC
rail: `TokenService.exitToL1PrivateSponsored` wraps the SAME withdraw operation in a `NO_FROM` FPC
batch — `[authorize_intents, withdraw, publish_da]`, inside the FPC's 4-call budget — with the user
authorizing `{caller: FPC, action: withdraw}` as an intent (one passkey signature; the fresh
`authwit_nonce` keeps repeat identical withdrawals from colliding on the authwit nullifier).
`withdraw` dispatches under the policy's `ByAny` entry (§2.2.3), so it needed no FPC-side
enablement. The published log and everything downstream are identical
to the self-paid path.

**Finalization (headless relayer).** The relayer's withdrawals mode
(`OxideTippedWithdrawalProcessor`) discovers published withdrawals, batches them, and submits
`Pool.processWithdrawals*`, which calls `OxidePortal.withdraw` per entry — releasing tokens to the
recipient. Reward is `processorTip + subsidy`; oxide's hosted relayer covers finalization under its
own economics (the withdrawal-fee arrangement above). `Pool.processWithdrawals*` is
**permissionless**: any third party — including the sandbox's local runner, which runs under
`--allow-unprofitable` with its EOA eating the gas rather than pricing off the tip — may finalize a
published withdrawal, and the recipient is made whole regardless of who processes.

**Client tracking is on-chain watching, not an HTTP job API** — the relayer is headless (no status
endpoint). `WithdrawalTrackingService` (front-core) drives each record by reading chain, through
phases `submitting → l2_mined → awaiting_proven → finalizing_l1 → done`. `submitting` is pre-mine
and owned by the submitting front end (mobile's `useWithdrawFlow` hook, web's `withdrawGateway`);
once the burn is mined the submitter arms the tracker. Each tick lazily derives the record's
**`withdrawalId = sha256(burnTxHash ‖ computeWithdrawMessageHash(portalContext, withdrawal))`** — a
byte concat binding `l1Portal`/`l2Portal`/`rollupVersion`/`l1ChainId`; the burn's tx effect can lag
mining, so a not-yet-indexed effect is retryable, never a failure — advances on a
proven-or-finalized L2 receipt, then polls the authoritative
**`OxidePortal.$isWithdrawalSpent(withdrawalId)`** until true, at which point it stamps `done` and
best-effort resolves the L1 release tx (matched via the `WithdrawFromAztec` log + Pool calldata) for
an explorer link. The L1 contract read lives in an sdk `WithdrawalFinalizationReader` constructed at
boot (mobile `WithdrawalTrackingBoot`, web `ensureWithdrawalTracker`) and injected into the
front-core tracker, so front-core originates no contract call (node RPC only). The tuple →
portal-context mapping both boots share is `resolveWithdrawalWiring` (front-core, unit-pinned —
`l2Portal = tuple.l2Token`, NOT `tuple.portal`). The withdrawal record rides the same
`RecordStorage`-backed store + `BridgeActivityFeed` projection as SIPA deposits (§3.3).

**Failure vs delay.** A mined burn is irreversibly finalizable, so a stall (relayer down, dry
reserve, gas spike, discovery-cursor miss) is not a failure. Terminal `failed` is reachable ONLY
from a pre-mine local error (validation / signing / burn throw); every post-mine stall surfaces as a
derived, non-terminal **`delayed`** presentation ("taking longer than usual", offering a "Check
again" re-poll — never a false-failure notification). This makes the path **trustless in liveness**:
because finalization is driven by the public burn log against a permissionless Pool, the withdrawal
completes whenever ANY processor runs — ours or a third party's — and the client only observes it.
Liveness also has a user-driven exit, not only a theoretical one: a `finalizing_l1` record that has
been `delayed` past the threshold offers **self-finalize**, which submits the same
`Pool.processWithdrawals` call a processor would, carrying the user's own burn as its single entry.
The sdk's `buildWithdrawFinalizationCall` re-derives everything from the burn tx hash alone —
published-withdrawal log → outbox membership witness → burn-checkpoint archive → TEE finalization
signature — and returns `{to: pool, data}` for the user to submit from their own EOA. The entry is
built exactly as the relayer builds each of its own (atlatl's `toWithdrawalRequest` over
`buildProcessWithdrawalRequest`): the portal's `withdraw` calldata as `processData`, plus the
`RewardContext` the Pool cross-checks field-for-field against what the portal returns
(`_assertContextsMatch`). **The Pool is the only route**, for tipped and zero-tip burns alike:
`OxidePortal.processWithdrawal` requires `msg.sender == POOL`, and the portal's direct `withdraw`
entrypoint admits a non-Pool caller only at `processorTip == 0` (`_enforceDirectCallRule`), which
no burn satisfies since the flat tip landed. Routing through the Pool also pays the burn's own
`processorTip` **back to the submitting wallet** — `_settleTo` releases the tip to `msg.sender` —
so a user finalizing their own withdrawal recovers the 0.1 they set aside for a processor. The
withdrawal `SubsidyManager` is a required `processWithdrawals` argument (the Pool rejects the zero
address) and is sourced from the manifest tuple's `withdrawalSubsidyManager`, NOT the deposit-flow
`subsidyManager`; an unfunded one is harmless, since it quotes `min(balanceOf(this), …)` and
therefore quotes zero. Three honest refusals are classified: already released
(`$isWithdrawalSpent`), no covering proof yet (no outbox witness), and enclave unreachable
(`EnclaveUnavailable`). The submitted tx is recorded as `WithdrawalRecord.finalizeTxHash` WITHOUT
advancing the phase — only the tracker's own `isSpent` pass writes `done`. **A lost race skips, it
does not revert:** the Pool `try`/`catch`es each entry, so a relayer that got there first leaves the
user's transaction succeeding having moved nothing (gas spent, no tip earned, the funds already with
the recipient). Both the code and the sheet's copy say that rather than promising a harmless
failure. Nobody can redirect the funds either way: the recipient was fixed by the burn.

**Phase ladder in the UI.** The phases are user-visible on both clients, off one front-core table (`WITHDRAWAL_STEPS` + `withdrawalStepIndex`, `core/services/bridge/withdrawalSteps.ts`) so the rung labels and the phase that advances them can't drift apart. Mobile renders it as the tx-detail step list (`platform/bridge/txDetail.ts`); web renders it in `WithdrawalDetailModal` — opened from the activity row, held by `localId` so the ladder keeps advancing while the sheet is open — over the shared `StageProgress` list, with the derived `delayed` line and its "Check again" re-poll beneath. The ladder shows only while the record is in flight; terminal rows drop it for the burn / release transaction rows. `failed` has no rung of its own and parks inside the ladder — the record keeps no marker of how far it got.

_Retired bespoke path (pre-revival, for reference): the withdrawal was symmetric to deposits but in
reverse, gated by a `_teeSignature` seam on the L1 portal (passed as `"0x"`, so a future TEE
attestation could co-sign); the L2 bridge burned and emitted an L2→L1 message, and the L1 portal
accepted the message + empty signature and released. The oxide-hosted relayer + Atlatl Pool path
above replaces it._

### 2.5 Tag resolution (L2 path)

The legacy ens-gateway also ran a flat "tag → L2 address" API. **This branch's wallet no longer
calls any of it, the package is deleted from this tree, and the staging deployment has now been
decommissioned**: in-app send resolution reads the oxide Registry (§3.3), the onboarding
availability probe reads `userByNameHash` the same way, onboarding registration is the blocking a1
`userSignup` (§3.4.3) — this describes the mobile client's own flow, unchanged here; account-service's
half of it (the paymaster/bundler that sponsored `userSignup`) is REMOVED as of
`docs/proposals/registration-fee.md` (§3.5), and the client is repointed at the new deposit-triggered
flow by a later, separate change (registration-fee-plan.md Track D) — tag rename is disabled in the
app (the Registry has `updateUserNameHash` but nothing here ever sponsored it — no gasless rename
exists), and own-tag recovery is local-only: profile store + the synced Keychain
identity map, plus a profile re-enter/verify affordance for the tag-less state (type the remembered
tag → Registry-resolve → confirm it maps to the own address → restore persistence). The Registry
stores only the one-way nameHash, so reverse address→tag resolution is impossible and a _forgotten_
tag string is unrecoverable by design (the on-chain record and funds are unaffected). The table
documents the legacy surface for reference:

| Route                                           | Purpose                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| `POST /register-tag`                            | Bind a tag to an L2 address (same flow as ENS registration above). |
| `GET /lookup/:tag`                              | Availability check.                                                |
| `GET /resolve-l2/:tag`                          | Tag → L2 address.                                                  |
| `PUT /update-tag`                               | Rename.                                                            |
| `GET /resolve-owner/:tag`, `/resolve-xmtp/:tag` | Variants used by XMTP and L1-owner UIs.                            |

This path is _not_ private from the gateway operator — it directly maps `@alice` to a stable L2
address.

### 2.6 Trust model summary

| Operator                         | Honest-but-curious learns                        | If malicious, can                                                                       | Cannot                                                                                      |
| -------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| oxide resolver + relayer         | SIPA resolution requests, deposit cadence        | Censor / serve wrong SIPA address → user notices (no funds arrive); delay/censor sweeps | Move funds (`recipientHash` binding; funds are recoverable via the on-device recovery key). |
| email/OIDC registry              | Email proof events, allowed issuers/clients/keys | Censor JWK/AUD refresh → email paylinks become unclaimable                              | Forge JWTs (Google/Apple sign them).                                                        |
| account-service                  | Tag-claim requests (nameHash, keyId)             | Censor / refuse sponsorship → onboarding blocks                                         | Claim a different name than the user signed (EIP-712 `NameClaim` binds it); sign a browser claim for a name that isn't the session's verified X handle (`/domain/sign` recomputes the handle's nameHash and 403s a mismatch). |
| Pimlico (L1 paymaster + bundler) | Sponsored UserOps (sender, calldata, gas)        | Censor / refuse to sponsor or bundle → onboarding blocks                                | Redirect an op (the client keeps sender/nonce/callData and the account signs over them).    |
| ObsidionFPC operator (legacy deployments only) | FPC accounting                     | Pause sponsorship, rotate trusted roots/vkeys                                           | Forge UltraHonk proofs.                                                                     |
| Apple (App Attest root)          | Device attestations                              | Forge device identity (catastrophic)                                                    | Forge Schnorr backend sigs.                                                                 |

**Cryptographic invariant.** Every flow has at least one on-chain binding (nullifier, recipient
hash, contentHash, or note ownership) that prevents the relevant operator from redirecting funds —
even if it is fully adversarial within its API surface.

**XMTP binding is public and permanent.** An account's published XMTP binding (§3.3) emits an
on-chain `DataChanged` log filterable by the pinned key, so the `{xmtpAddress ↔ account}` edge is
enumerable and its history immutable — the current value is overwritable by an unsponsored
self-call, but the historical link is not erasable. This is marginal over the Registry, which
already publishes `{tag ↔ account ↔ L2}` publicly; it links the XMTP messaging pseudonym to that
already-public graph, trading the retired gateway's operator-gated directory for a public permanent
one. Publication is an owned tradeoff — the tag is discoverable by design and the wallet's privacy
guarantee is transaction-level, not handle-unlinkability — and the wallet auto-publishes each
account's binding in its onboarding batch (§3.4.3), accepting the public edge as the cost of
gateway-free discovery. The binding's signature (§3.3) means a reader can never be pointed at an
XMTP inbox the account does not control.

**Deployment-identity discipline.** The oxide manifest overlay (§3.2.1) rolls oxide-owned addresses
at runtime, while the vendored Noir/Solidity artifacts are pinned to one deployed cut for class-ID /
VK parity (§5.5). A deployment whose contract sources diverge from the pin would silently desync the
two; a deployment that merely sits on a different but **interface-identical** cut (same contract
sources → same class-IDs/VKs) does not — one pin serves every such deployment at once, so the pin
may legitimately lead a live deployment's `expectedGitSha`. The wallet surfaces true drift with a
**boot-time `gitSha` drift WARN**: when the active env profile pins an `expectedGitSha` (both the
`dev` and `staging` profiles pin the deploy sha), `OxideEnvRegistryClient` logs a loud, NON-BLOCKING
warning if the applied tuple's non-empty `gitSha` differs, telling the operator to re-pin before
trusting a smoke. The `expectedGitSha` tracks its own deployment's cut, not the `vendor/oxide` pin:
the two move independently — a contract-side reconcile bumps `vendor/oxide` (possibly onto a newer
interface-identical cut that other deployments share), while each profile sha advances only when ITS
deployment redeploys (§5.5) — so the WARN fires exactly when a deployment's live tuple leaves the
sha its profile still expects. The one case that inverts the signal is a sha pre-synced to an
imminent roll: the WARN then reports the live tuple trailing the expectation until the roll lands. It is observability only — the tuple still applies, and a profile
that leaves `expectedGitSha` unset is silent. The fund-protecting counterpart — snapshotting the
deposit-derivation inputs at generation and failing closed if the live tuple changes mid-flow —
travels with the deposit-path rewire (the deposit path currently fails closed pending its Track 2
replacement; §2.4), so there is no deposit-time identity gate today.

### 2.7 QR / link contact handshake (serverless, Mode 1)

Two users become mutual contacts (and can then pay each other) by one scanning the other's QR. The
handshake is **fully serverless and unencrypted by design**: there is no upload, no blob store, and
no party that can revoke a code. Alice's app builds a self-contained packet, encodes it inline into
the link fragment, and renders the QR offline; Bob's app reads it with no network call.

**Link.** `https://wallet.zk.money/connect#<base64url-cbor>` — the **web wallet's own origin**.
Unlike a paylink this does not go through `paylink-web`: that landing page exists to serve the AASA
so iOS can intercept `/claim` and `/request`, and to bounce a browser onward. The app has **no
connect deep-link handler**, so there is nothing to intercept and the bounce would only add a hop —
the web wallet is the sole surface that handles `/connect`, so the link points straight at it.

The origin is **the minting deploy's own**, not a build-time constant: a staging or PR-preview build
has to hand out links back to itself, and a preview host (`wallet-pr-<n>.<zone>`, §4) is not
knowable at build time. Web passes `mintableOrigin(location.origin, network)`, which keeps that
origin when a link built on it would survive `parseConnectLink` and otherwise falls back to
`walletBaseUrl(network)` (`wallet.zk.money` on mainnet, `wallet.staging.zk.money` elsewhere) — so a
localhost dev server or the desktop launcher's loopback can never mint a link the scanner rejects.
Mobile has no origin of its own and always takes `walletBaseUrl`.

The whole packet rides in the **hash fragment**, so it is never sent to any web server; the route
(`/connect`) distinguishes a handshake link from a bare `{tag}.zk.money` user link. The **host
carries no identity**: the sharer's tag is a packet field (`tag`, below), which is what the scanner
cross-checks against the registry (`verifyTag`) and what the added contact is keyed by. A
non-discoverable sharer simply omits the field; that packet carries its receivable target in
`stealthAddress`/`l2Address` instead, and skips the registry guard.

**Packet (codec in `@obsidion/front-core` — `handshakeInlineCodec.ts`).** CBOR with **integer map
keys** + raw byte strings, base64url'd. Fields: `version` (`{format}:{chain}`, split into pinned
`FORMAT_TO_CBOR`/`CHAIN_TO_CBOR` ints, independent of the `Network` enum order), `kind`
(`"handshake"` today; `payment-request`/`privacy` reserved), `xmtpHandle` (20B), `uuid` (UUID v4
string at the TypeScript/API boundary, encoded as 16B on the wire), optional `stealthAddress` (20B),
`l2Address` (32B), `time`, and `tag` (a CBOR text string, key 9 — appended last, so a tag-less
packet is byte-identical to the pre-tag format). Decode is **fail-closed**: bad base64url/CBOR, an
unknown format/chain/kind int, an unknown map key, a wrong byte length, a missing required field, a
malformed/zero address, or a `tag` outside the registry charset all collapse to one opaque reject — the codec is the single enforcement
point, so the mobile scan hook and the `xmtp-bot` mirror share the same guarantee. A committed
golden vector (`packages/front-core/test/handshake/fixtures/inline-golden-vector.json`) is read by
both the front-core codec test and the bot's mirror test to lock the wire format.

The `tag` field is validated against `normalizeTag`'s exported `TAG_REGEX` / `MAX_TAG_LENGTH` in
**both** directions and **rejects** rather than sanitizes — a homograph, an RTL override or a
leading hyphen fails the packet. This is the tag's only validator: downstream, `verifyTag` folds an
invalid tag into "unregistered" (`registryResolution.ts`), which would skip the registry
cross-check entirely and store a payment route under a look-alike name.

**Shared cores.** The link builder/parser and the scan/share orchestration are front-core modules
beside the codec (`core/handshake/` — `connectLink.ts`, `scanCore.ts`, `shareCore.ts`, platform-free
with injected deps); the platform hooks (`useQRHandshakeScan`/`useQRHandshakeShare`) wrap them with
React state, storage, XMTP, and navigation wiring. `scanCore` is split into `previewQRHandshake`
(decode → version gate → self-scan → registry cross-check; the self-scan predicate is injected per
platform) and `commitQRHandshake` (contact add + connect-back — fire-and-forget send when an XMTP
sender is wired, straight to the retry queue otherwise): mobile's `runQRHandshakeScan` composes both
in one shot, while the web's `previewConnect`/`confirmConnect` call the halves around the explicit
user confirmation. `buildHandshakeLink(baseUrl, packet)` takes the wallet origin explicitly, and
`mintQRHandshakeShare` takes it as a dep so each platform supplies its own; `parseConnectLink`
returns the packet token
and accepts any subdomain under `zk.money` but **reads no label** — the registrable domain is the
anti-spoof anchor and is never loosened, while identity lives in the packet, so there is no second
tag source to reconcile and a link an older build minted on the tag host still yields its packet.

**Flow.** (1) Alice mints: build packet → `encodeInline` → render QR, and record the `uuid` locally
in `IssuedConnectStorage` (the per-uuid ledger, `{ createdAt }`, pruned after 7 days). (2) Bob scans
→ `decodeInline` (offline) → if the packet carries a `tag`, cross-check it against the registry
(`verifyTag`) — a discoverable tag whose claimed address contradicts the registry is rejected as a
spoof; a tag-less packet has no such guard (lower-trust, accepted) → add Alice as a `qr-scan` contact
when an L2 address is known, or as a non-routable `pending-handshake` row keyed by her XMTP handle
when only XMTP is known → fire a connect-back over XMTP carrying the `uuid`. (3) Alice's
`ConnectBackReceiver` matches the `uuid` against her ledger, attempts to reverse-resolve Bob for
display — **inert since the ens-gateway cutover**: the client always resolves null (the tag↔XMTP
mapping lived in the gateway and has no on-chain source; the seam waits for the future
Aztec-address→inbox mapping) — so Bob lands as a `pending-handshake` row, and removes the `uuid`
(single-use). A later real-L2 add under the same tag/name upgrades the pending row. There is **no
blob to revoke**. Both platforms run this sharer-side receive path: mobile's driver mount and the web
wallet's leader-tab XMTP mount (§3.8) wire the same `ConnectBackReceiver` and flush the same
`PendingConnectBackStorage` outbox.

**Offline robustness.** A recipient being offline is handled by XMTP store-and-forward to their
mailbox. A _failed send_ (Bob offline at scan) is persisted to a `PendingConnectBackStorage` outbox
and resent on the next connectivity/foreground transition; resends are idempotent (Alice's match →
add → remove no-ops a duplicate).

**Trade-off (accepted).** Because the packet is inline, unencrypted, and unrevocable, a Mode-1 link
that includes `l2Address` **leaks Alice's L2 address permanently** to anyone who ever sees the QR —
the same posture as a public receive address. A link or connect-back that only yields an XMTP handle
is stored as `pending-handshake` and must not be used for payment routing until a real L2 address
arrives. The connect-back also carries no authenticated Bob identity, so a Mode-1 auto-added contact
is unverified and must not carry payment-trust semantics. Privacy-sensitive users are served by a
deferred **Mode 2** (interactive one-time claim, financial details revealed only after Alice's
consent) — not built yet.

**Transfer receive auto-add (temporary).** Verified XMTP payment receives still keep a development
auto-add path: after `TransferReceiver` forward-resolves the sender tag, verifies the transfer
event, and confirms `event.from === claims.sender`, the mobile `ContactsByL2.registerL2` adapter
best-effort writes
`{ name: tag, tag, address: event.from, addressKind: "aztec-l2", verified: true }` into
`ContactStorage` so first-time bot/test payments render with a tag instead of a raw L2 address.
Duplicate/name conflicts are swallowed by the receiver and the transaction falls back to raw-address
attribution. This is not the consented product flow; the QR/link handshake remains the deliberate
contact-add path.

---

## 3. Code Architecture

### 3.1 Six-layer model

The CLAUDE.md spells this out canonically; the short rule is:

```
core → contracts → sdk → front-core → wallet-mobile/src
                                   │    │
                                   │    └── platform/ (iOS-specific adapters)
                                   └── web-wallet/src
                                        └── platform/ (browser adapters)
backend/* depend on sdk and contracts; not on front-core or the app surfaces.
```

A new piece of code lands in the deepest layer that fits:

- Pure types/constants with no runtime → **core**.
- Touches `.nr` / artifact codegen / `ContractService` → **contracts**.
- Calls `contract.methods.X()` → **sdk** (note: node RPC alone is _not_ sdk).
- Persists state, talks HTTP, transforms data without contract calls → **front-core**.
- Imports `react-native`, `expo*`, JSI bindings, mounts SwiftUI → **wallet-mobile**.
- Browser-only (WebAuthn ceremonies, localStorage/OPFS, vite/DOM glue) → **web-wallet**; its
  `src/platform/` mirrors mobile's adapter pattern (storage adapter, auth service, contract-service
  storage) over the same front-core seams, and nothing imports from it.

`@obsidion/core` is the lever that lets backend services typecheck without first building Noir
artifacts. It has zero workspace deps and pulls `@aztec/*` through `peerDependencies` only. It also
carries the sandbox local-config schema (`LocalConfig`, `LOCAL_CONFIG_DEFAULTS`,
`CONFIG_STORAGE_KEY_PREFIX`, §3.3): the schema sits in core so future remote-config values
(endpoints, contract addresses) stay readable from sdk-layer code that cannot import front-core.

**Artifact loading is lazy and registration is guarded.** Contract artifacts are multi-MB JSON blobs, so `@obsidion/contracts` never loads them eagerly: `getHardcodedArtifact` and the standalone getters (`getSimulatedAlphaAccountArtifact`, `getSipaBroadcasterArtifact` — both async, promise-cached per process) dynamic-import a per-artifact WRAPPER module from `src/artifacts/lazy/`, and each wrapper holds the `import ... with { type: "json" }` STATIC import of its JSON. The indirection is load-bearing, not style: Node's ESM requires the attribute on JSON imports, but bundlers (Vite/rolldown) rewrite only plain dynamic imports — a dynamic import carrying attributes inside a prebuilt dist is left verbatim, so the browser fetches the raw relative path and 404s at runtime while every Node context (unit tests, sdk integration, backend) keeps passing against the filesystem. Never put import attributes on a dynamic import that a bundler must rewrite. Under Vite each wrapper becomes its own lazily-fetched chunk (the web entry chunk carries zero artifacts); under Metro the wrapper inlines but still parses on first use. The same discipline applies to the upstream `@aztec/noir-contracts.js` artifacts (`SponsoredFPC`, `FeeJuice` are dynamic-imported at their sdk call sites) On the registration side, `pxe.registerContractClass` recomputes the full contract class (artifact hash + per-function VK hashing, tens of ms) on every call before its dedup cache can hit, so `registerContractInPXE` checks the PXE for the instance's class id first and skips the class (or the whole call) when already registered; `ensureContractRegisteredInPXE` adds an instance-presence pre-check that also skips the node round-trip and the artifact load — the per-transaction FPC registrations (`registerSponsorFpc`, contact-send's sponsor rail, paylink escrow class) are no-ops after their first use. Callers register through these helpers or `ContractService.registerContractWithName`; direct `wallet.registerContract`/`pxe.registerContractClass` calls on hot paths re-pay the class recompute and are the anti-pattern.

### 3.2 SDK — direct contract callers

`packages/sdk/src/`:

| Class                                                   | Calls                                                                                                                                                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ObsidionAccount`, `ObsidionAccountContractManager`     | Account state orchestration.                                                                                                                                            |
| `ObsidionAccountEntrypoint` (`obsidion/alpha/account/`) | Builds `TxExecutionRequest`, signs via `authProvider.getSignature()`, drives `entrypoint_contract.methods.execute`. Supports `isSetup`, `cancellable`, intent variants. |
| `ProvenTx`, `proveTxWithProgress`                       | Wraps proving with `proving-progress` event emission.                                                                                                                   |
| `TokenService`                                          | `transfer`, mint, event extraction; the ClaimFPC-sponsored `sendTokenSponsored`; L2 bridge side (`exitToL1Private`/withdraw + the ClaimFPC-sponsored `exitToL1PrivateSponsored`, `deployBridge`). |
| `IntraRollupMigrationService`                           | Same-rollup oxide deployment roll (portal A→B): self-resolves the deployment-B SIPA (`SipaSelfResolver.resolveAddress` — the receive flow's derivation, `(day, nonce)` re-derivable), publishes it through the required injected `broadcastSipa` seam (production: ClaimFPC-sponsored `SIPABroadcaster.broadcast_sipa`), burns via `exitToL1Private` naming it as L1 recipient, then WAITS for oxide's relayer to finalize the withdrawal (escrow lands at the SIPA) and deploy+sweep it into portal B (Sweep-log detection — the clients' signal), waits for the Sweep-log deposit message, and claims via `claimSweptDeposit`. Escrow and sweep detection poll with `retryUntil` (`@aztec/foundation/retry`); the inbox wait is Aztec's `waitForL1ToL2MessageReady` (sandbox callers inject `waitForSandboxL1ToL2Message`). The service never signs an L1 transaction — its L1 client is a read-only `PublicClient`; an optional `finalizeWithdrawal` seam lets relayer-less tests stand in for the finalization (`withdrawPublished` + `LocalTeeSigner` live in the spec, not the service). Enter steps detect-or-skip, so a retry converges on the same claim; post-burn failures throw `IntraRollupMigrationError` carrying the re-derivable exit state and a `phase` in the shared bridge vocabulary (`WithdrawalPhase \| SIPADepositPhase`, both defined in `@obsidion/core/types` and re-exported by front-core's stores). Static `detectMigration` diffs the oxide env manifest against an injected cache to detect a roll, returning the retiring tuple until acknowledged; static `detectHistoricDeployments` fetches the manifest and returns `{current, historic}` from `versions.<v>.history[]` (no cache — history presence is a manifest fact, and every historic portal may still hold user funds; the historic tuples feed the web residual probe, §3.8). Distinct from `MigrationService` (rollup cutover): no freeze, live withdraw path. |
| `PaylinkService`                                        | Per-flavor `EmailPaylinkProcessor`, `DirectPaylinkProcessor`; `sync_notes` (direct) wraps PaylinkDirect `sync_note()` for PXE note discovery.                           |
| `ClientFeeService`                                      | Quotes + wires `AppAttestFeePaymentMethod` / `ZKAppAttestFeePaymentMethod`.                                                                                             |
| `OidcKeyRegistryService`                                | `OidcKeyRegistry` JWKS/aud checks — issuer-scoped `is_valid_jwk(h_iss, jwk_id)`, `is_aud_allowed` (pre-validate cached zkJWT proofs before reuse).                      |

`createNode(url, apiKey?)` (`sdk/src/node/`) is the monorepo's single node-client factory, so API-key threading lives in one place. A node fronted by an API gateway 403s unauthenticated JSON-RPC, so the key rides every request as `AZTEC_API_KEY_HEADER` (`x-api-key`, defined in `@obsidion/core/constants` — AWS API Gateway keys off exactly that name and answers any other with a `403` indistinguishable from sending no key), injected by wrapping the client's fetch; no key produces a plain client, which is what an open node wants. It sits in sdk rather than core or contracts because those two hold only *type* imports of `@aztec/*` — a runtime `@aztec/aztec.js/node` import there would resolve to the root workspace's v5 packages on mobile instead of the forks, since `pnpm.overrides` remaps `@obsidion/sdk` but not `@obsidion/core` / `@obsidion/contracts`. Node-side consumers (backend services, deploy scripts, the testnet suite) pass `AZTEC_NODE_API_KEY`, which `@obsidion/core/constants` snapshots from `process.env` at module load — correct only where the environment precedes process start, which is every shell- and CI-invoked path. A process that populates its own env later must read `process.env.AZTEC_NODE_API_KEY` at the point of use instead: `oidc-jwk-cron` and its `placeholder` boot do, because `loadSecretsIntoEnv` pulls the AWS bundle inside `main()`, long after the constant froze. The client bundles bake their own build-time value (§3.3, §3.4, §3.8). The frozen v4 band still builds its node client through `sdk-mobile-v4`'s re-exported `createAztecNodeClient` and carries no key — if that band's node moves behind a gateway it needs the same treatment plus an `@aztec/foundation` link dep on the v4 wrapper.

Every `waitForTx` call site (`ObsidionWallet.sendTx`, `ProvenTx.send`, `ServiceBase`) merges the wallet instance's `defaultWaitOpts` under caller opts. On the product `ObsidionWallet` that is `DEFAULT_WAIT_OPTS` (`utils/constants.ts`, `waitForStatus: PROPOSED`), so tx waits resolve as soon as the tx lands in a proposed L2 block instead of aztec.js' CHECKPOINTED default — PROPOSED is already an included tier for the wallet (front-core `INCLUDED_TIERS`), and the reorg monitor owns tier upgrades/rollbacks from there. `ObsidionWalletTest` and `ObsidionWalletBackend` override it to `{}` (CHECKPOINTED): sandbox integration tests and deploy tooling send their L1 writes from the same anvil account #0 the local-network sequencer publishes checkpoints from, and only checkpointed waits keep those writes out of the publisher's in-flight nonce window. Callers can still pass an explicit `waitForStatus` either way.

`registryUserResolver` (`readUserByNameHash`) is the forward tag-resolution read primitive: it
composes the Registry's `userByNameHash` (nameHash → account address) and `getUser` (account → User
struct) into the recipient's on-chain record, returning `null` only for an unregistered name (a
zero-address read) and letting any RPC/transport failure throw. front-core's `RegistryTagResolver`
(§3.3) wraps it; the resolved `sipaStealthPublicKey` is the recipient's secp256k1 SIPA deposit key
(`K1Point` x‖y), NOT the legacy Aztec `masterTaggingPublicKey`.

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

oxide publishes a hosted **env-registry manifest** per environment (`dev.json`, `staging.json`);
local sandbox uses the same schema via config-service's `/oxide/sandbox.json`. The current
schema is v3 (`shared.accountRegistry`, `current.depositSubsidyManager`); the wallet's validator
also accepts v2 (`shared.registry`, `current.subsidyManager`) so hosted envs that haven't rolled to
a v3-publishing cut keep resolving, while the vendored relayer accepts v3 only. The wallet resolves
oxide-owned addresses from the selected manifest at runtime instead of from baked-in constants, so
it auto-tracks deployment rolls and can point at a local oxide stack without code edits. The
canonical validator is `extractOxideEnvTuple` in the aztec-free leaf `@obsidion/core/oxide`
(`extractOxideEnvHistory` beside it parses `versions.<v>.history[]` retired-deployment tuples with
the identical per-entry validation — a historic entry's `enclaveUrl`↔`portal`↔`pcr0` triple stays
atomic like `current`'s, and the migration burn attests against it: oxide keeps a retired enclave
serving through the migration window, and a dead one fails the burn loudly, never silently);
`resolveOxideEnvProfile` — fed by the config profile's version, or by the mobile
`EXPO_PUBLIC_OXIDE_ENV` selector — is the single source of truth for which manifest
URL + pinned version the runtime fetches (the mobile release guards inspect that same URL — §3.4,
§5.5).

Two blocks carry the values:

```jsonc
{
  "schemaVersion": "3",
  "shared": {
    "token": "0x…",
    "certManager": "0x…",
    "nitroValidator": "0x…",
    "accountRegistry": "0x…", // "registry" in schema v2
    "accountFactory": "0x…",
    "paymaster": "0x…",
    "entryPoint": "0x…",
    "ensDomain": "…",
    "sipaFactory": "0x…",
    "sipaResolver": "0x…",
    "depositFeeStore": "0x…",
    "resolverProofVerifier": "0x…",
    "resolverGatewayUrl": "…"
  }, // deployment-wide (dev.json)
  "versions": {
    "v4": {
      "current": {
        "portal": "0x…",
        "l2Token": "0x…",
        "enclaveUrl": "…",
        "pcr0": "…",
        "pool": "0x…",
        "depositSubsidyManager": "0x…", // "subsidyManager" in schema v2
        "withdrawalSubsidyManager": "0x…",
        "l2SipaBroadcaster": "0x…",
        "relayerAddress": "0x…"
      },
      "history": []
    }
  }
}
```

- **Atomic triple — `enclaveUrl ↔ portal ↔ pcr0`.** Attestation couples the enclave to its on-chain
  portal binding, so these three are read ONLY from `current` and never mixed across manifest
  instances; `history[]` entries point at enclaves that die within hours. `enclaveUrl` addresses a
  fleet, not one host: the router behind it hands out any healthy peer, each with its own portal
  binding under the same approved `pcr0`, and `FleetSigner` verifies whichever one it pins (§5.5).
- **Shared block.** `dev.json` relocated the deployment-wide `token` (required) / `certManager` /
  `nitroValidator` (optional) into a top-level `shared` block (sibling of `versions`); they are
  sourced `shared ?? current`, where the `current` fallback covers `staging.json`'s flat layout.
  Taking them from `shared` within one fetch is safe — they are not part of the attestation triple.
  The same block also carries the optional account-abstraction + ENS addresses `accountRegistry`
  (`registry` in v2) / `accountFactory` / `paymaster` / `entryPoint` / `ensDomain` (present on
  `dev.json`, absent on `staging.json`), sourced the same `shared ?? current` way and consumed by
  the a1 gasless-onboarding path (§3.4), plus the optional SIPA stealth-deposit surface
  `sipaFactory` / `sipaResolver` / `depositFeeStore` / `resolverProofVerifier` /
  `resolverGatewayUrl` (same sourcing), consumed by the wallet's integration of oxide's SIPA
  deposit pipeline. `sipaFactory` is the permanent CREATE2 deployer every SIPA address commits to
  (the deploy-and-sweep's deploy leg and every prediction target it); `sipaResolver` is the
  swappable CCIP resolution module (`AccountRegistry.latestResolver`) every `resolve` call
  targets. Both are load-bearing addresses, not source-verification records.
- **Deployment-coupled SIPA values.** The optional `pool` / `depositSubsidyManager`
  (`subsidyManager` in v2) / `withdrawalSubsidyManager` (deposit and withdrawal subsidies draw from
  distinct manager contracts; the sandbox manifest publishes both) / `l2SipaBroadcaster` — plus the
  additive `relayerAddress` (oxide's hosted-relayer EOA, carried in `current`) — roll with every
  redeploy, so — like the attestation triple — they are read from `current` only; a stray `shared`
  copy is ignored.
- **Mainnet prod schema (fail-closed).** On `Network.MAINNET`, `extractOxideEnvTuple` requires the
  manifest fields the live app reads directly — a numeric `rollupVersion`, **non-zero** `registry` /
  `pool` / `depositFeeStore` / `l2SipaBroadcaster` and the base `token` / `portal` / `l2Token`, an
  http(s) `resolverGatewayUrl`, and a **matching `gitSha`** — all of which are
  optional/absent-tolerant on testnet. `accountFactory` / `entryPoint` / `ensDomain` are **not**
  required by the parser: the app hardcodes `entryPoint` (the canonical ERC-4337 singleton) and
  `ensDomain` (`zk.money`), and the factory — oxide's on every network — is demanded non-zero by
  its consumers (`resolveOxideAccountFactory`, front-core), not by the parser, so prod.json — which
  ships a zero `accountFactory` placeholder until oxide's ERC-4337 stack lands on mainnet — still
  parses while every factory read against it fails loudly (§5.2). The gate rejects zero/malformed
  values (not just absence) for
  every required address field — a placeholder can no longer pass and blow up mid-flow — and the
  same non-zero check guards the `ContractService` no-tuple fallback and the account-service
  operator config. A partial or wrong-sha mainnet manifest is fatal at the parser (the shared
  chokepoint every consumer routes through), not a mid-flow surprise after boot. Mainnet supplies
  its oxide pointer via env (`EXPO_PUBLIC_OXIDE_*_MAINNET` — §3.4);
  `resolverProofVerifier` stays excluded (no live consumer). See §5.7.

Consumers of the canonical parser:

- **`OxideEnvRegistryClient` (`@obsidion/contracts`)** — the runtime read-time overlay. With a
  profile active and a tuple applied, `ContractService` unions manifest `token`/`portal`/`l2Token`
  onto the snapshot's rows at read time (the account factory is read off the tuple directly by its
  consumers, never through this snapshot); the tuple lives in the client's memory and is persisted
  nowhere, so a process starts with none until its first fetch applies one. Monotonic by tuple
  timestamp, fail-closed on a malformed/incompatible manifest: the bad manifest applies nothing and
  the previously applied tuple, if any, keeps serving. With no tuple at all the oxide-owned rows
  read as absent — the snapshot deliberately leaves them to the manifest — except on mainnet, where
  the read throws rather than reporting a missing token.
- **config-service `/oxide/sandbox.json`** — local-only schema-v3 manifest endpoint, backed by
  `packages/backend/config-service/generated/oxide/sandbox.json` (`OXIDE_SANDBOX_MANIFEST_PATH`).
  `packages/backend/scripts/deploySandboxOxide.ts` deploys/configures the local oxide sandbox stack
  when output env vars are absent, writes the manifest, validates it with `extractOxideEnvTuple`,
  writes generated `.env.sandbox` files for the local services (the account-service one carries the
  profile triple pointing at the local host's `profiles/sandbox.json` plus the self-mode surface —
  paymaster address + raw dev signer/bundler keys; no address vars, since the profile + manifest
  supply those — via the pure builders in `scripts/sandboxEnvFiles.ts`, unit-tested apart from the
  deploy path). A sibling `/oxide/sandbox.historic.json` route serves the retired-deployment
  snapshot `packages/backend/scripts/rollSandboxPortal.ts` writes on a sandbox portal roll
  (`OXIDE_SANDBOX_HISTORIC_MANIFEST_PATH`, defaulting to the live manifest's sibling), so a second
  relayer can keep finalizing burns on the retired portal during the intra-rollup migration flow.

**Token decimals are 18 on every network, not a manifest field.** The manifest supplies the token
address; its decimal base comes from `tokenDecimalsForNetwork` (`@obsidion/core`), which resolves 18
for every network — every environment runs an 18-dec stablecoin (upstream `TestERC20` on
sandbox/testnet, DAI on mainnet) — and is threaded through both amount parsing and display.
The resolver and its fail-loud guard are retained so a future token with different decimals stays a
single-entry change. The `web-faucet` additionally reads the live `decimals()` on-chain before
scaling each mint. Fixed raw-integer amounts carried alongside the token (e.g. the `OxidePortal`
Caps) are in that same base, so a stale 6-dec assumption on an 18-dec token would mis-scale them by
10¹². Shareable request links (`encodeRequestInline`) carry the decimal exponent they were minted
with, so a link stays self-describing across a decimals change; pre-v2 links without the field
decode as 6.

### 3.3 front-core — persistence + non-contract logic

`packages/front-core/src/core/`:

- **Storage:** `IStorageAdapter` interface plus `AccountStorage`, `TransactionStorage`,
  `BalanceStorage`, `TokenStorage`, `TokenPriceStorage`, `ContactStorage`, `SIPADepositStore`,
  `WithdrawalStorage` (which also owns `newWithdrawalLocalId`, the `wdraw_*` record-key generator),
  `TxRaceStorage`, `PendingTxStore`, `RequestStorage` (the `IStorageAdapter`-backed payment-request
  store, carrying the same `static get(storage?, lock?)` singleton convention as its siblings —
  web seeds it at app boot; mobile still reaches it via a thin wrapper in
  `wallet-mobile/src/utils/requestStorage.ts` over the AsyncStorage adapter, and also
  imports the `PaymentRequest` type family from here). `EncryptedStorageAdapter` wraps any adapter
  with derived-key encryption. `IStorageAdapter` carries an optional `subscribe(key, cb)`
  seam for cross-context write notification, and `ContactStorage.get` accepts an optional injected
  `StorageLock`: with a lock, every read-modify-write runs inside it and re-reads the persisted
  book first, and `subscribe` events invalidate the in-memory cache — web supplies a
  `navigator.locks` mutex plus a `storage`-event subscription so two tabs' contact writes never
  clobber each other; mobile supplies neither and writes run directly on the cached book. (The legacy `DepositStorage` died with the stealth-deposit
  decommission; `WithdrawalStorage` is back — rebuilt on the shared `RecordStorage` kernel — with L1
  withdrawal finalization, §2.4.2.)
- **NetworkStorage** is special: it calls `createAztecNodeClient` to validate a node URL via RPC.
  That is node RPC, not contract interaction, so it stays here. It is also the one owner of the
  runtime network config, so it publishes that config's `nodeApiKey` to `core/nodeApiKey.ts`
  (`setNodeApiKey`) — a set-once module every front-core node-RPC caller reads via `getNodeApiKey()`
  before handing the url to sdk's `createNode` (§3.2). The key is deliberately kept out of the
  persisted `NetworkConfig`: it is a build-time value that already ships inside the client bundle,
  and keeping it out means a rotated key takes effect on the next launch rather than sticking in a
  stored record. `useAztecContext.initializePXE` and the two pre-boot fallbacks
  (`TransactionStorage`, `generationRegistry`, both of which prefer `getActiveGenerationNode()`) are
  the readers. Its `activeNetwork` config is the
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
  module so the modal and the Settings caption cannot drift) names the paylink funnel's amount
  ranges, since bucketed amounts would otherwise contradict a promise never to send amounts. Both are booleans because a key's stored value is
  validated against `typeof LOCAL_CONFIG_DEFAULTS[key]`. One JSON-encoded entry per setting under
  `obsidion_config:<key>`; a missing, malformed, or type-mismatched entry resolves to
  `LOCAL_CONFIG_DEFAULTS` for that key only. Immutable snapshot + `subscribe` contract shaped for
  `useSyncExternalStore`; `IStorageAdapter` is constructor-injected (sqlite on mobile, localStorage
  on web), deliberately not the `.get()` first-call-injection singleton the other storages use (see
  [LocalConfigStore implementation](packages/front-core/src/core/config/LocalConfigStore.ts)). The adapter interface gains an optional
  `watch(prefix, onChange)` capability so another context's writes invalidate the snapshot live
  (web: the browser `storage` event, so a toggle in one tab updates the others). `reset()`
  enumerates known keys and never calls `adapter.clear()`. React binding lives beside the other
  front-core hooks: `ConfigProvider`/`useLocalConfigStore` plus `useConfig`/`useConfigValue`/
  `useDevMode`. The composition root constructs the one instance and awaits `init()` before first
  render; `init()` never rejects (hydration failures fall back to defaults), so a dead storage
  backend costs the persisted overrides, never boot.
- **Services:** `BridgeActivityFeed`, `TxLifecycleService`, `WithdrawalTrackingService`,
  `RegistryTagResolver`, `MasterKeyVault`, `TestAlphaAuthService`, `GlobalEventEmitter`. (The legacy
  `DepositTrackingService` poller died with its backend; `WithdrawalTrackingService` is back but
  re-pointed from relayer-HTTP-polling to on-chain watching (§2.4.2), taking an injected sdk
  `WithdrawalFinalizationReader` so it originates no contract call. SIPA tracking is client-driven
  in the mobile flow hook.) `resolveWithdrawalWiring` — the pure, unit-pinned tuple → portal-context
  mapping every tracker boot shares (§2.4.2) — lives beside the bridge stores.
- **In-app notifications** (`core/services/notifications/`): `AppNotificationStore` (a `RecordStorage` over `IStorageAdapter`, id-keyed `createIfAbsent` dedup plus `upsert` for a live entry whose text tracks an in-flight record — read state carries over, and a dismissed entry stays hidden while its text is unchanged so an idle producer pass cannot un-dismiss it, `dismiss`/`dismissAll` — an opened or cleared entry is flagged `dismissedAt` and hidden rather than deleted, since producer replays would re-mint a deleted id — 200-entry timestamp-FIFO cap; every mutation runs through one op chain so a row tap's `dismiss` and the panel close's `markAllRead` cannot clobber each other's snapshot) plus the producers that mint into it — `BridgeNotificationProducer` (snapshot over `BridgeActivityFeed`: terminal done/failed always, plus — under `{ liveRows: true }` — a `pending` row per in-flight record, keyed `…:inflight` so it never collides with the per-inbox-index terminal id, its description carrying the phase in plain words, retired by `dismiss` when the record settles or disappears from a loaded feed — an empty snapshot is never taken as evidence, since a feed whose stores have not loaded looks identical to one that settled, and retiring on it would hide every live row a page load just restored. Opt-in because a retired row is hidden, not deleted: mobile's `useHomeAppNotifications` lists the store unfiltered and would keep it beside the completion row. A deposit nobody has paid yet is excluded via `isUnfundedSipaDeposit` — the same predicate the activity feed hides those rows with), `TransferReceiveNotificationProducer` (`globalEventEmitter.incomingTransfer` + 24h startup replay), `PaylinkClaimedNotificationProducer` (`paylinkClaimed`/`paylinkClaimDemoted`), `ReorgNotificationProducer` (`ConfirmationOutcome` → alert; `reorgNotificationInput` is the pure mapping), all composed under `NotificationProducerRegistry`. Entries carry a typed `target` (`bridge.txDetail`, `transfer.txDetail`, `paylink.claimed`, `reorg.txDetail`) and no view DTO: each client resolves targets into its own detail surface (mobile: `wallet-mobile/src/platform/notifications/` → `NativeTxDetailDTO`; web: `/activity` router state, §3.8). `systemIcon` is an SF Symbol name the web maps itself; `pending` marks a live entry (the web row spins in place of its timestamp — `toNativeNotificationDTO` drops it, so mobile is unaffected).
- **Reorg layer** (`core/services/coordination/ReorgMonitor.ts`, `core/reorgBoot.ts`): `ReorgMonitor` rewrites every non-finalized txHash-bearing record (transactions, withdrawals, SIPA deposits, tx races) from its receipt on a serialized pass — demote on regression with a grace-window alert, quiet re-confirm, terminal-fail on drop/revert — and emits `ConfirmationOutcome`s. `createReorgMonitor({ wallet, storage, onOutcome? })` is the shared boot wiring every client uses: the receipt adapter over `wallet.node`, all four stores, the two-strike generation-freeze probe (`isFrozenGenerationVersion(rollupVersion)` — fires only for a version the manifest lists as frozen, so sandbox / staging previews / any unknown rollup never trip it) with its once-per-launch `runFreezeSweep`, withdrawal-finalization re-arm, and a PXE-sync kick; outcomes default into `ReorgNotificationProducer`. `TxRaceStorage` is encrypted at rest, so `createReorgMonitor` only constructs it from `storage` when that adapter is an `EncryptedStorageAdapter`; a plain adapter requires the client to have already constructed the singleton (mobile: PXE init over `MskDerivedCryptoProvider`; web: `NotificationsMount` over `MskWebCryptoProvider` + `pending-store`). Clients own only the lifecycle (mobile: `ReorgBootMount` on `AppState`; web: `NotificationsMount` on `visibilitychange`).
- **Paylink claim detection** (`core/services/paylink/PaylinkClaimReconciler.ts`): `PaylinkClaimReconciler` sweeps the creator's sent paylink rows, writes the monotonic `isClaimed` flag and emits `paylinkClaimed` / `paylinkClaimDemoted`. `checkSpentViaPaylinkService(paylinkService)` is the shared `CheckSpent` every client hands it — one `isPaylinkClaimed` nullifier read per row, sequential, a failed row left unknown rather than unspent — so a client supplies only its `PaylinkService` (mobile: the generation-correct factory under a toolchain lease) and the triggers (mobile: `PaylinkClaimReconcilerMount` on boot / foreground / pull-to-refresh).
- **L1 address screening:** `PredicateScreeningService` (`core/services/screening/`) — a Predicate `/v2/attestation` client behind the `AddressScreener` interface, config (`apiKey`/`verificationHash`/`chain`, optional `baseUrl` for Predicate's staging tier) constructor-injected, no env reads. It mirrors the screener oxide's relayer runs against the SAME managed policy at deposit-sweep and withdrawal-batching time, so the client verdict is a pre-flight of the relayer's, never a second policy. One check per wallet: a compliant verdict caches per lowercased address for the service's lifetime (the relayer re-enforces at commit time), a blocked one briefly, and concurrent screens of one address share a single request; a transport failure THROWS — callers treat that as "verdict unknown" and fail closed, never as a pass. `passThroughScreener` stands in where screening is unconfigured (sandbox). `useAddressScreening` (hooks) runs a screener with stale-response discard — the caller debounces and gates on `compliant`, not "not blocked" — and `ScreeningProvider`/`useScreener` (contexts) carry the app's one screener instance and its verdict cache.
- **Contact-chat assembly:** `core/paymentsChat.ts` — `buildChatMessages` / `buildContactPayload`, a
  pure presenter merging transfers, requests, paylinks, and bridge records (SIPA deposits + L1
  withdrawals) into neutral `ChatMessage` / `ContactChatPayload` shapes, with the explorer-URL
  builder injected. Mobile's `utils/paymentsChat.ts` binds the L2 explorer and re-types the output
  to the structurally-identical SwiftUI DTOs; web feeds its own sources. A pending transfer splits
  on whether it has a txHash: the wallet mints one from the proven tx just before submission, so a
  pending row without one is still proving and gets the `…-proving` role, one with a hash is in a
  mempool and gets `…-pending`. Clients draw the pair as a spinner and a single tick, against the
  double tick a confirmed send already carried.
- **Forward tag resolution** runs entirely in front-core: `composeWireNameHash` (relocated here from
  the mobile workspace to keep the resolver layer-legal — it raw-`namehash`es
  `<bareTag>.<ensDomain>` off the wire domain `tuple.ensDomain`: `oxidestaging.eth` on testnet,
  `zk.money` on mainnet, where the app overlays it since prod.json leaves it empty) builds the node,
  and `RegistryTagResolver.resolveTag` composes it with the sdk `readUserByNameHash` primitive
  (§3.2), returning a discriminated `resolved | notFound | staleRollup`. What counts as a tag at all
  is one rule in front-core's `validateTag` (`normalizeTag.ts`), shared by the resolver and by every
  handle input in the web onboarding: 1–32 chars of the X handle alphabet (`A-Za-z0-9_`, lowercased
  on normalization) plus `-`, which may not lead or trail, matching the ENS label a tag registers
  as. The same rule is the handshake packet's `tag` validator (§2.7). The charset is a strict superset of
  X's because the web claim rail names an account after the signed-in X handle — enforced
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
  through the single `loadOxideManifestTuple` (the one place the mainnet prod-gate +
  `entryPoint`/`ensDomain` overlay live) — or take a caller-supplied pre-loaded tuple that skips the
  fetch — and take the L1 client + chain as config; mobile passes its Expo config through a thin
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
  signer and accept ONLY if it equals the bound address — defeating a foreign-inbox publish and
  cross-account / cross-chain replay), surfacing `xmtpAddress` so the intact `TransferBroadcaster`
  pipeline resumes sending `AztecSendTransfer` DMs; the read degrades to `null` on any absence /
  verification / transport failure so a resolvable tag never stops resolving. This is the
  **forward** (sender-discovery) direction only — the receiver still identifies the sender from the
  in-band `senderTag` verified against the on-chain `TransferEvent` (§2.7), needing no reverse
  lookup. The binding is auto-published as a trailing `setData` call in the onboarding batch
  (§3.4.3) — popup-free in the same sponsored op, no separate ceremony — so every account claimed
  after this shipped resolves forward out of the box. Still pending: a sponsored migration op that
  back-publishes for accounts claimed _before_ this shipped (until one lands, such an account's
  forward `xmtpAddress` resolves `null` and the broadcast skips), and the **reverse** direction
  (labeling a claim-less inbound DM by `xmtpAddress → account`).
- **SIPA deposits** ride a dedicated additive store: `SIPADepositStore` (keyed by the counterfactual
  SIPA address; phases
  `resolved / funding / funded / broadcast / sweeping / pendingClaim / claimed / failed / recoverable / recovered`,
  terminal = `{claimed, failed, recovered}` with `endTime` stamping). In the primary third-party
  flow a record is created at `broadcast` — note discovery is the recipient's first observable
  signal; `resolved`/`funding`/`funded` occur only when this device is also the sender (`funding` =
  L1 transfer broadcast with a hash, awaiting receipt — the legacy `l1_pending` equivalent, and the
  phase that makes the pending card visible the moment the user returns from their wallet). The record also carries the on-chain funding attribution (`fundingTxHash` / `fundingFromAddress`, first `Transfer(to = sipa)` observed — see §3.4.4), which backfills the sender-wallet display identity (`walletAddress` and friends) on third-party deposits.
  `BridgeActivityFeed` projects it as one of two bridge sources — alongside restored L2→L1
  withdrawals (§2.4.2), each an additive store the feed unions at read time (the legacy
  CREATE2-deposit store is gone; persisted terminal legacy records are simply no longer rendered) —
  and `groupBridgeHistory` keys SIPA items under the recipient's own identity (`sipa:<recipientL2>`,
  provenance `sipa-recipient`, labeled by the newest resolved name) rather than a linked-wallet
  `provider:address` thread. `isUnfundedSipaDeposit` is the shared "nobody paid this address" test —
  opening Add funds publishes one whether or not the visitor sends anything, so it must neither sit
  in the feed as Pending nor spin in the notification bar; anything with a nonzero amount, a sweep,
  or an advanced phase shows.
- **React hooks:** thin wrappers over the storage and services, used identically from any React
  surface. `useCachedRecords` is the cache-first read primitive over any `RecordStorage`-backed store (the `CachedRecordSource` contract: `load`/`list`/`onListChanged`): it renders whatever the store holds right now, kicks hydration from storage (a `list()` before `load()` is empty, so the hook is what guarantees the read happens), and reports `hydrated` so a screen can tell "still reading the cache" from "genuinely empty" — a failed load still flips it, since an empty list beats a placeholder that never resolves.
- **Logging:** app code never calls `console` directly, because on iOS console output reaches the
  globally-readable system log (os_log, sysdiagnose, debug-cable capture), a surface that must never
  see key material. front-core logs through its `logger` (`front-core/src/utils/logger.ts`, exported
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
  a future stray `console.log` cannot ship. `wallet-mobile/src/polyfills.ts` is the one deliberate
  exception (it patches `console` itself before anything loads).
- **Paylink create-result contract:** `usePaylink.createDirectPaylink` /
  `usePaylinkEmail.createEmailPaylink` carry submit evidence on the generic-failure path. A
  _post-submit_ create failure (the deploy tx is already on-chain because `createPaylinkContract`
  returned a `txHash`, but a later patch / link-generation step throws) returns
  `submittedTrackingFailed: true` and leaves the synth row in its pre-mining state for the polling
  loop to reconcile — it is **not** mis-written `FAILED`. A true _pre-submit_ failure (the tx never
  submitted) keeps the bare `{ success: false, error }` shape and writes `FAILED`. This generalizes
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
so Metro does not fall through to compiled `dist/` paths.

**App settings** persist through `SqliteStorageAdapter` (`wallet-mobile/src/platform/adapters/`), a
generic op-sqlite KV adapter (one row per key) with its own `obsidion_config.sqlite` DB file, kept
separate from the PXE store so PXE wipes and re-syncs never clear settings. `_layout.tsx`
constructs the `LocalConfigStore` (§3.3) at module scope, awaits `init()` inside `PXEInitializer`
before the gated tree renders, and mounts `ConfigProvider` above `ObsidionCoreProvider`. The
Profile tab's Dev Mode toggle binds to `useDevMode()` through the `NativeProfileTab` bridge. The
`resetApp` wipe (log out and full reset) clears the config store through the live service
connection, since deleting the file under an open connection risks the same SIGABRT as a second
PXE connection.

**Generation coexistence (v4 frozen alongside canonical v5).** To carry both rollup generations in
one binary across the migration cutover, the frozen v4 JS stack ships as a committed snapshot under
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

**The `GenerationStack` seam.** Above the JS/native forks, every generation is reached through one
version-agnostic DTO interface (`GenerationStack` in `@obsidion/core/types`) so nothing above the
seam branches on version. The interface is migration-only — live sends never cross it; they run
through the canonical generation's own service layer, which front-core reaches via the
`setTokenServiceFactory` / `setPaylinkServiceFactory` seams that a v4-canonical device registers at
boot. `packages/front-core/src/core/migration/` holds the single adapter, `makeV4GenerationStack`
(the frozen generation — `syncToFreeze`/`enumerateFrozenNotes`/`buildExitProof`), built from
injected structural deps so no `@aztec/*` types cross the boundary (the v4 deps are constructed
mobile-side from `sdk-mobile-v4`). The canonical generation needs no adapter: it has nothing frozen
to enumerate or exit. `MigrationService` also treats the portal wrapper structurally: the v4 exit
path receives the frozen portal from the caller instead of importing the current v5 wrapper at
module load, and reclaim-side portal construction resolves the constructor from whichever oxide
package is active. `MigrationService` carries four exit flavors: the account's own notes
(`buildExitProof`), unclaimed paylink escrows (`exitPaylinkEscrow`, injected owner/resolver/notes),
swept-but-never-claimed deposits (`exitFrozenDeposit` — a deposit that never became a PXE note is
invisible to both note enumerators; its refund proof shows the L1→L2 message in the freeze archive's
message tree AND its claim nullifier absent, second-factor-signed under the recipient's `tsk_m` with
the TEE co-signature; both oxide pins ship the same refund-era deposit API, so unlike frozen notes
there is no escape-door feature detection), and deposits whose message was never absorbed into
proven history at the freeze (`exitUnprocessedDeposit` — the circuit proves the message slot lies
beyond the frozen tree's absorption boundary, so there is no message-tree inclusion witness; the L1
submit instead carries the message's L1 inbox membership path, and when a `messageKey` is supplied a
cheap pre-proof guard rejects proven-absorbed messages — those belong to the frozen-deposit flavor —
before the minutes-long proof). Refundable-deposit enumeration lives in front-core
(`refundableDeposits.ts`): it derives per-deposit inputs from persisted `SIPADepositRecord`s
(`messageSecret`) plus durable L1 `Sweep`/`Deposit` log reads at (record × unclaimed sweep index)
granularity, deduped against `claimedInboxIndexes` — never from L2 broadcaster notes, which may sit
in unproven blocks exactly when the portal freezes. The enumerator does not classify frozen-deposit
vs unprocessed-deposit eligibility (that needs the freeze archive), so its output is a superset —
classification is ATTEMPT-BASED (`exitDepositWithFallback`): try frozen first, fall back to
unprocessed only on the exact message-membership-witness failure, mirroring oxide's own epoch-proof
race fallback. Both deposit avenues split build from submit (`buildDepositRefundProof` /
`buildUnprocessedRefundProof` / `buildDepositExitWithFallback` — proof material only, no L1 writes),
and proof-build failures classify through `DepositExitError`
(`reason: "already-claimed" | "transient"`; the message is a fixed sanitized string, the raw error
only on `cause`). `already-claimed` is a permanent write-off, so it demands positive evidence: the
oxide message shape alone is never enough — the claim nullifier must be confirmed present at the
freeze anchor, and an unconfirmed or failed check stays `transient` so the deposit is retried rather
than silently abandoned. The unprocessed flavor's inbox membership path comes from sdk's
`buildInboxSiblingPath` — a bounded L1 `MessageSent` scan anchored on the sweep's block. Deposit
refunds also need a TEE surface the note path never touches: finalization is co-signed via the
frozen enclave's `signFrozenDepositRefundFinalization` / `signUnprocessedDepositRefundFinalization`
RPCs, and the dual-rollup e2e proves that round-trip through an in-process enclave behind
`RemoteTeeSigner`. Migration-time callers additionally opt into the enumerator's
`includeLocallyClaimed` mode, which demotes the `claimedInboxIndexes` dedup to advisory: at freeze
local claim state can lie — a claim consumed only in unproven history is erased on-chain, leaving
the deposit refundable while the record says claimed. Migration mode likewise drops the local phase
gate — a sweep-in-flight or un-advanced record is refundable when the L1 `Sweep` log shows it, so
the log read (not the record's phase) is the authority. The dual-rollup e2e stages every residual
category oxide's testnet orchestrator enumerates (unspent notes, unclaimed escrow, swept-unclaimed,
claim-erased, unprocessed) using a prove-ceiling knob in the vendored harness driver
(`packages/sdk/test/migration/harness/` — oxide deleted its local dual-rollup harness upstream in
favor of a testnet-only nightly, so this repo owns the local full-cutover reproduction): the driver
caps `markAsProven` at a state-file checkpoint, with deliberately no release on failure paths, so a
crashed exit can never un-stage the unproven window the claim-erased/unprocessed categories live in.
`getGenerationStack(version)` is the sole version branch and wraps every adapter's `buildExitProof`
output through the fail-closed exit-bundle codec — the frozen adapter is old, pinned code and its
output is untrusted. `MigrationService` is the only consumer that instantiates a non-canonical
stack. `detectGenerations` resolves canonicity from the node's `rollupVersion` (optionally
cross-checked against the on-chain rollup registry via an injected `verifyCanonical` so a node
cannot spoof a cutover — the registry read is injected to keep this module contract-call-free) and
reports the migratable frozen set; `migrationCtaState` maps that to the prompt state, keeping a
probe failure a distinct re-checkable `unknown` rather than folding it into "nothing to migrate".
The migration itself is a resumable phase machine (`migrationFlow.ts` — `advanceMigration`) that
survives a kill across the minutes-long L1 legs: it persists only progress markers (phase, freeze
block, amount, the withdrawal tx ref, a per-`(unitKey, batch)` operation entry — id, broadcast
block, nullifiers, state — plus named deposit residuals and per-deposit-key attempt counts) — never
portal/recipient/L1-asset (re-derived from chain on resume). Double-execution is bounded by the
on-chain nullifier guard, not by client bookkeeping: two live operations for one batch can coexist,
and the second reverts in the relayer's own profitability call. A chain reconcile still runs before
publishing so a resume does not rebroadcast what already landed — that saves a fee, it is not what
makes the flow safe. Production backs `persist` with the same `RecordStorage` kernel as the bridge
`WithdrawalStorage`. Frozen swept-deposit units ride the same machine: the host step layer consumes
the realm's per-unit outcomes FAIL-CLOSED (the frozen realm is integrity-untrusted, so only an exact
match to the closed kind/outcome/reason enum is consumed — an `empty`/`already-claimed` deposit is
the sole benign drop, excluded from the amount; anything unrecognized terminalizes for retry, never
drop, never done). A `transient` failure — a masked deposit, or an escrow unit whose in-realm build
failed (the runtime masks it `empty`/`transient` instead of silently dropping it, so sibling units
can never drive the record to `done` with that paylink still frozen) — counts an attempt on the
record and terminalizes; at `MAX_DEPOSIT_ATTEMPTS` the next run converts that unit to a named record
residual (`{sipaAddress, reason}`; an escrow residual carries its row txHash in that slot) and
proceeds — done-with-residual is visible on the persisted record, never log-only, and enumeration
residuals (missing-message-secret, message-key-unreadable) land there the same way — the residual
filter ignores local phase exactly as migration-mode candidate enumeration does, so every enumerated
record is either a candidate or a named residual. The wiring (`depositExitDeps.ts`) binds
front-core's `enumerateDepositExitCandidates` over the frozen band's portal + a viem Inbox
`MessageSent` reader (inbox address from the frozen node's info), and one bound source feeds both
seams: candidates → the v4 prover boot, the full enumeration → `createMigrationSteps`. Candidates
cross the host→realm boundary as hex descriptors
(`{sipaAddress, messageSecret, messageKey, messageLeafIndex, amount, inboxSiblingPath}`) on the same
`DeviceV4ProverDeps` slot the escrow descriptors ride (`getDepositCandidates`); both descriptor sets
are re-resolved and pushed into the resident runtime before every enumeration (`setDescriptors` —
the runtime outlives a drive because it holds the store's single sqlite connection), so a retry sees
live rows/sweeps, never the first boot's snapshot. Escrow eligibility (front-core
`eligibleEscrowRows`) deliberately ignores local `isClaimed`/`isRefunded` flags — a pending-chain
claim can be demoted at cutover, so spentness is decided in-realm against frozen chain state —
excluding only migrated and refund-in-flight rows; the exit-bundle envelope is unchanged — each
non-benign deposit unit folds into `noteCount` as 1. In-realm, `buildDepositUnit` mirrors the escrow
unit: frozen-deposit refund first, unprocessed fallback on the exact membership-witness miss; landed
evidence is the pre-proof `computeClaimMessageNullifier` checked against the portal's
`isRefundNullifierSpent`. Classification is typed in-realm — the sole benign class is the
frozen-avenue claim-nullifier non-inclusion miss (either pin's message wording), everything else
transient — and a benign unit reads exactly like an empty one, masked from every
landed/submit/aggregate/flip gate. The `sdk-mobile-v4`-backed v4 exit is proven end-to-end through
this seam by the dual-rollup harness (`run-migration-tests.sh`), which drives the real v4 UltraHonk
exit through `makeV4GenerationStack`. The mobile surface (`wallet-mobile/src/migration/` —
`MigrationFlowProvider`

- `useMigrationDetection` + `MigrationProgressOverlay`, and the SwiftUI `NativeMigrationPrompt`
  screen) wraps `advanceMigration`/`detectGenerations` and mounts alongside `RefundFlowProvider`. It
  now supplies the live exit seam: `createMigrationSteps` registers the frozen v4 stack
  (`makeV4GenerationStack` over the mobile-built `v4StackDeps`) and drives `buildExit` =
  sync-to-freeze → enumerate → `buildExitProof`, producing the escape proof on-device as an
  `ExitBundleResult`. **The app holds no L1 signer at any point in this flow.** The frozen exit
  runtime's only L1 client is read-only — freeze archive, TEE binding, spent-nullifier checks — and
  the refund reaches L1 as an operation a third party executes. `deriveStealthKey` remains
  load-bearing for SIPA claims, recovery, and Registry registration; it is simply never an L1 gas
  payer.

The frozen band's L1 addresses are pinned on its `GENERATIONS` entry rather than read from the oxide
manifest: `portalAddress`, and `exitSubsidyManager` — the exit-flow SubsidyManager the Atlatl Pool
requires as a `processWithdrawals` argument, since a migration exit tips zero and the executor is
paid from the subsidy instead. The frozen band's schema-v2 manifest publishes only the
**deposit**-flow manager (surfaced as `subsidyManager` on the manifest tuple), so the exit-flow
value is SSM-only and stays pinned until it appears there; the two are distinct contracts, and
naming the deposit one in an exit payload quotes zero payout, so the operation is simply never
executed. Both are unbound calldata rather than proof-bound public inputs, so a wrong value cannot
misdirect funds — it makes the operation permanently unexecutable, which is indistinguishable from a
relayer that never picked it up. Sepolia also carries a second v4 portal at the same
`ROLLUP_VERSION` over the same underlying but a different Pool, so the portal and manager must be
sourced together and checked against each other (`PORTAL()` on the manager must equal the pinned
portal) rather than taken individually on trust. Alongside the proof leg the v4 runtime emits an
**L1-operation payload** — `nextExitPayload` returns one
`{unitKey, batch, target, payoutToken, calldata, nullifiers, amount}` per call, where `calldata` is
an ABI-encoded `Pool.processWithdrawals` naming the frozen portal, the exit SubsidyManager, a single
request, and zeroed reward floors. Routing through the Pool is mandatory rather than a choice: the
portal's `processWithdrawal` requires `msg.sender == POOL`, and a direct portal call is forced to tip
zero, which leaves an executor's payout at zero and so can never be picked up. One payload per call is
deliberate — the caller fills its per-transaction batch by calling repeatedly with an accumulating
unit-skip set, so proving stays lazy: only payloads that will be broadcast in the current round are
built, and no v4 TEE work or single-use SIPA resolution is spent on a payload that gets discarded.
`batch` indexes
the note-slice being refunded, derived from on-chain nullifier spentness over
`MAX_FROZEN_NOTES_PER_REFUND` rather than counted client-side, so retrying an unexecuted batch reuses
its index while an executed one advances it, with no bookkeeping to survive a restart. Batch sequencing
belongs to the caller: broadcast state is v5-side record data the frozen realm cannot see, and an
in-flight batch's notes are still unspent, so the runtime is told which units are gated and rebuilds
from an explicit persisted nullifier set rather than re-slicing. The payload crosses the device seam
(`MobileV4Prover.nextExitPayload`) as hex and primitives only, like every other value on that
boundary. The recipient is resolved there per payload rather than reused from the runtime's boot:
a resolved SIPA address is single-use, so each operation binds its own, re-passing the resolver's
canonical-rollup / is-self / self-heal gates.

The phase machine models the gap between publishing and execution. `withdrawing` fills up to 4
distinct-unit payloads per invocation — the account entrypoint's 5-slot `AppPayload` minus the sponsor-FPC fee call — and broadcasts them as ONE v5 `BatchCall` transaction (`MAX_EXIT_CALLS_PER_TX`), stale rebuilds drained first. A batch carries at most one slice per unit: a unit's round index derives from on-chain spent count, which only advances after landing. On a mid-fill proof failure the step stops filling, broadcasts what proved, and surfaces the failure only after those entries are persisted (`broadcast-many` with `entries` + `failure`), so a retry never discards or rebroadcasts a live operation; a first-payload failure skips the broadcast entirely. Batching trades privacy for cost: up to 4 single-use SIPA payout addresses ride one public transaction and are therefore correlated as one migration, where separate transactions left them unlinkable — accepted for one fee and one inclusion wait per batch. The machine stays in `withdrawing` while payloads remain; once none do, the record enters
**`awaitingExecution`** — persisted, non-terminal, and non-self-advancing, because completion is a
third party's L1 transaction. `advanceMigration` yields there rather than looping, and
`MigrationFlowProvider` re-drives on mount and on `AppState` → active, the same triggers the paylink
reconciler uses; there is deliberately no timer, since a resting migration must not keep the app
awake waiting on someone else. Operations carry a lifecycle of `broadcast → executed | stale`:
`executed` once that batch's own nullifiers read spent, `stale` once the broadcast L2 transaction
finalized with them still unspent, meaning the node no longer serves the payload and no new relayer
can discover it. `stale` permits a rebuild and does not assert the original is dead — a deferred
relayer may still execute it — and repeating `stale → broadcast` is allowed, since capping it would
strand a record on the second missed payload. Finality is read from the node's finalized block
against the broadcast's own; there is no wall-clock fallback, because firing early would publish an
extra live operation for no benefit. A batch that lands while its unit has further slices re-enters
`withdrawing` rather than advancing.

The record pins the canonical L2 account at exit start and re-checks it on every resume. Every
operation binds a freshly-resolved SIPA address gated against the _current_ account, so without the
pin a rebuild after the active account legitimately changed would pass those gates for a different
one — the first operation could execute and pay account A while discovery, now running for B, never
finds the note. The pinned value is an L2 identity, not an L1 recipient, so the rule that the record
never holds portal / recipient / L1 asset still holds. Because the wait is unbounded, the migration
overlay renders nothing during `awaitingExecution` — the phase suppresses it even while detection
still reports a migratable balance, since the v4 notes stay unspent until L1 execution. The exit
continues in the background and the flow completes on its own; the user keeps balance, send, and
receive throughout. Surfacing that an exit is still settling belongs on a non-blocking element (a
banner or an activity row), not on this full-screen modal.

**Two toolchain windows.** One exit invocation spans both native forks. The payload is built with
the frozen generation bound — `setHonkGeneration` and its siblings mutate module-level globals, so
the bound fork is ambient process state, and a mismatch there yields a wrong proof silently rather
than an error. The canonical fork is restored before the broadcast, which is an ordinary v5
transaction proved on the v5 stack. `withdrawing` therefore straddles both, and re-wrapping the
whole step in the frozen guard would prove the v5 broadcast on the v4 fork. The lease in
`generationToolchain` is what makes the exclusion total: canonical jobs share it, a frozen window
excludes them for its whole duration, and code already inside a lease binds through an unlocked path
so re-entering cannot deadlock it.

**The liveness dependency, stated plainly.** Execution requires a third party running an
`l1-operations` relayer, and there is no fallback by design. The app publishes an operation and
cannot compel anyone to execute it; a relayer that never polls, an exit SubsidyManager that runs
dry, and one that under-quotes the executor's break-even are indistinguishable from the client's
side — all three park the record in `awaitingExecution` with no signal. Nothing is lost in that
state (the funds remain refundable and the payload rebuildable), but nothing completes either.
`processorTip` is zero because a forced migration should not cost the user, and every part of this
dependency descends from that one choice: a nonzero tip would make exits self-funding and delete it,
at the cost of charging the user. It is a configuration change plus a re-prove, not a redesign,
since the proof shape is identical either way.

**Generation retention.** Deprecating a generation means deleting its `GENERATIONS` entry, so an app
update can remove a user's ability to exit a band they never migrated. Keeping a frozen band
exitable costs a bundled native fork, a frozen SDK snapshot, a funded exit SubsidyManager, and a v4
enclave and node alive enough to co-sign and serve reads for a rebuild. It does _not_ cost a
per-generation relayer: the broadcast channel is opaque, so a v6 relayer executes a v4 refund
without knowing what it is. A straggler who migrates two generations late is therefore bounded by
whichever of those retention legs lapses first, and that window is a product decision rather than a
technical one. The mapped result is stamped with the exit-bundle codec's **wire** `protocolVersion`
(4, per the golden vector; the codec declares the literal rather than importing one, to stay
dependency-free). The v4 proving runtime is the `mobileV4Prover`
device-gated seam, and the `ExitBundleRequest` DTO is harness-shaped (raw keys for the SDK
exit-runner's ECDSA test accounts) so its key fields do not all map to a production account: only
the Aztec `secretKey` is device-held (it decrypts the frozen notes); account authorization for the
enumeration simulation uses the on-device passkey/WebAuthn signer (a raw ECDSA `signingKey` exists
only in test mode); and the TEE co-signature is **remote** — a `RemoteTeeSigner` bound to the
enclave, never a device `teeSecretKey`. That runtime logic is factored into injected, unit-tested
helpers (`v4ProverRuntime`: `selectV4AuthMode` picks the signer by account mode,
`connectFrozenTeeSigner` binds the RemoteTeeSigner to the frozen portal at the shared manifest
enclaveUrl, `buildV4ProofMaterial` assembles the refund-proof output) that the device adapter
composes with the real collaborators; only that composition + the native v4 bb probe are
device-gated. Until the native v4 toolchain + that runtime land, a migrate tap fails loud with an
actionable message rather than no-ops. The post-migration self-heal that follows a successful exit
is the sponsored `updateUserL2Address` op (§3.4.3).

**Oxide env selector.** `EXPO_PUBLIC_OXIDE_ENV` (`dev`, `local`, or `sandbox`; unset/`staging`
leaves the pointer to the config profile's version) picks which oxide manifest (§3.2.1) the wallet
resolves at runtime, with no source edit. `dev` requires an explicit
`EXPO_PUBLIC_OXIDE_MANIFEST_URL`; `EXPO_PUBLIC_OXIDE_VERSION` re-pins the stream within a selected
env, is allowlisted to `OXIDE_VERSION_ALLOWLIST`, and fails fast at config load when set with no
selected env — bare, it would have nothing to pin. `local`/`sandbox` uses
`EXPO_PUBLIC_OXIDE_MANIFEST_URL` or defaults to config-service's
`http://localhost:8083/oxide/sandbox.json`, passed through the physical-device
`EXPO_PUBLIC_DEV_MACHINE_IP` rewrite like the other local service URLs.
`wallet-mobile/src/config.ts` turns the selection into one `OXIDE_ENV_OVERRIDE` profile and feeds
that single value to **both** the release guards (via `resolveOxideEnvProfile`'s override arg) and
the runtime `ContractService` (set on `contractServiceOptions.oxideEnvProfile` in
`app/_layout.tsx`), so the guarded URL and the fetched URL can never diverge. Under a config profile
the pointer comes from the served version instead, and the same single-value rule is what makes that safe: the
boot gate seeds `setOxideEnvProfile`, and every canonical consumer — the address overlay, the
manifest-tuple loader, Registry tag resolution, a1 onboarding, and the migration's canonical side —
reads `getOxideEnvProfile()` rather than importing the constant, so a profile cannot move one and
leave the rest on another stack. An explicitly chosen `EXPO_PUBLIC_OXIDE_ENV`/`_VERSION` still wins
over the served version. `dev.json` and local
`sandbox.json` are blocked from a release binary unless the local-smoke escape hatch
`EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set (§5.4). On **mainnet** the profile is
env-supplied rather than defaulted:
`EXPO_PUBLIC_OXIDE_{MANIFEST_URL,VERSION,EXPECTED_GIT_SHA}_MAINNET` feed the same override arm, and
the manifest is validated against the strict prod schema with a fatal same-sha `gitSha` (§3.2.1) — a
wrong/partial mainnet manifest fails closed at boot rather than degrading to empty rows with real
funds. Which network a build targets is `EXPO_PUBLIC_NETWORK`, and the mainnet arm additionally
requires `EXPO_PUBLIC_ENABLE_MAINNET=true` — a shipped testnet build carries all mainnet code gated
off (§5.7).

#### 3.4.1 On-device PXE bootstrap

`packages/mobile/wallet-mobile/app/_layout.tsx` (RootLayout → ProfileBootGate → PXEInitializer).
`ProfileBootGate` is the config-profile seam (§5.3) and sits **above** `ObsidionCoreProvider` rather
than inside it, unlike `PXEInitializer`: the provider takes `contractServiceOptions` and
`networkConfig` as its own props and constructs the service on its first render, adopting an
existing one thereafter, so options arriving on a later render would never reach it. The gate
resolves the profile named by `EXPO_PUBLIC_CONFIG_PROFILE_URL`, seeds the oxide accessor, and
only then mounts the provider with `source: "profile"` and the version's `nodeUrl`; while it resolves,
no PXE and no node client exist, so a failed profile cannot start a wallet against compiled-in
defaults — and an unset URL is itself a fatal, retryable boot error, the wallet's only address
source being the document. Because the release guards run at module scope and cannot see an async-resolved pointer,
the gate re-checks the resolved version against the same invariants — no dev manifest in a release
build, a parity-verified stream, a pinned mainnet `gitSha`. Mainnet keeps requiring its baked oxide
manifest pointer even under a profile: the frozen v4 exit reads that pointer, no served version supplies it,
and its absence is silent rather than loud (the exit would fall back to the frozen generation's
staging address-registry and resolve another deployment's enclave). Only the baked node URL stands
down there.

```ts
const { simulator, prover } = getGenerationToolchain(manifestCanonicalVersion()) // JSI Rust → Barretenberg C++
const store = await createStore("pxe_data", { dataDirectory }) // SQLite (op-sqlite)
await initializePXE({ prover, store, simulator, pendingTxStore, masterKeyProvider })
```

The native `{simulator, prover}` come from `generationToolchain.ts`'s registry, which binds the real
JSI classes to each generation marked `GENERATIONS[].nativeRuntime` — reading that entry's
`nativeHandles` to pick the right per-generation native image — and registers a **fail-loud stub**
for any generation without a packaged fork. Both v4 and v5 are now `nativeRuntime` (their forks ship
side by side — see the native packaging below), so each `getGenerationToolchain(version)` binds its
own image; a future generation added without a fork would throw a clear "not packaged" error at the
toolchain lookup rather than handing back the wrong version's classes and dying later at PXE init
with a cryptic node RPC mismatch (`aztec_getL1ContractAddresses` on a 4.3.0 `node_*` node). The v4
PXE is built by driving the v4-origin `sdk-mobile-v4` create path (whose `@aztec/pxe` resolves to
4.3.0 via `generationV4Resolver`) — front-core's `@aztec/pxe` import is type-only.

**Dual-runtime native packaging.** Each of the three native tools ships as two distinct dynamic
frameworks — `BBRN_v4/v5`, `ACVMRN_v4/v5`, `NoircAbiRN_v4/v5` — built by each package's
`Scripts/build-generations.sh`. They have distinct install names (`@rpath/ACVMRN_v4.framework/…` vs
`…_v5…`) and **v-suffixed C symbols** (`bb_circuit_prove_v4` / `_v5`, all 50 bb exports), so both
generations link into one binary with no symbol collision. The Podfile links them as six pods:
acvm/noirc are one TurboModule pod per generation (`acvm-rn-v4`, `acvm-rn-v5`, `noirc-abi-rn-v4`,
`noirc-abi-rn-v5`), each installing a JSI global (`__acvmnativeV4/V5`, `__noircabinativeV4/V5`); bb
is a single Nitro module (`bb-rn`) hosting exactly two proving HybridObjects, `BBRNV4` and `BBRNV5`
— `nitro.json` registers no unsuffixed box. The generation-agnostic default lives in JS instead:
`bb-rn.js` holds an ambient handle name (`BBRNV5` at rest) that `setBbGeneration` flips, and any
consumer constructing `Barretenberg` without an explicit name binds to whichever generation is
currently active. That indirection exists because upstream `@aztec/pxe` / `@aztec/stdlib` and the
foundation fork reach bb through `BarretenbergNative.initSingleton()` with no generation context —
poseidon2/pedersen/schnorr are generation-agnostic, but `vkAsFieldsMegaHonk` (the MegaHonk
VK-to-fields step in kernel proving) is **not**: its VK size differs per bb version, so a v4 VK must
be hashed on v4 bb. The toolchain lease is what keeps that binding stable for the duration of a job
rather than only at its start. The pod vendors both frameworks. No unsuffixed single-runtime pods
remain — the old static-lib `-force_load` `post_install` hack is gone since dynamic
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
`generationStorePrefix`). Before opening the live store, boot adopts (renames, never copies) a
pre-generation-prefix `${network}_pxe_data` store to the **pre-prefix lineage** generation's prefix
— the oldest `GENERATIONS` entry (`prePrefixLineageVersion`), which post-cutover is the frozen
generation — so an install-over from a pre-prefixing build feeds migration detection rather than the
canonical PXE. Migration detection (`makeHasLocalState`) probes the prefixed store and, for the
lineage generation, falls back to the unprefixed name; probes are existence-checked before any
sqlite open, since op-sqlite creates missing DBs and a probe-created file would permanently trip the
adoption no-op guard.

The encrypted `PendingTxStore` and `TxRaceStorage` use `EncryptedStorageAdapter` +
`MskDerivedCryptoProvider`, which derives the storage key from the unlocked master secret key.
`TxLifecycleService.attach` wires `provingProgress` events into the React UI and resumes any pending
transactions and races from the previous session.

In test mode the auth service is `TestAlphaAuthService` + `TestModeAsyncStorageMasterKeyVault`
(plain AsyncStorage, ECDSA K256). In production it's `MobileAlphaAuthService` → `SecureKeys.*` JSI
bindings → iOS Keychain (Face-ID-gated, device-passcode fallback).

`PXEInitializer` warms the master-secret cache eagerly: right after the auth-service singleton is
constructed (and after the cross-mode test-residue guard) it fires a fire-and-forget
`authService.getSecretKey()`, gated on `AccountStorage.hasAccount()`. Reading the
`[.biometryAny, .or, .devicePasscode]`-protected MSK Keychain slot is what triggers the unlock
prompt (Face ID, or device passcode as fallback), so warming it here surfaces the unlock prompt at
the **start** of the loading screen — concurrently with the slow `createStore` / `initializePXE`
work — instead of lazily in `useAccount` (`getAccountContract` → `getSecretKey`) _after_ PXE init
resolves, which previously made the prompt appear near the end of boot. The warm-up is
correctness-safe because `MobileAlphaAuthService.get()` is the same process-wide singleton
`useAuthenticator` later hands to `useAccount`, and `getSecretKey()` caches the MSK plus de-dups
in-flight reads — so the later `useAccount` read (and any encrypted-store consumer that races it)
collapses onto the one Keychain round-trip and never re-prompts. It is called on the singleton
directly (never via the `useAuthenticator` React hook) to preserve the FIX-CRIT1 auth↔wallet↔PXE
boot-deadlock guard, gated on `hasAccount()` so a fresh-install / onboarding device never prompts,
and on unlock cancel (Face ID or passcode) `getSecretKey()` resolves `undefined` (it does not throw)
leaving the cache cold so `useAccount`'s existing `retryUnlock` path re-prompts unchanged.

#### 3.4.2 SwiftUI native screens via Expo Modules

UI is SwiftUI hosted by Expo Modules, not React Native components. Each screen is five files:

```
ios/Bridge/Native<Name>Module.swift         // props + events DSL
ios/Bridge/Native<Name>ExpoView.swift       // instantiates VM, hosts UIHostingController
ios/Screens/<Section>/<Name>ViewModel.swift // ObservableObject, colocated with ContentView
ios/Screens/<Section>/<Name>ContentView.swift // SwiftUI view + #Preview blocks
index.ts                                    // requireNativeViewManager + TS interface
```

ViewModels are _never_ defined inside ExpoView files — that is what lets
`modules/native-ui/PreviewApp/` compile screens for Xcode SwiftUI Previews without pulling in
`ExpoModulesCore` (which would crash the preview respawner). A migration helper exists; the
convention is enforced socially. The same Expo-free boundary is what lets
`modules/native-ui/Package.swift` expose those five folders as the `NativeUIKit` SPM library
(resources via `Bundle.module`, production podspec untouched), consumed by
`modules/native-ui/StorybookApp/`, a StorybookKit catalogue app that auto-collects the module's
named `#Preview` declarations at runtime; see `modules/native-ui/README.md`.

Screens are layered with `StyleSheet.absoluteFill` in tab pages; navigation state lives in React,
rendering is in SwiftUI.

The bottom tab bar is Expo `expo-router` **`NativeTabs`** (the native iOS tab bar — the liquid-glass
pill renders natively on iOS 26+). Its glass material follows the trait collection, not the
`blurEffect` prop, so the app is pinned dark app-wide (`UIUserInterfaceStyle=Dark` / Expo
`userInterfaceStyle: "dark"`) — that keeps the bar, and every other system surface (keyboards,
alerts, share sheets), dark under a light-mode device; the app's own colours are all hard-coded dark
regardless. It shows four tabs that each navigate to a real screen: **Home** (`index`), **Send**
(`payments`, the existing "New payment" landing), **Receive** (`receive`, the new "Receive money"
page), and **Activity** (`activity`, a real tab since the 2026-07-16 UI review surfaced it from
behind the Home header's history icon, which remains as a shortcut). This replaced an earlier custom
SwiftUI glass-pill overlay (`NativeTabBarView` → `TabBarContentView`/`TabBarShell`, mounted over a
JS `Tabs` navigator with `tabBar={() => null}`) once Send and Receive became real pages instead of
modal launchers — the custom bar existed only to backport the iOS-26 look and to support
modal-launching tabs, both now moot. `NativeTabs` cannot host a hidden-but-navigable tab (a `hidden`
trigger throws on navigation), so **Profile and Settings are promoted out of the `(tabs)` group into
the root `app/_layout.tsx` Stack** — they're pushed _over_ the tabs (reached from the Home header:
avatar → Profile, bell → Notifications), and `UserProfileProvider` / `BottomSheetProvider` were
lifted to the root layout so those screens can still read them. Profile gained a nav-bar back
chevron (a new native `onBack` event → `router.back()`) now that it no longer relies on the overlay
bar to exit. Activity lives at `app/(tabs)/activity.tsx` (its ViewModel now split into
`Screens/Activity/ActivityViewModel.swift` per the ExpoView convention), hides its nav back chevron
as a tab (`showBack: false`), and gained pull-to-refresh with a visible native spinner: the shared
`PullToRefreshAnchor` + `isRefreshing`/`onRefresh` bridge props, following Home's pattern. The
unfunded Home leads with a "Get your first funds in / Receive funds" card that navigates to the
Receive page; the funded Home shows the transactions list. The Send and Receive pages are one shared
React screen, **`PaymentLandingScreen`** (`src/components/`), parameterised by a
`variant: "send" | "receive"` prop threaded into `NewPaymentContentView` (a new native `variant`
prop): the contact picker — search + recent contacts + "view all contacts" (`NativeContactsView`) +
tap → `NativeContactDetailView` chat — is identical, and the variant only switches the title ("Send
money" vs "Receive money") and the bottom section. Receive shows an "Other ways to receive money"
pair (each icon in a 48pt purple→cyan gradient circle): "From an Ethereum address" → the onchain
(stealth) deposit flow, and "Via payment link" → the **Receive-money-via-link flow** (below — a
requester-side payment-link surface, NOT the send-side escrow paylink); Send mirrors it with an
"Other ways to send" pair in the same gradient-circle chrome — "Via payment link" → the redesigned
**Send-money-via-link** escrow flow directly (the create form, §3.4 send-paylink paragraph below)
and "To an Ethereum address" (the `icon-wallet-line` glyph) → the L2→L1 withdraw flow directly (the
recipient picker, §3.4 withdraw paragraph below) — having dropped the legacy "Claim payment link"
card and the "Coming soon" (Bank transfer / Pay to email) section; the search placeholder is "Search
@tag" in both variants. Across the receive flow contacts share one identity treatment: a per-tag
colored gradient initial avatar (`AvatarPalette`, a Swift mirror of `avatarColorsForTag` so a
contact's colour matches across surfaces), the bold `@handle`, and a muted `.zk.money` / `zk.money`
line (headers split the full `@<tag>.zk.money` the way `HomeTopBar` splits the user's own handle).
This drives the contact rows (`ContactRowView`, shared by Receive recents + the Contacts list), the
contact-detail and request-amount headers, and the "Request from" identity cards. The Contacts list
adds a top-right purple→cyan gradient QR-code button (the exact Figma `icon-qr-code-line` glyph,
`onShowMyCode`), uses the placeholder "Search @tag", and the recents link reads "View all contacts".
Both the Send/Receive picker and the full Contacts list resolve an unsaved @tag the same way: when
the search query has no exact local-contact match they debounce a `resolveTagViaRegistry` lookup
(`useInlineAddContact`, `onResolveTagRequest`) and render an inline panel that steps "Looking up
@tag…" → "Add @tag as a new contact" (on a hit; tap saves the cached address and opens the new
contact's chat) → "No user found for @tag" (on a miss). The two surfaces run independent
`useInlineAddContact` instances since both native views are mounted at once. `useContactsDirectory`,
`useAddContactSheet`, and `useInlineAddContact` are front-core shared hooks (Registry tag resolution
injected per platform; the add pipeline rejects duplicates and the user's own tag); the mobile
wrappers add tab-focus refresh, the SwiftUI `contactsJson` derivation, and the app's Registry
binding. Both amount screens (`NativeContactAmountFlowView`) are now the same single glass card — a
pill over a signless amount ("$0" muted → typed value white) under the stacked contact header:
`FlowMode='request'` shows a mirrored "Request" pill, and `'send'` shows a non-mirrored "Send ↗"
pill with a `Balance: $X` / `MAX` row above the card. Overspend gating rides a `balanceLoaded`
bridge prop (assets-fetch completion from `useBalance`, so a genuine $0 account still gates rather
than hiding behind a never-loading asset): while the balance is unknown the CTA stays active and a
tap rides the send-readiness wait below, and once loaded any amount above the balance paints the
amount pink, shows a "You don't have enough balance." helper leading-aligned beneath the balance
row, and disables the CTA. The CTAs read "Request money" / "Send money". On both screens the bottom
action tray (the CTA + quick-fill chips) rides a rounded-top solid panel (`AppTheme.background`, top
corners only) that is shown only while the amount field is focused — it rises from the keyboard;
when the field is unfocused the panel fades out and the CTA floats on the screen with no surface
behind it. The chips are flat (non-glass) pills, and the amount keeps the same 50pt size whether or
not the field is focused (the focused `TextField` drops `minimumScaleFactor` so it no longer shrinks
below the unfocused `Text`). The legacy Receive-options sheet (`NativeAddFundsSheet`) is retained as
transitional code — it still backs the Home "Deposit" quick-action. The custom `NativeTabBarView`
bridge was removed in the unused-screen cleanup, but its `TabBarShell`/`TabBarContentView` SwiftUI
views are kept because several screens' `#Preview` blocks still reference them to reproduce the
overlay at preview time. The request-funds chain reuses the Payments-route surfaces
(`NativeContactsView` → `NativeContactDetailView` chat → `NativeContactAmountFlowView` request,
`FlowMode='request'`). Both confirm sheets (`ContactConfirmationSheet`) now share one layout (a
circular back-chevron pinned leading + a centered "Confirm request" / "Confirm details" title + a
"Request from" / "Send to" `@tag.zk.money` row wrapped in a purple→cyan gradient border + a
Date/Fees/Estimated-time/[divider]/Amount table + a "Confirm & request" / "Confirm & send" CTA), via
the shared `sheetHeader` / `confirmBody` / `recipientCardBackground` — the old send From/To
party-card layout (and its centered "Transaction confirmation" header) is gone. The modal is a
floating custom overlay (a `sheetSurface` card with 24pt corners over a dimmed scrim — the
onboarding look) drawn in `ContactAmountFlowContentView`, NOT a system `.sheet` (see the
sheet-chrome paragraph below for why iOS 26 forces this). Because a custom overlay has no built-in
swipe-to-dismiss, the card re-implements it: a downward drag follows the finger (the scrim lightens
as it moves) and dismisses past a distance/velocity threshold, else springs back — gated to the
confirm step so a drag can't tear the modal off mid-proving. Amounts render signless and
decimal-trimmed ("$10", not "$10.00"). Tapping "Confirm & request" persists the request and returns
to the chat immediately — no undo window, no success screen: `usePaymentFlow` calls
`addOutgoingRequest` and the "Requested" bubble appears, while the confirmation sheet dismisses
(only the send flow uses the `.sending` step). The request is requester-side/local; delivery to the
requestee over XMTP (`RequestDelivery.announce` → `RequestBroadcaster`) fires in the background,
independent of the local row. Tapping the resulting "Requested" chat bubble opens the request-detail
sheet (the `ContactChatDetailSheet` `.outgoingRequest` variant): a "Requested" pill + the signless
amount + a "Request from @tag.zk.money" card with a purple→cyan gradient border + a Date / Fees /
Transaction ID / Status (Pending, gold dot) card + a "Cancel request" destructive action. The four
request/transfer detail variants (`.outgoingRequest`, `.receivedTransfer`, `.sentTransfer`,
`.declined`) now share one unified body — the large in-sheet avatar was dropped in favour of a
gradient-bordered identity card (labelled "Request from" / "Receive from" / "Send to"), and the
Transaction ID row (with an external-link icon) is shown across all of them. The chat renders the
request lifecycle: an outgoing request is a purple→cyan gradient "Requested" bubble while `pending`,
becomes a "Received" bubble when `fulfilled` (the contact paid → the requester received the funds,
mapped to `received-confirmed`) or a strikethrough "Declined" bubble (a red "✕ Declined" pill) when
`declined` (the `declinedRequest` role). These terminal states are driven by the local
`RequestStorage` status, now transitioned by the delivery layer (§2.3 payment-request paragraph):
when the requestee pays, the payer signals `request-fulfilled` and the requester's row flips to
Received; a decline signals `request-declined` and renders the Declined bubble. The payment also
arrives as the transfer itself (same tx hash — §2.3): once that incoming transaction renders in the
chat, `buildChatMessages` drops the fulfilled request row (matched on `fulfillmentTxHash`) so the
payment shows once; until the transfer lands, the request bubble is the interim "Received" record. On the payer's side, a fulfilled incoming request maps to `request-paid` — web renders it as a green "You paid" bubble (unsigned amount, check icon) next to the send transfer; mobile drops the role, since the send transfer already shows the payment. Web Home also lifts pending incoming requests out of the transactions list into a purple-outlined "You owe" card whose sheet offers Decline / Send.
The declined bubble is now tappable and opens a declined-detail sheet (the new `.declined` variant:
a red-tinted "Requested" pill + strikethrough amount + the "Request from" card + Date / Fees /
Transaction ID / Status (red "✕ Declined", an X glyph rather than a status dot) + a "See all N
transactions" footer). Tapping a "Received" bubble opens the received-transfer detail (the
`ContactChatDetailSheet` `.receivedTransfer` variant — onchain deposits keep the legacy From/To
layout via `.transfer`): "Received" pill + the signless amount + the gradient-bordered "Request
from" card + a Date / Fees / Transaction ID / Status (Completed, green dot) card + a "See all N
transactions" footer that navigates to Activity (the `onSeeAllTransactions` bridge event).

**Send readiness (ULT-391 screen 21).** `startSend` never surfaces a bare service-unavailable alert.
Its one fast-fail invariant is `!flowContact` (reset to the amount step); missing account/token
services are treated as still-initializing: `startSend` mints its attempt token first, then polls a
latest-value ref of `{obsidionAccount, tokenService, sendToken}` (250ms, up to 15s), bailing
silently if the user cancels the attempt, and on timeout routes into the confirm sheet's existing
`failed` state with retryable copy ("Your wallet is still getting ready. Please try again in a
moment."). The pipeline also has no dependency on a loaded `boldAsset`: token identity comes from
`resolveAssetConstants(NETWORK).DAI` plus `tokenService.tokenAddress`, and the lazy-start
speculative-prepare arm gate drops its balance dependency (the prepare fingerprint's asset component
is the constant `WALLET_TOKEN_SYMBOL`), so speculation is not blocked by a slow balance fetch. Upstream,
front-core `useAsset` retries a failed init with exponential backoff (4s doubling to a 60s cap) and
re-drives the first asset load on retry, so one rejected init cannot leave `tokenService` or the
balance empty for the rest of the session; a failed asset refresh keeps the last known assets
instead of fabricating an empty list. Cold start gets the mirror-image treatment: `BalanceStorage`
is a `RecordStorage`-backed store of `{scope, tokenAddress, balance}` records (it migrates the
legacy flat `{ "scope:token": raw }` blob once on first load), so `useAsset` hydrates it through
the shared `useCachedRecords` read (§3.3) and a fill-only effect derives the cached records into
assets (account read from `AccountStorage` — no wallet/PXE needed, re-running when the network
loads so no init ordering can skip it). A returning user sees their previous balance instead of $0
while the first on-chain fetch is in flight; cached values only fill an empty asset state and the
fetch — the sole live writer — always overwrites, and a fresh install (nothing cached) keeps the
loading state rather than showing a fabricated $0. Records are scoped
`${network}:${account}` per token so a repointed build or account change can never surface another
scope's balance (the contract-reset flow that clears stale state is user-confirmation-gated, so
hydration can't rely on it having run). Cached values are display-only: `useBalance().assetsLoaded`
reflects `liveAssetsLoaded` — set only by a successful on-chain fetch — so overspend gating treats
a hydrated balance as unknown, and the init-failure retry keeps re-driving until a live fetch
lands; `useBalance().balanceKnown` is the display gate, so a
loading placeholder never sits over a balance the cache exists to show — but it is satisfied by a resolved asset or a completed live fetch, NOT by the mere presence of cached rows, because an ambiguous cache the selector declined to resolve would otherwise surface as a confident $0.

**Which asset is "ours" is decided by address, not by symbol.** `selectWalletAsset` (front-core `utils/tokenIdentity`) matches the active `oxideToken` address, because a retained row from a previous token address carries the same display symbol as the live one — symbol matching leaves the choice to list ordering, which is how a stale address and its decimals can end up funding a paylink. The cache hydrates before the wallet knows that address, so with none supplied the selector resolves a lone candidate and otherwise returns null; guessing there can pin a stale balance on screen for as long as init keeps failing. `TokenService.tokenAddressOrNull` exists for these render-path reads, since `tokenAddress` throws when unset and optional chaining does not guard a throwing getter.

**Display identity comes from the asset constant, not from the persisted row.** `createAssetWithBalance` takes name, symbol and logo from the constant while keeping the row's address, decimals and balances — so a stored row can never put its own copy of the ticker on screen. Records written under a previous ticker are **not** resolved: the wallet is pre-release, so a stale row renders its old symbol until the install is cleared, and adding a compatibility layer for users who do not exist would be carrying weight for nothing. The one thing repaired in storage is stale decimals on the active token's row: decimals are arithmetic and the row's value legitimately wins downstream, so a wrong one has to be fixed at the source rather than papered over at render. A row carrying a superseded symbol is deliberately left alone. It misses the asset table and drops out of cold-start cache hydration, so such an install shows the loading state until each session's first live fetch instead of a cached figure — the live balance itself is unaffected. The wallet is pre-release, so that is accepted rather than carrying a migration for it.

The **transaction list** — the Home recent-activity card (`HomeTransactionsCard`) and the
full-screen `ActivityView`, both rendering one shared `ActivityListRow` — was redesigned to the
Figma (7645-4203 Home Transactions / 7645-4792 Home Pending / 7649-5548 Activity); this milestone is
**visual-only**, wiring the transaction kinds that exist today (sent / received / paylink-send /
deposit / withdraw) while building the row + Pending structure so money requests slot in later
(delivery is still deferred — requests live only in the per-contact chat, §2.3, not yet aggregated
into the feed). The per-row **kind chip** (the old `TransactionKindChip` "Received / You sent /
Deposit / Withdrawal" capsule under the amount) was dropped: direction is now conveyed by amount
colour alone (sign-driven — incoming `+` is `accentGreen`, outgoing `−` is `primaryText`, so the
colour stays correct for every kind incl. requests) plus the avatar, and replaced by a **trailing
status badge** rendered only on unsettled / actionable rows — a subtle `colour@3%` pill with the
Figma clock glyph (`ClockIconShape`): gold (`accentGold`) for a money request's "Owes you" / "You
owe", orange (`#EE9B4E`) for a generic "Pending", and text-only `accentPink` "Failed" / grey
"Cancelled" / "Replaced" for terminal non-success states. The row's secondary line is now **always
the timestamp** (the old phase-indicator subline folded into the badge). Avatars gained two
**brand-gradient glyph** variants (`HomeTransactionAvatar.linkGlyph` / `.walletGlyph`, decoded from
new `"linkGlyph"` / `"walletGlyph"` DTO avatar types): paylink rows render the `ChainLinkIconShape`,
bridge deposit / withdraw rows the `icon-wallet-line` glyph (white in the purple→cyan circle),
replacing the prior contact-letter / blank-gradient avatars — and a deposit's counterparty is now
the linked wallet name (e.g. "Rainbow", falling back to "Stealth deposit"). Paylink rows are titled
**"Sent via link" / "Received via link" / "Refunded via link"** (create / claim / refund — replacing
the old "Paylink (flavor)" labels, per Figma 7693-7508), and a created-but-unclaimed paylink carries
the orange **"Pending"** badge (and is included under the Pending tab / filter) until it is claimed
or refunded. Every row now shows a **signed fiat** amount (`transformTransactions` formats receives
as `+$…` too, falling back to a 1:1 USD rate when `tx.token.price` is unset, the same assumption the
bridge rows make); a received row with no resolvable sender is labelled **"Private Money"** (a new
`resolveReceiveCounterparty`) with a matching letter avatar rather than a bare address, and a
received row whose sender is the **zero address** (a token mint) is labelled **"Faucet"** with its
own letter avatar — a zero-address guard at the head of `resolveReceiveCounterparty` (and the
parallel `displayFrom` in `TransferReceiveNotificationProducer`) catches both the 64-hex Aztec zero
and the 40-hex Ethereum-style zero via the shared `isZeroAddress` helper (`@obsidion/front-core`),
so a mint never surfaces as `0x000…` on the row, in the tx-detail sheet (which passes the row's
`counterparty` through), or in the receive notification. The `ActivityView` filter chips are
**Received / Sent / Requests / Links / Pending** — deposits fold into Received and withdrawals into
Sent; **Requests** matches contact money requests (`incomingRequest` / non-link `outgoingRequest`)
and **Links** matches paylinks and link-shared requests (`outgoingLink` plus any row carrying the
chain-link glyph — the discriminator that splits a link-shared request from a contact one, since
both project to `outgoingRequest`). The Home card's **"Pending" tab** was broadened from
bridge-deposits-only to **all unsettled items** (pending P2P transfers from the merged feed plus the
live in-flight deposits / withdrawals; request / paylink-awaiting-claim rows slot in once wired) and
keeps its count badge. The two Home tabs are **mutually exclusive**: a pure helper
`splitHomeTransactions(merged, inFlightDeposits, inFlightWithdrawals)` (in `app/activity.tsx`)
partitions the merged feed so the **"Transactions"** tab shows **settled rows only** (capped to the
most-recent few via a `settledLimit` arg, default 5) — it excludes any merged row whose `id` appears
in the pending list (pending transfers and in-flight bridge rows share their `id` with the merged
feed), fixing an earlier double-show where a pending tx appeared under both tabs; during the
in-flight transformer's ~1.5s terminal-flash window a just-completed bridge row stays under Pending
only and reappears under Transactions once the flash lapses. A funded user with no settled history
yet (e.g. only an in-flight deposit) now sees a "No transactions yet" empty state on the
Transactions tab rather than a blank list. The inline two-button action row (`Cancel` + `Remind` /
`Send` / `Share`, styled per Figma) has its bridge plumbing wired end-to-end:
`NativeHomeTransactionDTO.actions?: NativeTransactionRowActionDTO[]`
(`{id, title, style: "neutral" | "gradient", icon?: "share"}`) decodes
(`NativeHomeTransactionMapper`) into `TransactionRowAction` (an optional `ShareActionIconShape`
leading glyph — traced from the Figma `share-forward-2-line` vector — renders for `icon: "share"`),
and a tap fires `onTransactionAction({id, actionId})` on both `NativeHomeView` and
`NativeActivityView`; a new `outgoingRequest` kind (a money request the user sent, projecting to
`transferSent` in the detail-sheet kind maps and folding into the Pending filter alongside
`incomingRequest`) rides the same DTO. The row still renders empty in practice until a later
milestone's row-builder populates `actions` at runtime — this milestone is the wire format only. The
per-transaction **detail sheet is unchanged** this round (it keeps its own kind-driven status pill —
see the sheet-chrome paragraph below).

The Receive page's "From an Ethereum address" card opens a dedicated
**Receive-from-an-Ethereum-address flow** — a redesign + re-ordering of the existing onchain deposit
flow that reuses its real SIPA backend wholesale (`useWalletConnect` → Reown AppKit / Coinbase MWP /
viem / EIP-681, `resolveSipaAddress`'s fresh single-use SIPA address, and `SIPADepositStore` phase
tracking advanced by the always-mounted Home `useSIPADepositFlow` sync loop) while re-drawing the
screens to match Figma. It is **additive** (product decision, 2026-06-18): the new screens are wired
only to this Receive entry, and the legacy deposit flow (`useDepositFlow` on Home —
`NativeConnectWallet` / `NativeWalletDetail` / `NativeManualTransfer`, reached from the Home
"Deposit" quick-action and the Home `useDepositFlow` wallet-thread "Deposit again" CTA) is left
intact, so the two eth-deposit UXs coexist until a later unification. The first screen,
**`NativeReceiveEthAddress`** (frame 7406-7052), inverts the old ordering so the one-time-address
screen is the entry and the wallet picker becomes a card on it (not the entry): a purple→cyan
"Private by default" gradient card (a bundled shield-eye illustration + "this address can't be
linked to your @tag"), a card showing the fresh single-use SIPA address (truncated first 8 + `...` +
last 6) beside an inline copy button (a real button riding the same first-tap warning gate as the
big Copy) and a regenerate button (`onRefreshTap`, re-resolving a fresh single-use address via the
existing CCIP path; the abandoned record stays watched by the deposit sync loop), with Token
(DAI) + Network (Ethereum) rows, a glass **Share** + gradient **Copy** pair, an "or" divider, a
"Connect your mobile wallet" card (→ the wallet picker), and an "Additional information" section.
The three one-time-address warnings (Risk of loss / changes every time / keep single use) live in
one reusable `OneTimeAddressInfoCard` shared between this section and the first-tap warning sheet
(frame 7458-8078, `OneTimeAddressWarningSheet`). That warning sheet — an alert glyph + "This is a
unique one-time address" + the shared info card + a "Got it!" CTA, presented through the homogeneous
`floatingSheet` chrome — is gated natively inside the screen: the first Copy/Share/Connect tap opens
it (once per screen session) and the originally-tapped action proceeds on "Got it!" (the seen-once
flag is in-memory, not yet persisted across launches). There is **no 5-second undo window** in this
flow (a second product decision): an L1 transfer signed in the external wallet broadcasts
immediately and can't be aborted, so "Confirm & Send" hands off to the wallet at once — frame
7585-11244 (Cancel 5s) and the in-progress "Cancel transaction" affordance are dropped, while the
received-transfer detail still shows an in-progress (gold spinner) → completed (green) status. The
wallet picker (frame 7522-5521) is a dedicated `NativeReceiveWalletPicker` — it reuses the shared
`WalletItem` model + the real WalletConnect / EIP-681 connect backend, but renders gold "Recent"
badges, lists WalletConnect as a normal row, and drops the "Transfer manually" button, so the legacy
deposit-flow `NativeConnectWallet` picker stays untouched. The amount-entry screen (frames
7585-11042/11092) is a dedicated `NativeReceiveEthAmount` — it reuses the deposit flow's
`AmountChipRow` + balance parsing from `WalletDetail` but with the Figma receive layout: a
connected-wallet nav header ("Rainbow" + truncated address + a gradient wallet badge), a Balance/MAX
row, a small "Receive" `LiquidGlassPill` over a signless amount (`$` white, digits dimmed at zero),
the Token/Network card, and a "Send money" CTA + flat quick-amount chips. Amount entry uses the iOS
**decimal-pad keyboard** (the `TextField` + `@FocusState` focused/unfocused overlay shared with the
L2 `ContactAmountFlow` send screen) instead of the custom `NumpadView`, so the two amount surfaces
read identically; the CTA + chips ride a rounded-top `AppTheme.background` panel that rises with the
keyboard and fades when it is dismissed. All SwiftUI amount inputs accept both `.` and `,` decimal
separators — the decimal-pad keyboard inserts the device locale's separator, and `NumpadView`'s
decimal key shows/inserts it. Shared helpers in `NumpadView.swift` (`parseAmount` /
`canonicalAmountText`) do the parsing, and every amount string emitted across the bridge to JS is
dot-canonical. The Confirm-details sheet (frame 7585-11142) is `ReceiveConfirmSheet`, presented
inline on the amount module via `floatingSheet`: a back-chevron + centered "Confirm details" header,
a purple→cyan-bordered "Receive from `<addr>`" row, a Date/Fees/Estimated-time/[divider]/Amount
table, the Token/Network card, and a "Confirm & Send" CTA that hands off to the external wallet
immediately (no 5s window). The received-transfer detail (frames 7585-11350/11455) is a dedicated
`ReceiveDetailSheet` (hosted by `NativeReceiveDetail` as a scrim + bottom-anchored card): a
"Received" pill + the amount + the "Receive from `<addr>`" card + a
Date/Fees/Estimated-time/[divider]/Status row + the Token/Network card. The Status shows an
in-progress gold spinner with a remaining-time string, resolving to a green "Completed" — or a red
"Failed" on a `failed`/`recoverable`/`recovered` deposit (none of which complete the receive on
their own) — driven by the shared `SIPADepositStore` record's phase (`claimed` → completed); per the
skip-5s decision there is no "Cancel transaction" button. The flow is wired by `useReceiveFromEth`
(an additive sibling of `useSIPADepositFlow` that reuses the same real SIPA backend —
`resolveSipaAddress`, WalletConnect `connect` / `sendErc20Transfer`, the Coinbase EIP-681 deeplink,
and `SIPADepositStore` — in an address-first order, resolving a fresh single-use SIPA address on
open and holding it in hook-local state (`sipaAddress` + ref), then passing it **explicitly as the
recipient** to `sendErc20Transfer` / the EIP-681 URI so a wallet-switch disconnect or the concurrent
Home flow can't misroute or fail the deposit. It enforces the same `depositFee` floor before
sending, writes a `resolved` record on resolve and flips it to `funding` on the send (the WC receipt
then confirms `funded`/`failed`), and — deliberately not running its own discovery/sync loop —
relies on the always-mounted Home `useSIPADepositFlow` loop to advance the shared record through
`broadcast` → `sweeping` → `claimed`) and a `ReceiveFromEthNative` wrapper that hosts the four
native screens in an `address → picker → amount → detail` step machine behind a `visible` /
`onClose` surface (mirroring `SendFundsLinkNative`). The wrapper renders the steps as a push/pop
navigation stack rather than a single visible screen: each `ModalContainerView` screen stays mounted
in place beneath the ones above it (strictly increasing `zIndex`, only the top screen interactive),
so a forward step slides the new screen in over the current one and a back step pops the top screen
off to the right to reveal the previous screen already sitting underneath — instead of tearing the
current screen down to the bare Receive page and then re-animating the previous one in (which left a
one-frame gap where the Receive page flashed through). Back navigation flips the React step
immediately and lets `ModalContainerView`'s `isVisible` drive the slide, rather than each screen
running a manual self-dismiss delay. The flow has two entries, both flipping
`setReceiveEthVisible(true)` and mounting the wrapper: `PaymentLandingScreen`'s
`onPaymentMethodTap("ethereum-address")` (the Receive page's "From an Ethereum address" card) and
the `NativeContactDetailView` "Deposit" button (`onDeposit={handleContactDeposit}`, shown for a
saved `ethereum-l1` contact beside "Withdraw"); the Home SIPA deposit flow (`useSIPADepositFlow`)
and its entry points (the Home "Deposit" quick-action and the wallet-thread "Deposit again" CTA) are
untouched. Because this flow lives on the **non-default Receive tab** while an external wallet
re-foregrounds the app via the bare `zkmoney://` redirect — which expo-router would otherwise
resolve to the default Home tab, stranding the user off the flow (the bug was masked on the legacy
flow, which lives _on_ Home) — the WalletConnect connect — and the send, which re-foregrounds the
wallet again — arm a module-global flag (`src/wallet/pendingReceiveEthReturn.ts`) that
`app/+native-intent.tsx` reads as a **non-consuming peek within a TTL** (one send round-trip yields
several `zkmoney://` returns — session approval, then the chain switch + the transfer signing — so a
single-consume would only catch the first) to redirect those returns to `/receive`, where the
still-mounted overlay resumes at the amount/detail step. The flag is scoped to this flow alone: it
is disarmed when the flow (re)opens or closes **and when the Home deposit flow opens** — so an arm
the user abandoned (e.g. cancelling in the wallet and returning via the iOS app-switcher, which
fires no deep link to consume it) can't hijack the Home flow's identical `zkmoney://` return — with
the TTL as a final backstop, so the Home deposit flow still lands on Home. New bundled assets follow
the exact-Figma rule: template SVG glyphs
`icon-{file-copy,coins,reset-left,question,alert,share-forward-2,shield-check}-line` plus rasters
`privacy-shield-eye` / `eth-network-icon` / `wallet-walletconnect` / `wallet-coinbase`. `WalletItem`
carries an optional `logoName` (a bundled asset-catalog name): when set the picker row renders that
asset instead of fetching the remote `imageUrl` — used for the synthetic WalletConnect row and for
Coinbase, whose WalletConnect-CDN logo is a solid-blue placeholder square rather than the brand
mark.

The Receive page's "Via payment link" card opens a dedicated **Receive-money-via-link flow** (frames
7406-7050 form / 7406-7051 result) — the requester-side payment-link surface: a shareable link that
lets _anyone_ pay the user's `@tag`, with an OPTIONAL amount + note and an expiry picked from
7/30-day presets, a dev-only "~5 min (test)" row, or a "Custom…" sheet taking 1 to 365 days. This is
the **inverse** of the send-side escrow paylink (§2.3, `SendFundsLinkNative` → `usePaylink` /
`PaylinkService`, where the _sender_ locks funds for a recipient to _claim_); a receive link locks
no funds and deploys no contract — the fragment IS the whole request. "Create link"
(`useReceiveMoneyLink` → the pure `mintRequestLink` in `packages/front-core/src/core/paymentRequest/requestLinkMint.ts`) mints a
self-contained **v3 fragment** (`https://paylink.zk.money/request#<CBOR>`, §2.3 codec paragraph — mobile has no self-broadcast rail yet, so it omits `sipaAddress`; accountless web payers of a mobile-minted link still CCIP-resolve at consume time):
the mint is gated on the **raw registered tag** (the "you"/handle display fallback never reaches the
packet — an unregistered account gets a blocking Alert, the same posture as the SIPA
deposit-address flow) and on a hydrated network + token context (`rollupAddress`, the
`oxideToken` address via `ContractService`), with every failure — invalid amount, missing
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
send side's "Send money by paylink") + privacy banner persist across the step), wrapped in
`ModalContainerView` and driven by the `useReceiveMoneyLink` step machine + a
`ReceiveMoneyLinkNative` wrapper mounted on `PaymentLandingScreen` as an absoluteFill sibling (a
`useOverlayVisibility` slot added to both tab-bar aggregate lists, mirroring
`ReceiveFromEthNative`). The **form** (7406-7050) shows a shared `OnchainPrivacyBanner` (a
purple→cyan gradient card reusing the `privacy-shield-eye` illustration + "Private by default" /
"This is a one-time unique address. It can't be linked to your zk.money @tag."), a "New payment
link" card (Your address `<tag>.zk.money` / Token DAI / Network Ethereum (ERC20)), an optional
amount
($10/$25/$50 quick chips + a custom `$`field), an optional note, and a "Link expiration" selector (plain `Int`days, no longer the shared`PaymentLinkExpiration`enum: 7/30-day preset rows, a "~5 min (test)" row gated by a`showTestExpiryOption` bridge prop exactly like the send side since the 0-day sentinel only maps to a real 5-min window in dev builds, and a "Custom…" row opening a small docked sheet with a numberPad "Number of days" field clamped to 1...365) — over a Back / gradient "Create link" pair. The form's amount/note/expiry are entered natively and emitted via the`onCreateLink`bridge event; the hook formats them from the minted row (amount → grouped "$N.00" or "Any amount"; `mintRequestLink` itself carries no display labels — `$` / en-US is a platform concern; expiry → the coarsest fitting unit with correct plurals: "N day(s)" at a day or more, "N hour(s)" below a day, "N min(s)" below an hour) and flips to the result. The **result** (7406-7051) shows the same banner, a "Share link to get paid" header with the truncated underlined link (the`ChainLinkIconShape`glyph), the gradient-masked QR (the shared`QRCodeCard`, given a new `showLabel:
false`option so the link sits above the code per Figma instead of in the card footer), a details card (Amount / Note / Expiry duration), a glass **Share** + gradient **Copy link** pair, and no separate info section (the result fits one viewport per ULT-391 screen 14; the expiry explainer moved into the details card as an `icon-question-line` disclosure on the Expiry row that expands inline); Copy runs through the expiring secure clipboard (`setSecureClipboardString`, send-side parity) and Share hands the URL to React Native `Share`. Nav-back pops result → form (edit & regenerate) then form → close. Switching tabs away closes the flow (a `useFocusEffect`blur cleanup in`PaymentLandingScreen`resets the receive-link overlay), so returning always lands on a fresh form. New bundled assets follow the exact-Figma rule: template SVG glyphs`icon-{shield-user,calendar-close,arrow-down-s}-line`(the banner shield reuses the existing`privacy-shield-eye`
raster).

The Send page's "Via payment link" card opens the redesigned **Send-money-via-link flow** (frames
7585-10551/10671 create form / 7585-11728 result) — the send-side escrow paylink (§2.3,
`SendFundsLinkNative` → `usePaylink` / `usePaylinkEmail` / `PaylinkService`, which locks the
_sender's_ DAI for a recipient to _claim_, email-protectable and refundable) re-skinned onto the
same "money via link" visual language as the receive-money-link flow above. Its rendered
`ScreenNavBar` title is "Send money by paylink" on both the form and success steps, the terminology
pair of the receive side's "Request money by paylink". Confirmed product decision (2026-06-19,
AskUserQuestion): this drives the **real escrow paylink**, not a request link — so the entire escrow
logic, the cancel/refund orchestration (`useInFlowCancel` ×2 + the symbol-guarded pre-mint windows),
and the proving handoff in `SendFundsLinkNative.tsx` are **unchanged**; only the native UI was
redesigned. The card opens the full-screen flow **directly** (`setSendLinkVisible(true)`); the
former `NativePaymentLinkIntroSheet` "Send payment" bottom-sheet has been **removed**, and the
Add-funds sheet's `?openPaylink` deeplink now opens the create flow directly too (both formerly
routed through that intro sheet). The flow is **form → proving → result** — there is no confirm step
(`PaymentLinkConfirmSheet` / `PaymentLinkDraft` were removed with it). The create form
(`PaymentLinkAmountView`) shows the shared `OnchainPrivacyBanner`, a "Create your payment link" card
(Your address `<tag>.zk.money` / Token DAI / Network Ethereum (ERC20)), a **required** amount
($10/$25/$50 chips + a custom `$`field — the Figma "(optional)" label is dropped since an escrow can't lock $0, so the CTA gates on amount > 0), an optional note, the shared`PaymentLinkExpiration`7/15/30/60-day dropdown, and a **Protect payment → Require email to claim** toggle + email field (email-only; the X-handle binding stays hidden) — over a Back / gradient "Create link" pair that fires `onSendTap(amount,
note, expirationDays, protectionEnabled, "email",
email)`straight into`createDirectPaylink`/`createEmailPaylink`. With no confirm dwell to overlap, nothing arms a lazy-start speculative prepare in this flow: the shared `useLazyPrepare` hook's **eager path** (`resolveConfirm()` with nothing armed) hands the runner an already-resolved SDK confirm gate, so the create starts on the tap while keeping the hook's single-flight drain guard. The result (`PaymentLinkSuccessStep`, rewritten from the old `ActivityTransactionDetailSheet`wrapper) shows the banner, a "Share link to send payment" header with the link +`ChainLinkIconShape` + copy glyph, the gradient-masked QR (`QRCodeCard`, `showLabel:
false`), a details card (Amount face value / Note / Expiry duration / Validation = the bound email when protected), a glass **Share** + gradient **Copy link** pair, an "Additional information" section (*Link expiry* — the send-adapted *About the link* info point was dropped). It carries **no reclaim/refund affordance**: a paylink is reclaimable only after its expiry (the escrow gates `refund_pre_claim`/`refund_post_claim`on the claim window, and the create flow sets`from_claimable
=
creation`), and this result always shows a just-created — hence still-active, non-expired — link, so reclaiming lives on the transaction detail sheet instead. The note is **display-only** (round-trips via the`onSendTap` `note`field into`successDetail`; not written on-chain). A new bridge `userAddress`prop (from`PaymentLandingScreen`'s `currentUserTag`) feeds the "Your address" row, and `successDetail`gained`note`+`expiryDuration`fields. Tab-bar hiding is already covered by`PaymentLandingScreen`'s `useOverlayVisibility` (`sendLinkVisible`is in the aggregate). **Proving + success animations (2026-06-26, frames 8208-6529 create-loading / 8208-6746 link-ready):** the create flow's`sending`/`success` states are no longer a full-screen circular spinner — they render as two bottom-sheet overlays floating over the *dimmed* create form (`SendFundsLinkContentView`, all native — the `step`plumbing and the entire TS abort/refund orchestration are unchanged; the old per-second`provingElapsed`counter is no longer shown, the Cancel pill being a self-contained native countdown now). While proving, a **"Creating link…"** sheet shows a plain white spinner (a scaled`ProgressView`; the looping zk-proof Lottie was disliked in the 2026-07-16 UI review and its asset removed) above a gradient **"Cancel (Ns)"** pill with a single leading spinner — the exact Figma loading glyph (Remix `loader-4-line`, a 270° open ring, bundled as `icon-loader-4-line`and continuously rotated, replacing the system`ProgressView`); the same tap still fires `onBack`→ the abort path. The "(Ns)" is a **fixed 40s countdown** (a rough proving estimate, owned natively by`PaylinkProvingSheet`via a`@State` `Timer.publish`so it survives parent re-renders), clamping to a plain "Cancel" at 0. It **pauses while the native passkey/WebAuthn signing modal is up** — a user-paced manual step that shouldn't burn the estimate:`MobileAlphaAuthService.createSignFn`brackets the passkey assertion with new`provingProgress.emitSigningStart()`/`emitSigningEnd()` events (`signing-start`/`signing-end`, fired in a `try/finally`), which `SendFundsLinkNative`relays into a`signing`bridge prop the sheet reads as`paused`. (Test-account ECDSA signing never routes through that passkey path, so the countdown simply runs.) On success a one-shot **"Link ready"** checkmark Lottie (`transaction-sent`) plays once and auto-advances to the `PaymentLinkSuccessStep`result via Lottie's completion callback (a 3.5s timer is a fallback for a missed completion), gated on a genuine`sending
→
success`transition so the refund flow's return to`success`never replays it. The success animation is bundled into`NativeUI.bundle` (`Animations/\*.json`in`NativeUI.podspec`) and drawn through a `lottie-ios` (`s.dependency
'lottie-ios'`) wrapper gated behind `#if
canImport(Lottie)`, so the standalone PreviewApp — which links no Lottie — still compiles each sheet with a static gradient placeholder (no `generate.rb`rerun, no new`.swift` files). The **refund** proving (`refunding`step, now reached only from the transaction detail sheet's reclaim flow via `RefundFlowProvider` — the create result no longer surfaces a reclaim CTA) reuses the same`PaylinkProvingSheet`chrome over the dimmed screen — a "Cancelling link…" title above the same plain spinner + "Cancel (Ns)" pill (the legacy full-screen circular spinner`refundingView`was removed) —`PaylinkProvingSheet`takes a`title`+ cancel-accessibility-id so create and refund share one component. **Animation slot:** `PaylinkAnimationSheet`'s `animationName`is optional; every proving sheet passes nil and renders the plain spinner, while a set name renders the bundled Lottie in the 160×164 card slot (a`contentFillsFrame` flag drops the sheet's own card + inset for assets that bake their own). **Success-animation fill:** the`transaction-sent`Lottie bakes its own rounded`white@10%` card (no opaque full-canvas backdrop), so its bundled copy is canvas-trimmed to that card (`354×380
→
201×207`, re-centred via the single root null) and `PaylinkLinkReadySheet`passes`contentFillsFrame:
true`. The "Link ready" / "Money received" checkmark fills its`160×164`slot instead of floating small inside a double card. (The designer's untrimmed`354×380`drop is the source of truth; the trim is applied to the bundled`NativeUI.bundle`
copy only, mirroring the proving asset.)

A paylink the recipient opens — via deeplink or the manual **"Claim a link"** entry — surfaces the
redesigned **claim confirmation sheet** (`ClaimPaylinkNative` → `ClaimPaylinkContentView`'s new
`confirm` step, frame 8155-6506): a floating `SheetSurface` card over a dimmed scrim (Home shows
through) with a back arrow, a gold **"Owes you"** pill, the amount, a purple→cyan-bordered **"Sent
from"** card, a Date / **● Pending** (gold) details card, and **Close / Accept**. This **fully
replaces** the old paste-parsed `Payment Details` card + per-flavor Claim/Apple/Google button stack;
the URL-paste `input` step is kept only for the manual entry (on a successful parse it advances to
`confirm`; a deeplink shows a loading shell then `confirm`; a parse failure renders inline in the
sheet). **Accept routes by flavor** and the existing claim machinery is untouched: a `Direct` link
(or a matched cached zkJWT proof) claims immediately via `claimDirectPaylink` / the cached path,
while an email/ZK link reveals an Apple/Google choice (`onClaimWithApple` / `onClaimWithGoogle`) →
OAuth → prove → claim — all behind the same `useInFlowCancel` symbol-guarded cancel/proving
orchestration as before. **Close** (the leading button — relabelled from "Decline" 2026-06-29 since
you don't _decline_ a paylink, you just ignore it) simply dismisses the sheet (`onBack` →
`handleBack`); a closed link is **not** remembered — the front-core `PaylinkDismissalStore` (and its
`onDecline` → `handleDecline` handler, the `DISMISSED_PAYLINKS_STORAGE_KEY`, and the
`paylinkHashFromUrl` dedupe helper) was removed 2026-07-01 because declining a paylink isn't a
meaningful concept, so re-opening the same deeplink just re-presents the sheet. The claim overlay
was **lifted out of the Send tab to a global root mount**: `PaylinkClaimMount` (reading a new
`PaylinkClaimProvider`) sits next to the `Stack` in `app/_layout.tsx`, inside `BottomSheetProvider`
(for tab-bar hiding) and `ObsidionAppProvider` (for the claim hooks), so a deeplink can present the
sheet over **Home**, not only inside the Send landing; `PaymentLandingScreen`'s `claim-paylink` card
now calls `usePaylinkClaim().openClaimManual()` instead of a local `useOverlayVisibility` slot.
**Deeplinks** are handled by `usePaylinkDeeplink` (`Linking.getInitialURL` cold + an
`addEventListener("url")` warm subscription): it recognises `zkmoney://claim/#<payload>` (custom
scheme — registered **only** in the native `Info.plist` `CFBundleURLTypes`, testable without a
verified AASA) and `https://paylink.zk.money/claim#<payload>` (universal link —
`applinks:paylink.zk.money` / `applinks:paylink.test.zk.money` in `app.json` + the iOS entitlements,
served by `packages/paylink-web`'s AASA), normalises a **claim** link to the canonical https form
(`src/utils/paylinkUrl.ts`, which rewrites the custom scheme before parsing since RN's `URL` is
flaky on non-special schemes) and calls `openClaim`. `paylinkKind` classifies the `/claim` vs
`/request` path and `canonicalPaylinkUrl` returns null for a request link, so an opened `/request`
link is left alone (its routing is deferred). The `zkmoney` scheme is registered **only natively**
(`Info.plist` `CFBundleURLTypes`), kept out of `app.json` `scheme` — but that alone is not enough,
because expo-router extracts a route path from **any** incoming deeplink (stripping the scheme and
**dropping the `#<payload>` fragment**) and renders its built-in **"Unmatched Route"** screen for
the unmatched `claim`/`request` path. The fix is **`app/+native-intent.tsx`**: its
`redirectSystemPath` returns `null` (= "no redirection") for any paylink deeplink (`zkmoney://` /
`paylink.zk.money/` / a `claim/…` or `request/…` path), for both the cold-launch initial URL and
warm `url` events, so the router leaves the current screen alone. (The same hook also redirects an
**armed Receive-from-Eth WalletConnect return** — a bare `zkmoney://` — to `/receive` instead of
passing it through to the default Home tab; see §3.4's Receive-from-an-Ethereum-address flow for the
`pendingReceiveEthReturn` flag that scopes this to that flow alone.) The real claim runs through
`usePaylinkDeeplink`'s raw react-native `Linking.getInitialURL` / `addEventListener("url")` — a path
**independent** of the expo-router hook, so it still receives the full URL with the fragment intact.
**Data gap:** `PaylinkService.parsePaylinkUrl` yields only amount + flavor (no sender, no creation
date), so **"Sent from"** defaults to **"Someone"** (a prop a future claim-from-contact-chat path
can fill) and **Date** shows the open time; the gold **"Owes you"** badge matches the Figma
verbatim. **Share behavior:** every actionable handoff of a paylink — copy, share, and the QR
payload — uses the `https://paylink.zk.money/claim#<payload>` universal link **directly** (the
earlier `zkmoney://` emission stopgap and its `deeplinkPaylinkUrl` / Swift `paylinkDeeplink` helpers
were removed once the AASA went live). Copy + share run at all three paylink-detail sites — the send
success screen (`SendFundsLinkNative`, incl. the auto-copy-on-create) and the activity **and** Home
tab paylink tx-details (`handlePaylinkCopy` / `handlePaylinkShare`) — and the QR at
`PaymentLinkSuccessStep` encodes `detail.claimURL` (the same string shown above it) as-is. The
`zkmoney://` scheme stays registered in `Info.plist` as a still-accepted **inbound** entry (useful
for testing deeplinks without a verified AASA), but nothing emits it anymore.

**Inline claim (2026-06-29).** The claim no longer leaves the modal for a full-screen Aurora
takeover: tapping **Accept** swaps the confirm sheet for a dedicated **loading view that mirrors the
link-creation proving sheet** — the send flow's `PaylinkProvingSheet` (a plain white spinner + a
gradient **Cancel** button carrying the shared `PaylinkSpinner` and a `Cancel (Ns)` countdown that
**pauses while the passkey/WebAuthn modal is up**), titled "Claiming…". The countdown + spinner live
entirely in that shared sheet; the confirm step's **Close / Accept** buttons are unchanged (no
disabled/spinner state). The countdown-pause is wired like the send flow: `ClaimPaylinkNative`
subscribes to `provingProgress` `signing-start`/`signing-end` (gated on `step === "claiming"`) → a
new `signing` state → a new `signing` native prop → `ClaimPaylinkViewModel.signing` → the proving
sheet's `paused`. The proving sheet's Cancel button routes to the existing `onCancelClaim` →
`handleCancelClaim` (the `useInFlowCancel` symbol-guarded cancel path, unchanged). When the claim
reaches Mining the modal swaps to a one-shot **"Money received"** checkmark (Figma 8233-8023) — the
send flow's `PaylinkLinkReadySheet` (generalised with a `title` param + a one-shot `onFinished`
guard, and its `PaylinkSpinner` un-`private`d for reuse) over the `transaction-sent` Lottie — which
auto-closes the modal on completion (replacing the old "Claimed!" + manual Done page). A claim that
fails surfaces inline in the confirm sheet (`claimErrorBody`: Retry / Close) instead of the dropped
full-screen error step. `body_` now routes `confirm`/`error` → the confirm sheet,
`claiming`/`cleaning-up` → the proving sheet, `success` → the "Money received" sheet, and `input` →
the manual-paste Aurora screen; the former full-screen `claiming`/`success`/`error`/`cleaning-up`
step views were removed. `provingStage`/`provingElapsed` are now unread by the native view (left as
dead props/fields).

**Claim sheet copy + provider CTAs (2026-06-29).** The `confirm` sheet's ready state gained the
Figma's **"Claim your payment"** heading plus a step-aware subtitle (Figma 8296-8419 direct /
8296-8607 email): in the initial Close / Accept state it reads _"Accept to receive money in your
account"_, and once **Accept** reveals the provider choice for an email/ZK link it switches to
_"Verify your identity to receive funds securely to your account."_ (driven by the existing
`showingProviders` reveal state, no new VM field). The revealed Apple/Google choice was **rearranged
to match Figma 8296-8607**: both are now purple→cyan **gradient** capsules with **Google on top** —
the real multicolor mark from a new `google-logo` imageset in `native-ui/ios/Assets.xcassets`, drawn
via `Image("google-logo", bundle: NativeUIBundle.bundle)` per the asset-bundle gotcha — and **Apple
below** (the `apple.logo` SF Symbol, the codebase's canonical Apple glyph), separated by an **"or"**
divider and relabelled **"Claim with Google" / "Claim with Apple"** (was an Apple-primary-gradient /
Google-glass stack reading "Continue with …"). The amount / note / expiry-duration detail rows the
Figma draws stay **omitted** — `parsePaylinkUrl` yields neither (same data gap as the §3.4
unclaimed-paylink history detail, 2026-06-26). The Figma's wrong-email banner (8296-9158, _"This
payment was sent to a different email."_) is **deferred** (decision 2026-06-29): the banner UI is
unwired — a mismatch still routes to `claimErrorBody` — but the signal now exists: the sdk's
pre-prove `assertJwtEmailMatchesCommitment` guard (§2.2.3 email claim) throws a dedicated
locked-to-a-different-email error, so wiring the banner is matching that error rather than an
opaque circuit failure.

The **send-to-an-existing-zk.money-user flow** (frames 7402-2313 home → 7304-7588 "Send money"
landing → 7458-2456/2516/2626 Contacts → 7458-5514 chat → 7458-5577/5629/5701 amount → 7458-5857
confirm → 7458-6101 sending → 7458-6198 chat "Sending..." → 7458-6276 sent-detail pending →
7458-6393 chat completed → 7458-6488 sent-detail completed → 7585-7142 sent-detail canceled) reuses
the existing send pipeline (`usePaymentFlow`, `FlowMode='send'`) wholesale; this milestone
(2026-06-19) is a UI redesign of `FlowMode='send'` onto the same single-card amount screen, unified
confirm sheet, and unified detail-sheet body the request flow already uses (above). Two behaviours
are genuinely new. **(1) The in-flow Cancel button + at-signature hand-off** (frame 7458-6101,
reworked 2026-06-30): the send `sending` step dropped its 5-second undo window and adopts the
paylink create/claim + withdraw cancel model (§3.4) — `onConfirmTap` calls `handleConfirmSend`
directly (no `startSendWithWindow`), and the gradient "Cancel" capsule is a **SwiftUI-local fixed
20s proving estimate** in a private `SendProvingCancelButton` (mirroring `PaylinkProvingSheet` /
`WithdrawCancelButton`, but 20s rather than their 40s since the send sheet leaves at signature so
the countdown is only briefly visible), not the per-second `cancelCountdown` prop — it **pauses
while the native passkey/WebAuthn modal is up** (a new `signing` bridge prop relayed from
`provingProgress` `signing-start`/`signing-end`, read as `paused`) and **keeps spinning past 0**
(the label clamps to a plain "Cancel"). The modal **hands off to the chat the moment the signature
succeeds** rather than on a timer: because the passkey assertion is captured in `buildSendRequest`
_before_ the wallet opens `withProvingScope`, the first proving `stage-start` means the user just
signed, so `usePaymentFlow`'s stage-start handler flips `flowStep` → `handed-off` + fires
`onSendComplete()` when `flowStepRef === "sending"` (fires once; `txHash` resolution is the fallback
hand-off; this also covers the `IS_TEST_ACCOUNT` ECDSA path, which emits no signing events but still
proves). This is deliberately _earlier_ than the withdraw flow's submit-time dismiss — it matches
the product ask (2026-06-30) that the send sheet disappear straight after Face ID, with
proving/submit/mining continuing detached on the chat bubble + Activity row. Cancelling before
signing aborts off-chain: the Cancel tap both drives `cancel()` → `useInFlowCancel` →
`wallet.requestLocalCancel` (which covers cancels once proving starts) AND flips a client-wired
`isCancelled` predicate threaded — beside `confirmGate`, through the service `sendAndWait` bag into
`wallet.sendTx` — to a guard fired immediately before `createAuthWit`, so a cancel in the
confirm→sign window throws the marked pre-dispatch AbortError before the passkey sheet. Either path
writes the synth row CANCELLED; a **declined** passkey (a pre-hand-off failure, tracked by a new
`signedHandoffRef`) keeps the user in the flow — `handleConfirmSend`'s catch returns to the confirm
recap with inputs preserved and marks the synth row CANCELLED, distinct from a post-hand-off
background failure which writes the row FAILED (the sheet is already gone, so its `failed` step is
benign). Request mode is untouched: it keeps its real 5-second `cancelCountdown` undo window
(`cancelWindowArea`, frame 7458-3457), since a request genuinely persists only at 0. **(2) No
full-screen success**: the send dismisses straight to the chat (the vestigial
`success`/`SendSuccessView` step is unreachable on the modern send path), where the optimistic
outgoing bubble (`ContactChatBubble.outgoingSendBubble`) shows a white "Sending..." footer + spinner
on its purple→cyan gradient while `pending` (frame 7458-6198) and flips to a timestamp + green
double-check when the detached mining-wait writes SUCCESS and `refreshTransactions` re-derives the
chat (frame 7458-6393). Tapping a sent bubble opens the **sent-transfer detail** (the new
`ContactChatDetailSheet` `.sentTransfer(status:)` variant, mapped from the bubble's
`ContactChatMessage.Status` in `ContactDetailContentView.sentDetailStatus`): a "Send to"
gradient-bordered card + the unified Date/Fees/Transaction ID/Status body, with the Status row and
footer driven by status — `pending` shows an amber spinner + a "Cancel payment" destructive capsule
(frame 7458-6276), `completed` shows a green "Completed" + "See all N transactions" (frame
7458-6488), and `canceled`/`failed` show a pink "Canceled"/"Failed" with the amount struck through
and the pill tinted pink, no footer (frame 7585-7142). "Cancel payment" (`onCancelPayment` bridge
event → `paymentFlow.cancel()`) reuses the same off-chain abort: it cancels the send while it is
still proving (the realistic window once the sheet has handed off at signature and proving continues
detached); an already-submitted tx is remediated from the Activity tab's tx-detail (the existing
on-chain replacement-cancel surface, `useActivityRowRemediation`), not duplicated inline. That same
remediation surface is also reachable directly from the Activity list: a pending outgoing send that
has sat past the `canShowCancel` visibility threshold (a stuck unmined tx holds its note's nullifier
and blocks the account) renders a **Cancel** button on the row card itself (`transformTransactions`
emits a `"cancel-tx"` row action). Tapping it (`openCancelForRow`) opens the tx-detail sheet with
the cancel confirmation auto-presented (`autoPresentCancel` threaded through the DTO → SwiftUI fires
`showCancelSheet` once on appear), so the user lands straight on "cancel this payment?" and reuses
the tested prove → race → terminal-pill flow. Onchain deposit/withdrawal bubbles keep the legacy
From/To detail layout (`.transfer(isSent:)`); only P2P sends use `.sentTransfer`.

The **send-to-an-Ethereum-address flow** (the L2→L1 withdraw, frames 7458-8318 recipient picker →
7585-8932/9344 address form → 7585-7386 connect-mobile-wallet picker → 7458-5366/7585-9149 amount →
7585-9420 confirm → 7585-9570 sending → 7585-9703 sent-detail pending → 7585-9891 sent-detail
completed; the two Rainbow frames 7585-7419/7425 illustrate the external wallet's own WalletConnect
handshake UI — now triggered live (2026-06-30; see the connect-wallet picker below), though we
render no custom screens for it: the wallet app shows its own approval) reuses the existing
`useWithdrawFlow` pipeline (`initiate` → `goToConfirm` → `submit` → detached mining-wait +
`WithdrawalTrackingService`) wholesale; this milestone (2026-06-19) is a SwiftUI + thin-TS redesign
of the three withdraw screens onto the send visual language, with the recipient an L1 address (not a
contact) and Token (DAI) / Network (Ethereum ERC20) rows on the cards. The recipient screen
(`OnchainWithdrawContentView`, driven via `useWithdrawIntegration`) splits the legacy combined
picker+form: **`.recent`** (frame 02) is an intro "Paste or type an address" gradient-circle card
(`icon-eth-line`) → the form, the recent NAMED wallets list (the `recentWithdrawWallets` memo,
deduped from `l1WalletContacts` + past deposits; tapping the row body skips the form straight to the
amount step, and each row trails a 16pt `icon-edit-line` pencil → **`.edit`** plus a 16pt
`icon-delete-bin-line` bin in `accentPink` → the remove sheet), an "or" divider, and a "Connect your
mobile wallet" card (`icon-mobile-download-line`) → the picker; **`.form`** (frames 03/04, a
`startMode="form"` landing used by the chat-bubble Withdraw entry and the connect-wallet entry) is
"Paste or type an address" — a "Wallet name" field + an "Address" field (`icon-qr-scan-line` shown
as decoration, scanner deferred; `icon-file-copy-fill` pastes) + Back / Continue, NO
amount/network/eta; **`.edit`** is the same form surface retitled "Edit wallet" with a Save CTA,
prefilled from the tapped row — Save fires
`onEditWallet(originalAddress, provider, provenance, address, alias)` → `updateSavedL1WalletContact`
→ `ContactStorage.updateL1WalletContact` (rewrites the saved contact in place, records an address
edit's prior address in `replacedAddresses`, or creates a fresh `saved-recipient` row when only
deposit history backed the edited row; throws on a collision with another saved row, surfaced as an
alert) and pops back to `.recent`, never advancing to amount. The bin floats a "Remove {name}?"
confirm sheet over the picker (`floatingSheet` custom overlay: `accentPink`-tinted bin badge,
read-only name/address fields, Cancel / Remove) — Remove fires `onDeleteWallet(address, provider)` →
`deleteSavedL1WalletContact` → `ContactStorage.deleteL1WalletContact` and optimistically swaps to a
transient green-check "Address removed successfully" card (auto-dismissed after 2s). The removal is
a **soft delete**: the contact survives as a tombstone (`ContactL1Wallet.deletedAt`, created fresh
for a deposit-history-only row) because deposit records are immutable and independently feed the
recents — a hard delete would let old deposits resurrect the row. `deriveRecentWithdrawWallets`
suppresses deposit-record echoes of replaced addresses so an edited-away address doesn't resurface,
skips tombstoned contacts, and suppresses deposit echoes at or before `deletedAt` (a NEWER deposit —
or a manual re-save/edit, via `mergeL1Contacts`' activity-newer-than-removal rule — legitimately
revives the wallet, label intact); `isPaymentContactEntry` hides tombstones from the contacts
directory too. Hosts refresh the `recentWallets` prop through the `onRecentWalletsChanged` callback
(also fired by the edit-form save and the named form-submit save, which previously only reached the
list on the next deposit-triggered refresh). The `.recent` ↔ `.form`/`.edit` flip animates as a
horizontal nav-push — paired `.move(edge:)` slide transitions (recent from the leading edge, form
from the trailing edge) wrapped in the existing `withAnimation`, replacing the default
fade-and-resize so the flip matches the push between the flow's other overlays. Continue fires
`onSubmit(address, alias, provenance)` → `initiate` (lands WithdrawFunds on its `amount` step) and,
when the user named the wallet, persists it via `upsertSavedL1WalletContact` (provenance
`saved-recipient`, provider `manual`) so it resurfaces under "Recent" next time. Backing out of the
`amount` step returns to the recipient screen, kept mounted **at rest underneath** the opaque amount
overlay (`handleOnchainWithdrawSubmit` no longer hides `OnchainWithdraw` when advancing to
`amount`): `handleWithdrawBack` just hides WithdrawFunds, uncovering the recipient screen in place —
no slide-in from the right and no flash of the Send landing behind it (`ModalContainerView` animates
in on every false→true, so a re-show would otherwise slide the picker over the page underneath). It
keeps its last surface (recent picker, or the typed / prefilled form) via its own SwiftUI `@State`,
and the prefill is not cleared on advance. The picker is hidden only when advancing PAST `amount` to
`confirm` (`handleWithdrawAmountEntered`), invisibly under the still-covering overlay, and re-shown
(also invisibly) on `confirm → amount` back — so completing the withdraw (`handleWithdrawDone`)
reveals the Send landing rather than briefly uncovering the picker. The flow stays `active`
throughout so it never drops back to the Send landing mid-flow. The "Connect your mobile wallet"
picker (frame 05) **reuses `NativeReceiveWalletPickerView` verbatim** (its title is already "Connect
your\nmobile wallet") and, as of 2026-06-30, runs the **live Reown/WalletConnect connect** on the
send side too — the deferred stub (which only pre-filled the wallet _name_ into the manual form, the
user's complaint) is gone. Tapping a wallet uses the same global `useWalletConnect` context the
deposit + Receive-from-Eth flows use to open the external wallet, read back the connected account,
and use it as the withdrawal **recipient**: `handleWalletPickerTap` (mirroring
`useReceiveFromEth.handleWalletTap`) drops any stale session, arms the deep-link return, and
`connect(wallet)`s fire-and-forget — the synthetic "Wallet Connect" row opens the AppKit modal via
`connect()`, and a re-tap of the already-connected wallet (badged via `isConnected`) reuses its
cached address with no round-trip. The picker stays visible while the app backgrounds to the wallet
(no intermediate spinner, as in the deposit flow); a `prevConnectionStatus`-ref auto-navigate effect
in `useWithdrawIntegration` watches for the not-connected→connected transition — scoped to the
instance that asked via a `connectInitiatedRef` and to the still-visible picker — and on arrival
lands the `.form` with the connected address prefilled (provenance `deposit-attested`), reusing the
recent-path prop ordering (prefill set in one commit; the picker hidden, uncovering
`OnchainWithdraw`; `startMode` flipped recent → form on the next frame). Coinbase routes through
AppKit's `CoinbaseConnector`, which returns an account like the WC-v2 wallets (the deposit flow's
EIP-681 path is a deposit-only amount-prefill choice, not an address-retrieval limitation). Because
the connect launches an external wallet that re-foregrounds the app via the bare `zkmoney://`
redirect — which expo-router resolves to the default Home tab, stranding the **Send tab** mount (the
same hazard the Receive-from-Eth flow handles) — the connect arms a module-global flag
(`src/wallet/pendingWithdrawReturn.ts`, storing the **target route**) that `app/+native-intent.tsx`
peeks within a TTL (after the Receive-from-Eth check) to redirect the return to the armed route:
`/payments` for the Send-landing mount (which passes `returnRoute="/payments"` to
`WithdrawFlowNative`); the Home-tab mount omits `returnRoute`, since its bare return already
resolves to Home. That out-of-React `redirectSystemPath` redirect proved **insufficient on its own**
— MetaMask's foreground-return does not reliably re-trigger it and stranded the user on the default
Home tab (2026-06-30 fix) — so the landing path **also re-focuses the tab from React**:
`landConnectedRecipient` navigates to the explicit `(tabs)`-group form (`/(tabs)/payments`, built
from `returnRoute`) — NOT the bare `/payments`, which is the canonical URL the deep-link redirect
uses but does **not** focus a NativeTab programmatically (the codebase navigates to tabs only via
`/(tabs)/…`) — at the moment the connected address arrives (the same event that lands the recipient
form), deterministically returning the user to the flow's tab regardless of the redirect; the
redirect is kept as a best-effort immediate switch (and for the returned-before-connected gap). The
flag is **non-consuming** (kept armed across the round-trip, mirroring `pendingReceiveEthReturn`,
since one connect can yield several `zkmoney://` foregrounds and clearing on the first would bounce
a later one to Home); it is disarmed on the withdraw flow's open/close **and when the Home deposit
flow opens** (`openDepositFlow` now clears it alongside the Receive-from-Eth flag, so an abandoned
arm can't hijack the Home flow's identical `zkmoney://` return), with the TTL as backstop; the
withdraw open also clears the Receive-from-Eth flag so an active withdraw isn't hijacked by a stale
receive arm (native-intent checks receive first, so the reverse needs no extra clear).
`WithdrawFundsContentView` was rewritten to the same surfaces as the contact-send sheets (subviews
copied into the Withdrawals folder, NOT imported, so the shared contact flow can't regress):
**amount** (08/09) is the single glass "Send ↗" card over a signless `$amount` + a `Balance: $X` /
`MAX` row + a Token/Network hairline card + `$10/$25/$50/$250` chips + the system decimal-pad + a
"Send money" CTA (overspend → pink amount + "You don't have enough balance." + no-op CTA);
**confirm** (10) is a floating sheet — "Confirm details" + back chevron, a "Send to"
gradient-bordered address card, a Date/Fees(Free)/Estimated time/Amount table, the Token/Network
card, and "Confirm & Send". Two behaviours mirror the send flow. **(1) The cancel countdown** (frame
11, reworked 2026-06-29): "Confirm & Send" calls `startWithdraw`, which kicks off `submit()` (it
synchronously flips to `sending`, showing the gradient "Cancel (Ns)" capsule). Adopting the paylink
create/claim cancel model verbatim (§3.4), that countdown is now a **SwiftUI-local fixed 40s proving
estimate** — a `@State` `Timer.publish` in a private `WithdrawCancelButton` (mirroring
`PaylinkProvingSheet`), not the old per-second `cancelCountdown` prop pushed from TS — that **pauses
while the native passkey/WebAuthn modal is up** (a new `signing` bridge prop relayed from
`provingProgress` `signing-start`/`signing-end`, read as `paused`, so the user-paced manual
signature doesn't burn the estimate) and **keeps spinning past 0** (the label clamps to a plain
"Cancel", the `RotatingSpinnerIcon` keeps turning). The countdown is **purely cosmetic**: the modal
flips to the in-flow `detail` step **only** when the L2 burn is actually submitted (the
`stepRef`-guarded `submit` txHash hand-off, retargeted from the old dismiss-to-home `success`),
never on a timer. This replaces the earlier stubbed 5s window, whose 0-tick closed the cancel
affordance after 5s regardless of real proving time. Cancelling aborts the prove off-chain via
`cancel()` (`useInFlowCancel` → `wallet.requestLocalCancel`). **(2) An in-flow sent-detail**
(product decision: live-tracked, replacing the old straight-to-home dismiss; frames 12/13): the
`detail` step renders a sent-transfer sheet ("Sent ↗" pill + `$amount` + "Send to" card +
Date/Fees/Estimated time + Status + Token/Network) whose Status is fed live from the active
`WithdrawalRecord` via a `WithdrawalStorage.onListChanged` subscription in `useWithdrawIntegration`
— phase `done` → green "Completed", `failed` → "Failed", else an amber spinner + a best-effort ETA
(`etaText`, e.g. "~15 minutes"; there is no authoritative remaining-time source, so the precise "3
minutes…" countdown is not wired). "Cancel transaction" (pending only) calls `withdrawFlow.cancel()`
— relaxed to fire on `sending` **or** `detail`: an off-chain abort if the burn is still pre-submit,
else the existing `onTooLate` "already sent — view in Activity" path (on-chain replacement-cancel
lives in the Activity tx-detail via `useActivityRowRemediation`, per the in-flow-owns-pre-submit /
Activity-owns-post-submit cancel split). The send-landing "To an Ethereum address" card opens this
picker **in place** (`PaymentLandingScreen` mounts its own `WithdrawFlowNative` in the send variant
and calls `withdrawRef.openSendToL1()` directly), matching Figma frame 01 → 02 — this in-page mount
(2026-06-30) replaced an earlier cross-tab bounce (`router.navigate("/(tabs)/")` →
`onWithdrawFlowStart` → the Home-tab `WithdrawFlowNative`) that surfaced the withdraw screens on
Home, so backing out landed on Home instead of the Send landing and the entry transition was a tab
switch rather than the in-page push the other "other ways to send" flows use. The recents list is
shared via the extracted `deriveRecentWithdrawWallets(l1WalletContacts, sipaRecords)` helper
(`src/wallet/recentWithdrawWallets.ts`) so the Send-landing and Home mounts show an identical
"Recent" list. The card skips the legacy Deposit/Withdraw chooser sheet
(`NativeOnchainTransferSheetView`), which was obsolete on the send side (deposit lives on the
Receive landing's "From an Ethereum address" card) and has been **removed**; the bottom-sheet
`AddressEntrySheet` (mounted in `WithdrawFlowNative` but never opened by the live path) was likewise
removed in the unused-screen cleanup. (The Send/Receive-landing contact-chat "Withdraw" CTA for an
L1-wallet contact, `handleContactWithdraw`, still hands off cross-tab to the Home mount via
`onWithdrawFlowStartForLinkedWallet` — not migrated to an in-page mount this pass.) The bottom tab
bar is hidden over the whole flow by whichever screen hosts the active mount; `WithdrawFlowNative`
reports its open state via `onActiveChange` and never calls `setTabBarHidden` itself (a second
writer raced the host effect and left the bar visible over the withdraw screens). On the Send
landing the flag (`withdrawActive`) is folded into `PaymentLandingScreen`'s
`paymentsOverlayHidesTabBar` effect alongside the other in-page overlays; Home keeps its own
`WithdrawFlowNative` (for the Home contact-chat Withdraw and the cross-tab Activity linked-wallet
entry `onWithdrawFlowStartForLinkedWallet`) and folds its `withdrawFlowActive` into the Home
single-writer effect's `shouldHide` alongside the deposit / connect-wallet / top-overlay states.

**Linked-wallet contact identity + labels (2026-06-25).** An L1 (`ethereum-l1`) wallet contact is
the bridge counterparty shown on deposit/withdrawal rows, in the contacts list, and as a
contact-chat. Previously `ContactStorage` keyed L1 contacts by `(provider, addressLower)`
(`sameL1WalletIdentity`), so the same address saved manually for a withdrawal
(`upsertSavedL1WalletContact`, provider `manual`) and later attested by a deposit
(`upsertDepositL1WalletContact`, the real wallet slug or `unknown`) forked into **two** contacts — a
visible duplicate in the directory, and a deposit labelled "External Wallet" instead of the user's
saved name (while the withdrawal read correctly off `WithdrawalRecord.recipientAlias`). Now
`sameL1WalletIdentity` treats a **generic provider** (`unknown` / `manual` / empty) as a wildcard:
same-address rows collapse when either side is generic, while two genuinely-different real slugs
(rainbow vs metamask) still stay distinct. The shared `mergeL1Contacts` keeps the **user's saved
label** over an auto provider name / the "External Wallet" placeholder (`mergeL1Name`), upgrades the
merged row to the real provider slug (`mergeProvider`, canonicalizing an all-generic pair to
`"unknown"` for a stable row id), and keeps the stronger provenance. A user-chosen label is stamped
`userLabeled: true` on `ContactL1Wallet` (by the withdraw-form save and the recents edit form),
which `mergeL1Name` treats as the authoritative user-label signal and `mergeL1Contacts` carries
through merges — the provenance-only rule kept a label for exactly one deposit merge (the merge
upgrades the row to `deposit-attested`, after which the next deposit's wallet name won again); rows
written before the flag keep the saved-recipient-provenance fallback. A user removal from the
withdraw picker soft-deletes the row (`ContactL1Wallet.deletedAt` tombstone — see the withdraw-flow
section for why); `mergeL1Contacts` clears the tombstone when the merged activity is newer than the
removal, and `updateL1WalletContact` treats only LIVE rows as address collisions — an edit landing
on a tombstoned address absorbs the tombstone (inheriting its `replacedAddresses`) instead of
throwing. The provider-matching rule is factored into one `l1ProvidersMatch` helper shared by
`sameL1WalletIdentity` (dedup-on-write) **and** `matchesIdentity` (the `removeEntry`/`modifyEntry`
targeting): both wildcard generic providers, so a delete whose target provider came from the source
deposit record (often `"unknown"`) still hits the collapsed row even after its provider upgraded to
a real slug — without that symmetry the delete silently no-ops. A one-time `doLoad` reconciliation
(`reconcileL1Duplicates`) collapses any pre-existing duplicates on next launch (two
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
withdrawal layout — see "Simplified deposit tx-detail" below), and a `resolveWalletLabel` pass feeds
the activity/home list rows (`transformDeposits` / `transformInFlightDeposits`) — mirroring the
withdrawal's `recipientAlias`, so a deposit from a saved wallet reads with the user's label.
`isRealWalletLabel` (mobile) / `isUserLabel` (front-core) share the "not empty, not 'External
Wallet'" rule across both layers. `upsertDepositL1WalletContact` runs the funding wallet's reported
name through `normalizeWalletName` (mobile `wallets.ts`) before it becomes the label, stripping the
decorative emoji some wallets put in their WalletConnect peer name (Rainbow reports "🌈 Rainbow") so
the saved contact reads "Rainbow"; `walletProviderSlugByName` shares the same normalization so an
emoji-prefixed name still resolves to its real slug. **Mint-funded deposits → "Faucet"
(2026-06-25).** A deposit funded by a token mint (a faucet drip) carries the **zero address** as its
on-chain funder — the ENS-gateway Transfer scan reports the ERC-20 mint's `from`, which is `0x0`
(40-hex). The zero address passes viem's `isAddress`, so it previously persisted as a bogus
"External Wallet" L1 contact and surfaced as "External Wallet" / a truncated "0x000…" on the deposit
row, tx-detail sheet, contacts list, and post-deposit wallet thread. Now the shared `isZeroAddress`
helper (`@obsidion/front-core`) is consulted at every funder surface: `upsertDepositL1WalletContact`
/ `upsertSavedL1WalletContact` skip the write (no mint contact is ever stored),
`isPaymentContactEntry` filters any already-persisted zero contact out of the directory (and thus
out of `resolveWalletLabel` / contact resolution), the deposit row (`transformDeposits` /
`transformInFlightDeposits`), the deposit tx-detail (`buildDepositDetail` — counterparty + Account
read "Faucet", the zero "Address" row is dropped), and the post-deposit wallet thread
(`walletThreadContact`) all render **"Faucet"**, and `enrichTxDetailWithContact` short-circuits for
a zero-address counterparty so no stale contact can re-attach the placeholder. (Distinct from the
P2P-receive "Faucet" label on a zero-`from` `TokenTransaction`, which is handled in
`resolveReceiveCounterparty` — see the activity-feed paragraph above.) **Simplified deposit
tx-detail (2026-06-29).** The "Provider" row was dropped from every deposit's tx-detail
(`buildDepositDetail`) — it duplicated the wallet name the "Account" row already carries. And a
deposit from a **known** (user-labelled) L1 wallet now renders the **same info rows as the matching
withdrawal-to-L1**: `enrichTxDetailWithContact` rewrites the labelled-deposit rows to
`Linked Wallet` (the saved label, replacing "Account") / `Address` / `Created on` /
`Transaction ID`, dropping the deposit-only "Status" row (the status badge at the foot of the detail
card already conveys it). So a deposit from and a withdrawal to the same saved wallet read
identically (modulo the directional "Receive from" / "Send to" identity card). A deposit from an
_unknown_ wallet keeps its `Status` / `Account` ("External Wallet") / `Address` / `Created on` /
`Transaction ID` rows (only "Provider" is removed). **No "External Wallet"/$0 flash on the
WalletConnect deposit (2026-06-30).** The receive-from-Ethereum flow pre-registers an
`awaiting_funds` placeholder (`registerAwaitingFundsDeposit`) the instant its stealth address is
generated — before a wallet is picked or an amount typed — so that record carries `walletName`
"External Wallet" and an empty amount. `DepositStorage.upsert(addr, patch, fallback)` only applies
`fallback` when it _creates_ a record, so the WC `sendDeposit` persist must carry the authoritative
wallet metadata (`walletName` / `walletAddress` / `walletProvider` / `walletImageUrl` / the real
`l1TxHash` / `amount`) in the always-merged `patch` (2nd arg), not `fallback` — otherwise the
pre-existing placeholder kept "External Wallet"/"$0" the instant the deposit became visible
(`l1_pending`), only self-correcting seconds later once the gateway backfilled
`fundingAmount`/`fundingFromAddress` (resolved to the saved label via `resolveWalletLabel`).
`walletName`/`walletImageUrl` are added to the patch only when known so an undefined value never
clobbers the placeholder's; `fallback` is retained verbatim for the no-placeholder path (a deposit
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
`SecurePasskeyIdentityMap.deletePasskeyIdentityMap()`) — the only breadcrumb that re-hydrates a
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
**"Paying someone? Scan instead →"** CTA. **All three surfaces** (Home, Profile, and the Contacts
reuse on `PaymentLandingScreen`) now encode a **fresh single-use serverless handshake link**
(`wallet.zk.money/connect#<packet>` — the §2.7 inline codec) minted per display by
`useQRHandshakeShare`, which records the per-share `uuid` in `IssuedConnectStorage` for connect-back
matching (the alpha→redesign merge swapped the QR backend on Home + Profile; Contacts was migrated
to match, so the static `buildUserQRPayload` link is no longer rendered anywhere — that helper was
removed in the unused-screen cleanup). Copy/Share run in React via `expo-clipboard` / React Native
`Share`. The bridge (`NativeQRView`) dropped the now-unused `userName` / `userHandle` props and the
`onHelp` / `onScan` events and gained `onCopy` (so alpha's handshake link flows into the redesigned
card, with Copy copying the single-use link); `visible` drives the present/dismiss animation, but
all three mounts are now **conditionally rendered** — only when `useQRHandshakeShare`'s
`status === "ready"`, with a minting/error overlay (spinner or "Try again") covering the not-ready
state. The **same sheet is reused on Contacts**: the top-right QR button's `onShowMyCode` event
(previously declared in `ContactsView` but unwired) is now plumbed through `NativeContactsModule` /
`NativeContactsExpoView` / `NativeContactsViewProps`, and `PaymentLandingScreen` mounts a
`NativeQRView` driven by its `currentUserTag`. The **scanner** (Figma 7585-11953 — the existing
`QRScannerView` AVFoundation scanner with torch + gradient corner brackets + animated scan line,
unchanged) is reached from the sheet's "Scan instead" CTA via `.fullScreenCover`; a scanned payload
on all three surfaces routes through `useQRHandshakeScan` (the §2.7 handshake `/connect#…` path
first, falling back to the bare-tag `openTag` handoff for a plain `*.zk.money` link). The lone
exact-icon exception is the small "Scan instead" arrow, which uses the SF Symbol `arrow.right` (no
`icon-arrow-right-line` asset exists yet).

All sheets share one chrome for visual homogeneity, keyed off a single `AppTheme.sheetSurface` color
(`#212121`), a single drag-handle primitive (`SheetDragHandle`, a 64×4 white capsule at opacity
0.3), and a single 24pt corner radius across every presentation path. **Every product sheet floats**
— a bottom-anchored, all-corner-rounded card over a dimmed scrim with side + bottom margins; none
dock flush to the screen edge (product decision, 2026-06-23). Adoption paths, by how the sheet is
presented: **Floating overlays via `floatingSheet`**
(`Components/Modal/ConfirmationSheetParts.swift`) — the primary path for bottom sheets. The
`.floatingSheet(isPresented:dismissible:)` view modifier draws a dimmed scrim plus a bottom-anchored
`sheetSurface` card (24pt corners, 12pt side/bottom margins) with swipe-down-to-dismiss: a downward
drag past a distance/velocity threshold dismisses, else the card springs back, and the scrim
lightens as it's pulled (`dismissible: false` freezes it, e.g. mid-proving). Content must hug its
height and must not self-draw a background — the modifier draws the card. Used by the
request/transfer detail sheets (`ContactChatDetailSheet`), the contact profile sheet, the paylink
confirm sheet, and the deposit confirm sheet; the request confirm modal uses the same pattern
hand-rolled inline in `ContactAmountFlowContentView` (it predates the modifier and carries extra
state-coupling). This path exists because iOS 26 cannot float a system `.sheet`: the OS keeps a
Liquid-Glass platter behind every `.sheet` that `presentationBackground(.clear)` only reveals (the
background composites in front of the glass, not instead of it — a `.red` background fills solid,
`.clear` shows the glass through). **Custom-overlay sheets via `SheetSurface`** (the onboarding
sheets, Receive, AddContact, OnchainTransfer, the QR-share sheet) wrap their content in the
`SheetSurface` base (`sheetSurface` card + 24pt corners + drop shadow; the slim handle is opt-in via
`showsHandle`, defaulted on but passed `false` by every sheet with no real drag gesture, per the
ULT-391 review rule that a visible grab bar must actually drag: the OnboardingV3 Welcome sheets, the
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
the snapshot precedes the entrance animation), drag- and scrim-dismissable, the same recipe as the
QR-share / Receive-detail sheets — having dropped the earlier full-height, top-only-clipped card.
Because a detail sheet's content is variable-length, it also **caps + scrolls**: the card hugs its
content up to `capHeight` (= screen − top/bottom safe areas − 32pt), measured via a
`ContentHeightKey` PreferenceKey + `.frame(height: min(content, cap))`; beyond the cap an inner
`ScrollView` takes over. An optional `topAccessory` (the back button) hovers in a **blurred top
overlay** (`ultraThinMaterial`, gradient-masked to fade to clear at its bottom edge) drawn _over_
the `ScrollView` — not an opaque bar; the content is top-padded by `topInset` so it starts below the
button and scrolls _underneath_ the frosted strip, which keeps the button legible over whatever is
behind it. The blur is **scroll-triggered** — its opacity is 0 at the top (a clean, blur-free
resting state) and ramps to 1 over the first ~16pt of scroll, so it appears only once content
actually flows under it. The inner scroll and the drag-to-dismiss are coordinated by sharing the
**same UIKit pan**: a small `UIViewRepresentable` (`SheetScrollDismissBridge`) placed in the scroll
content's background walks up to the backing `UIScrollView`, sets `bounces = false` (scoped to that
one scroll view — no global side-effect), adds a target to the scroll view's _own_
`panGestureRecognizer`, and KVO-observes `contentOffset`. This sidesteps SwiftUI's gesture-vs-scroll
arbitration entirely (a `.simultaneousGesture` on a `ScrollView` is unreliable — the scroll swallows
it). With bounce off, once `contentOffset.y <= 0` a further downward pull drives the sheet
(jump-free, via a translation **anchor** captured at takeover) and dismisses past a distance
threshold or a **projected-end** threshold (`translation + 0.5·velocity > 200`, reproducing
SwiftUI's `predictedEndTranslation` so a normal flick dismisses); mid-content the same pan just
scrolls. It works whether or not the content scrolls — the scroll view's own pan is inert when the
content fits, so the bridge uses its own pan. The KVO offset also feeds the blur opacity. This whole
cap/scroll/blur/handoff is a **reusable `ScrollableSheetBody<Content, TopAccessory>`** (in
`Components/Modal/ConfirmationSheetParts.swift`, next to `SheetSurface` — kept there rather than a
new file to avoid a `generate.rb`-induced preview wedge). Drop it inside a `SheetSurface`, bind the
host's `dragOffset`, pass `onDismiss` (the host's `animateDismiss`) and an optional `topAccessory`;
the host keeps owning the scrim + slide-up. It is used by `ActivityTransactionDetailSheet` (with a
back-button accessory) and `AddContactSheet` (no accessory, via the `TopAccessory == EmptyView`
convenience init — which also fixed AddContact's previously-unhandled inner-scroll/drag conflict and
made its card hug short content instead of always filling 92%). Other floating sheets hug their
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
identifier isn't an on-chain tx — requests, pre-submit synths — stay plain text), carried on the
wire as a per-row `url` on the info-row DTO / `explorerUrl` on chat-message DTOs and fired back to
React (`Linking.openURL`) through each surface's `onOpenExplorer` event. The old title-header +
hero-icon + info-table + multi-step L1↔L2 progress tracker were dropped — bridge progress now
collapses to the single Status row (product decision, 2026-06-23) — and the sheet previously kept a
bespoke `#0D0B17` + purple-radial-gradient surface, now homogenized onto `sheetSurface`, so no sheet
is an exception any more. (The `ActivityTxDetailHeader`, `ActivityTxInfoTable`,
`ActivityTxPaymentTracking`, the progress-ring/loading-bar, and the Pending/Successful/Failed status
pills were removed in the unused-screen cleanup as unused by the sheet; the Cancelled/Replaced pills
the sheet still uses are retained.) **Sheet dismiss affordances are unified onto one back-button
glyph** (product decision, 2026-06-29): every sheet's leading (top-left) affordance is the app-wide
back arrow — a `GlassCircleButton` wrapping `BackArrowShape` (13×11.25, white) with accessibility
label "Back" — replacing the previously-mixed close (×) icons, so all sheets read consistently even
where the affordance dismisses the sheet rather than popping a step. `ConfirmationSheetHeader`
correspondingly moved its glyph from a trailing × to a leading back arrow, flipping its consumers
(the contact-profile, deposit-confirm, paylink-confirm, and ContactChat-legacy sheets) in lockstep;
the hand-rolled top-left × buttons on `ContactChatDetailSheet` (unified),
`ActivityTransactionDetailSheet`, and `WithdrawFunds.detailSheet` were swapped to the back arrow,
and `ReceiveDetailSheet` (already a back arrow) had its stale "Close" label corrected to "Back".
Full-screen pages where "back" is semantically wrong (onboarding/story welcome + verify screens, the
QR scanner) keep their exit/close (×) affordance, and the `ActivityTxDetailHeader` (now removed)
needed no change. New bottom sheets should use `floatingSheet`.

**Unified error modal (ULT-391 screens 27/29/35).** User-facing errors surface through one app-wide
surface instead of per-screen `Alert.alert`s and raw red overlay text: a **`NativeErrorModal`** Expo
view (`Screens/Shared/ErrorModal/` + `Bridge/Shared/NativeErrorModal*`) mounted once by
`ErrorModalHost` in the root `app/_layout.tsx` (the `PaylinkClaimMount` precedent). Any TS catch
block calls `showErrorModal({title, message, detail, context})` from `src/errors/errorModal.ts`, a
module-level emitter, so call sites need no context/provider; the card always shows **OK** and shows
a **Report** button only when the payload opts in with `showReport: true` (off by default, so the
known templates stay report-free, reserved for templates that want it or for unknown/unexpected
errors). Report pre-fills a diagnostic payload (title/message/context/timestamp/app version/network)
into the system share sheet via `src/errors/shareErrorReport.ts`, the same path now wired to the
Home balance-error banner's Report button. Adopted so far by the Receive-from-Ethereum and SIPA
deposit flows (their error `Alert.alert` sites) and by paylink-create generic failures in
`SendFundsLinkNative`; the paylink form's inline red slot stays reserved for pre-dispatch validation
messages. Confirmation-style alerts with button callbacks (reset-app etc.) must NOT migrate: the
modal deliberately has no confirm/cancel semantics. Errors raised before the host mounts are
buffered and flushed on mount, and concurrent errors queue behind the visible card (Alert.alert
semantics) instead of replacing it; boot keeps its own `NativeBootLoadingView` UI.

**Unclaimed-paylink detail + cancel-from-history (2026-06-26).** Tapping an outgoing "Sent via link"
row in the transaction list opens `ActivityTransactionDetailSheet` in its paylink form (Figma
8233-7531), built by `buildPaylinkHistoryDetail` → the row's `paylink` carrier
(`NativeSendFundsLinkSuccessDetail`, claim URL + suffix + lifecycle). Paylink-specific deltas off
the unified layout: a centered **"Sent via link"** title alongside the ✕ (the only kind that carries
a header title), the **"Sent ↗"** pill (not the old "Payment link" 🔗 chip), a restyled share block
(`ActivityTxPaylinkShareSection` — underlined claim link + `icon-file-copy-line` glyph over an
outline **Copy link** + gradient **Share** pair at h38, using the same Figma glyphs as the
receive-money-link result; the earlier QR-overlay-on-tap was dropped here — the create-time
`PaymentLinkSuccessStep` still surfaces the QR), a details card of **Date / Amount (signless) /
Validation** (the bound email/zk recipient when protected; Note + Expiry-duration rows are omitted
because neither is persisted on the paylink row — product decision, 2026-06-26), and a
lifecycle-driven Status badge (a static gold "Pending" dot while awaiting claim → green "Claimed" →
pink "Refunded", read from the paylink's `expirationStatus` rather than the create-tx's success
state). The modal is currently **view-only** (Copy/Share + details + status) — no bottom action.
**Cancel-from-history is HELD pending a contract change (decision 2026-06-26).** The full
refund-from-history wiring is built but dormant: `PaylinkRefundController` (a controller that
reconstructs the complete `PaylinkParams` from the stored claim URL via
`PaylinkService.parsePaylinkUrl` — the same decrypt-from-backend path the claim flow uses, needing
no extra persisted fields — then routes to `refundPaylink`/`refundPayment` off `params.paylinkType`,
surfacing the refund prove as the sheet's "Cancelling link…" `inFlightStatusView` and dismissing at
Mining), the `onCancelReclaim` bridge event, and the sheet's `cancelReclaim` "Cancel link" bottom
action all exist but are not mounted/emitted. The block: the escrow only lets the sender reclaim
when `now < from_claimable` (`refund_pre_claim`) or `now > until_claimable` (`refund_post_claim`),
and the create flow sets `from_claimable = creation` — so a depositor can only reclaim an
_unclaimed_ link **after it expires**, never while it's still active (what the Figma's "Cancel link"
depicts). The claim-window timestamps aren't persisted or carried in the link URL, so expiry isn't
detectable client-side either. (The create-time reclaim CTA on `PaymentLinkSuccessStep` was
**removed** for the same reason — a just-created link is always active, so never reclaimable —
though the underlying `SendFundsLinkNative` refund handler, which hardcoded `gracePeriod=true`,
remains in place unsurfaced.) Re-enabling once the contract supports cancelling an active link is a
small documented diff (re-emit `bottomAction: "cancelReclaim"` in both `buildTxDetailDTO`s + route
paylink rows to `PaylinkRefundController` + re-check `gracePeriod`) — see the header of
`src/components/PaylinkRefundController.tsx`.

**Clipboard hygiene.** Bearer values — paylink claim URLs (the URL alone claims a direct paylink)
and one-time L1 receive addresses — reach the pasteboard only through the `SecureClipboard` native
Expo module (auto-copy-on-create and the explicit Copy buttons alike), which calls
`UIPasteboard.setItems` with `localOnly` + a short `expirationDate` so by default they don't sync to
Universal Clipboard or linger; both options are defaulted by the TS wrapper
(`setSecureClipboardString`) and overridable per call, so a caller that needs cross-device sync can
opt a value in, and `expo-clipboard`'s JS API can't set either. The sanitised benchmark-export copy
is the one documented exception.

**Payment-requests UX (2026-07-07): Home card + row actions.** `HomeRequestCard` (new SwiftUI view
in `HomeGetStartedView`, between the balance section and the transactions card) surfaces the newest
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
original decision 3:** sent-paylink pending rows get Cancel gated to
`expirationStatus === "Expired"` only, not every pending row as first specced — the escrow only
accepts a sender reclaim once the claim window has closed (see the cancel-from-history paragraph
above: `refund_pre_claim`/`refund_post_claim` are timestamp-gated and a link is never reclaimable
while its claim window is still open), so a non-expired row has no on-chain path to cancel
regardless of what the UI offers; Share stays available on both "Awaiting claim" and "Expired" rows.

**`NativeRequestPay` review sheet — the unified accept surface.**
`modules/native-ui/ios/{Bridge,Screens}/Payments/RequestPay/`, hosted on `PaymentLandingScreen`, is
the single accept surface for every "Send" on a request — reworking the existing link intercept
(`PaymentRequestClaimMount`, `?openRequest=<fragment>`) to open the sheet at review instead of the
send overlay for a fixed-amount link (any-amount links keep the existing amount-entry flow, since
the sheet has no amount input), and adding a new `?openRequestId=<id>` entry for a stored incoming
request resolved from `RequestStorage` by the Home card / Pending / Activity row Send actions. A
third entry opens the sheet in place: tapping an incoming-request bubble in the contact chat fires
`onIncomingRequestTap` on `NativeContactDetailView` and runs the same stored-row open path with
`origin: "contactChat"` — the chat stays mounted beneath the sheet, so every exit (back, decline
finish, success finish) drops the sheet straight back to the chat rather than clearing route params
and popping navigation. The chat has no local accept surface of its own: `ContactChatDetailSheet`
has no incoming-request variant, and both accept and decline live on the RequestPay sheet. It's
driven by the same `usePaymentFlow` instance the send flow uses, not a second pipeline: opening the
sheet calls `paymentFlow.startConfirm({mode:"send", contact, amount, fulfillsRequestId})` (the
lazy-start confirm gate, review dwell overlapping the speculative prepare), Send fires the
confirm-tap handler, and `sending`/`success` reuse `PaylinkProvingSheet`/`PaylinkLinkReadySheet`. A
`requestPayReachedHandoffRef` in `PaymentLandingScreen` latches once `usePaymentFlow`'s step reaches
`handed-off`/`success`; the sheet's Retry checks the ref first and, once set, exits the sheet
instead of resubmitting — the confirm gate stays re-armable on a pre-hand-off failure, but a
post-hand-off failure must never trigger a second send for a transfer the network may still land.

**Immediate decline + result sheet + reactivity.** Decline has no confirmation step:
`useDeclineRequest` flips the stored row then fire-and-forgets `RequestBroadcaster.signalDeclined`,
and both the Home card and row actions funnel into it. The resulting "Request declined" tile is
`NativeRequestResultSheet` (a neutral glass-circle X that fades in rather than sliding up,
auto-dismissing after 1.8s or on any tap, over the same `#030303@0.75` scrim as the RequestPay steps
so the swap does not jump backdrop luminance), whose `"sent"` variant (a generic success Lottie)
also backs the Remind row action's "Reminder sent!" confirmation — the accept path's own "Money
sent!" instead renders inside the RequestPay sheet's success step, above. It is driven by a root
`RequestResultProvider` that follows the `RefundFlowProvider` precedent: state (title, variant, a
monotonic `nonce`) lives in one root context, but the native sheet renders per-tab (Home and
Activity each host their own `NativeRequestResultSheetView`) rather than as a single root-mounted
modal, keeping z-index/overlay stacking local to the screen that triggered it. Each `show()` bumps
`nonce`, and both hosts key the view on it (`key={nonce}`) so React remounts the sheet on every call
— back-to-back results each get a fresh one-shot auto-dismiss instead of reusing a stale native
view. `RequestStorage` exposes a change emitter (`subscribeToRequestChanges`, firing after every
write); `usePaymentRequests` subscribes so the Home card and both row feeds appear on an XMTP
arrival and vanish on decline/fulfill/cancel without polling.

#### 3.4.3 a1 gasless onboarding (client)

On first-run onboarding the wallet registers the user's chosen label on oxide's `Registry` as the
**authoritative** step between passkey creation and completion — the ens-gateway
`registerTag`/attest/`lookupTag` calls are gone (the availability probe reads `readUserByNameHash`
directly, §3.3, and there is no tag-less fallback). It is gasless, sponsored by `account-service`
(§3.5). `useOxideAccountRegistration` (`wallet-mobile/src/hooks/`) assembles the collaborators from
the resolved `OxideEnvTuple` (§3.2.1) — which requires the a1 shared block, carried by both
`staging.json` and `dev.json` — and `startOxideRegistrationSession` (`@obsidion/front-core`,
`src/oxide/`) drives one on-chain phase — a single sponsored UserOp that deploys, claims, and
installs:

1. **Keys + prediction.** Derive the deterministic bootstrap EOA and stealth key from the wallet
   master secret, mirroring oxide's `account_keys.ts` (`deriveBootstrapKey` / `deriveStealthKey`;
   the stealth scalar is re-derivable, so it is not persisted), and predict the counterfactual
   `OxideAccount` from factory + bootstrap key. The account's bootstrap secp256k1 key authorizes its
   own UserOps while it holds no r1 key, so onboarding needs no separate authority-swap step.
2. **Batched claim UserOp.** Compose the wire nameHash `<label>.<ensDomain>` (§3.2) and build one
   ERC-4337 op whose `executeBatch` carries `userSignup`, — when a device passkey already exists — a
   second `addAuthKey(r1Key)` self-call installing the stored passkey as the account's first r1 key,
   and a trailing `setData` self-call publishing the account's signed XMTP binding (§3.3) into its
   own KV slot under the pinned key, all in the same op (popup-free: the stored key and the
   offline-derived envelope, no signing ceremony). When the account is not yet deployed, the op
   additionally carries `initCode` targeting oxide's `OxideAccountFactory` (resolved off the
   manifest tuple via `resolveOxideAccountFactory`), so the CREATE2 deploy, the
   name claim, and the key install land atomically in the one op. The whole batch draws from one
   `callGasLimit`, raised above the `buildUserOp`
   default to cover the added KV write (Pimlico re-estimates and overwrites it at sponsorship; the
   self-mode dev paymaster echoes it, so it must still cover the real batch); the batch is atomic,
   so the post-verify Registry read below also proves the binding landed. The operator recorded
   into the signup's `User.resolverOperator` is read live off the `Registry` at claim time
   (`fetchSignupResolverOperator`: the `ResolverOperatorUpdated` history → the record matching the
   live manifest's portal + fee store, the same `selectManifestResolverOperator` selection SIPA
   discovery uses) — never a pinned constant: operators rotate with oxide deployment rolls, and a
   stale operator persisted into the on-chain user record makes every subsequent resolve of that
   tag revert `Registry__ResolverNotFound`, unrepairable because the sponsorship allowlist admits
   no `updateUserResolverOperator`. `User.resolver` — the resolution MODULE — is not client-supplied:
   the registry stamps its own `latestResolver`, so clients leave the field zero. `account-service` signs the EIP-712 `NameClaim` domain and sponsors the op
   (the sponsor request carries a dummy k1-shaped signature so gas estimation simulates accurately);
   the client then adopts ONLY the four sponsored fields (`accountGasLimits`, `preVerificationGas`,
   `gasFees`, `paymasterAndData`) into its locally-built op — sender, nonce, `initCode`, and
   `callData` stay the client's, so the sponsor can re-price gas (its own spend) but never redirect
   what the op does — derives the userOpHash via `EntryPoint.getUserOpHash`, and signs with the
   bootstrap k1 key — validation runs before execution, so the r1 keys are still empty and the raw
   k1 signature is accepted. Bundling is async: `bundle` returns the `userOpHash`, and the resume
   tick below watches inclusion. Success is `Registry.readUserAddress(nameHash) == OxideAccount`
   (and, when an r1 key was sent, that exact key installed on it).

The onboarding orchestration and its collaborators — the registration session + resume tick, the L1
reads, the
`account-service` client (`AccountServiceClient`, pure viem, five routes), passkey→r1
(`oxideWebAuthn`), and bootstrap/stealth key derivation (`oxideAccountKeys`) — live in
`front-core/src/oxide/` as the single, environment-agnostic source (mobile reaches it through the
`front-core-mobile` wrapper). `AccountServiceClient` gates each mutating route with an attestation
over a service-namespaced preimage produced by an injected `AssertionProvider` — App Attest on
mobile, wired by `AccountServiceAttestClient` (which also registers the device's account-service key
once via `/attest/key` and persists it). Local sandbox pairs the backend's `IS_TEST_MODE=true` with
`EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true`, causing mobile to register a dummy account-service key
and skip native App Attest assertions for this client only; release config permits that bypass only
against private/local account-service URLs, and testnet/staging leave it disabled. The `userSignup`
encoders + `OxideAccount` reads come from `@oxide/l1-contracts` via the `l1-contracts-mobile`
wrapper, and a preimage-parity test pins the client's hashes against account-service's so the two
viem copies (mobile `viem`, backend `@aztec/viem`) can never drift silently. A throw out of the
foreground session (`signDomain`, `sponsor`, the bundle POST) leaves the user with no tag, so it
maps to actionable copy via `resolveOxideRegistrationError` (offline / manifest-unreachable /
sponsor-bundler outage / propagation-ambiguous / misconfiguration) rather than surfacing the raw
error; inclusion never fails there, since a submitted op is carried by the resume tick. An
interrupted attempt resumes on the next try — the account re-derives deterministically from the
wallet secret and the session's `readUserAddress`/`409` pre-checks skip the already-landed work —
and a successful claim persists the label to `UserProfileStorage` + the synced Keychain identity map
as own-tag recovery breadcrumbs. The session also accepts an optional `onStage` callback fired as
each network phase begins (derive / claim / broadcast) — the web wallet's onboarding analytics consume
it for per-phase timings; absent, it is a no-op.

**Deposit-gated onboarding.** Registration is by DEPOSIT (docs/proposals/registration-fee.md): the name is registered by funding a registration SIPA whose address commits to the full record and the owner's consent, and a relayer's sweep runs `RegistrationController.register` — verifying the owner's consent, paying the fee to the selected beneficiary, driving `AccountRegistry.registerUser` to write the name, deploying the owner's 4337 account, and bridging the rest. There is no bundler, no sponsored userOp, and no App Attest; the a1 machinery (paymaster/bundler, X/OAuth, the App Attest gate) is retired and `/domain/sign` is now the sole gated route, `OxideAccountServiceRoutes` shrunk to `signDomain`. `startOxideRegistrationSession` prechecks (name already ours → `registered`; held by someone else → `taken`; the account already holding a DIFFERENT name → `already_registered`, carrying the plaintext tag only when a local source maps that hash and the Registry `l2Address` matches — the web wizard routes it to Enter either way, never adopting in place), then **derives the registration SIPA** and persists an `awaiting_deposit` record BEFORE the first backend call. The derivation self-resolves against the manifest resolver's registry key (so the deposit note is discoverable) and binds the registration SIPA to the **registration intent**: a `RegistrationSIPA` clone (`implementation = SIPAFactory.registrationSIPAImplementation()`) whose single committed word is `intentHash = keccak256(registrationData)`, with `registrationData = abi.encode(bytes recordData, uint256 beneficiaryId, bytes32 recipientCommitment)` and `recordData = abi.encode(address owner, AccountRegistry.User{nameHash, l2Address, rollupVersion, publicKey, resolverOperator, resolver})` — the identity record the registry writes plus the payment routing only `RegistrationController` reads, so any swapped routing key or beneficiary is a different address the payer never funded. `User.resolver` is left zero: the registry stamps its own `latestResolver`. The offline `computeSIPAAddress` derives it from `(sipaFactory, implementation, intentHash)` and is anvil-parity-pinned byte-for-byte against the deployed `SIPAFactory.predictSIPA` (`sipaAddress.anvil.test.ts`). The `beneficiaryId` is a client-selected allowlist index (`SANDBOX_REGISTRATION_BENEFICIARY_ID`, 1, which the sandbox deploy seeds; see §3.6) committed into both the address and the consent signature, so a relayer can redirect neither the routing keys nor the fee. The session then obtains the **NameClaim** (plus the operator-signed terms, both returned by `signDomain`) from the bootstrap-key-gated `/domain/sign` — `BootstrapKeyProvider` signs the request's `clientDataHash` with a RAW secp256k1 signature (`x-obsidion-bootstrap-signature`) and the server recovers the subject the claim binds to, so the `keyId` is the bootstrap address, not a synthetic id (testMode still sends the synthetic id against a pass-through gate) — signs the **consent** (`signRegistrationConsent`: the bootstrap key over `consentDigest = keccak256(recordData, chainId, registry)` — the IDENTITY slice only, a RAW ECDSA `RegistrationController` recovers to the key whose `predictAccountAddress == owner`; binding the registry rather than the controller keeps a consent valid across a controller roll, and the routing fields need no consent because the SIPA address already commits to the whole intent), assembles the broadcast payload (`sipaArgs + registrationData + consentSig + domainAuth + signedTerms`), broadcasts the SIPA to relayers, and returns `awaiting_deposit` with the deposit address for the UI to fund. Custody is **"the L1 deposit landed and was swept,"** not a userOp receipt. The record (`PendingRegistrationStore`, one per predicted L1 account, over any plain `IStorageAdapter` on both platforms) holds **no bearer material**: the consent signature is deterministic in the master secret and the NameClaim is re-requestable, so neither is persisted — the record is SIPA-custody bookkeeping (`sipaAddress`, `beneficiaryId`, `depositToken`, a `broadcast` flag, `fundedAt`/`sweptAt`) plus the account's own public r1 key (pinned by value for the later account setup). The NameClaim artifact stays in `NameClaimStore`, written on confirmation from the Registry's `NameClaimed` log (`readNameClaimLog`), so every cached entry is the value the chain holds. The resume tick (`resumeOxideRegistration`, serialized process-wide with the session) collapses to wait / confirm / fail / re-broadcast. Its **detection half needs no secrets and no credential**: the Registry `userByNameHash` read (authoritative — the sweep writes it) closes the record `confirmed`/`failed_taken`, reverse-lookup `getUser` adoption admits an on-chain name only when a local source maps its hash AND the Registry `l2Address` matches, and injected L1 deposit/sweep reads (`RegistrationDepositReader` over `readFundingTransfers`/`readSweepEvents`/`readDepositFee`) mark `funded`/`swept` for progress only. The **re-broadcast half** loads sign-deps lazily and account-scoped (the unlocked secret must derive the record's account) and re-derives the SIPA, re-requests the claim, and re-publishes when the relayer never heard about the SIPA (or a funded deposit is not getting swept past `AWAITING_SWEEP_WINDOW_MS`); `retries` counts armed cycles and escalation (`retries ≥ 3` or 48h) halts silent re-broadcasting, bounding the scarce NameClaim budget (a 429 `reason: claim_attempts_exhausted` closes the record `failed_terminal` with different-tag steering; a plain rate-limit 429 only backs off). Neither platform ties a ClaimFPC step to this record: the L2 subscription still rides the account's **first sponsored batch** (`subscribeContext`, over the cached-or-log-recovered claim), log-gated so it cannot be spent under a tag the account never got. Web additionally runs a **non-deferrable boot detection tick** (credential-free, mounted before unlock); the identity's `pending` marker is the whole presentation gate and only a confirmation write clears it, so a session that died between the record close and the identity write **fails closed** rather than presenting a name the chain refused. The web pending step surfaces the machine state-keyed — a healthy in-flight record shows progress and a status check, the retry leads once a fresh broadcast could help (no deposit landed, escalation, or expiry-scale age), reusing the device passkey first when this tab holds no in-memory keys, then a forced tick pinned to the open record (`expectedRecord`); start-over renders only when abandonment can succeed (`hasCustody` — a funded or swept record keeps its watcher and says so). The same step also renders the campaign deposit reveal (`RegistrationDepositPanel`, registration-fee.md Campaign: Reserve / Instant access / Free names) — the record's address + a QR over the same data, the signed schedule (the terms amounts persist beside the reservation deadline; the controller immutables price only a terms-less claim), and the NameClaim deadline. Instant access is a background effect, not a click: once a tick promotes the record's phase to `funded`, the pending step enters exactly like `confirmed` — `completeSignup` with wizard keys in memory, else `enterWithRecordIdentity` straight from the record — so a deposit above the minimum activates the moment detection sees it. Both platforms poll on a **state-keyed cadence** (web's `startDetectionLoop`, mobile's `RegistrationResumeMount`): fast (5s ± jitter) for a record with custody (funded/swept), slow (45s ± jitter) for records the cadence cannot help, with the record's own `nextAttemptAt` as a floor and a store-listener tick so deposit → confirmed is seen promptly; neither loop arms while the tab is hidden. The badge surfaces read the store **scoped to the active wallet's `l2Address`**, so another wallet's in-flight registration never pins this one's status; the claim ledger's 409s stay typed (`claim_inflight | claim_conflict | claim_superseded`) and render as wait-and-retry on the user's OWN attempt, while a name-policy refusal (`name_reserved` 409 / `name_blocked` 403) is a real loss. **D3a — broadcast transport.** Registration rides the one generic `SIPABroadcaster.broadcast_sipa`, not a separate call — `broadcast_registration_sipa` is gone (§3.3's SIPA-intent rework); registration is just one more intent on the same call. `buildRegistrationIntent(intent, consentSig, domainAuth, signedTerms)` (sdk `services/sipaIntents.ts`) builds the registration intent `(implementation = SIPAFactory.registrationSIPAImplementation(), intentHash, intentData, proofs)`, and `buildSipaBroadcast` sends it exactly as a deposit is sent: the plain SIPA metadata the relayer predicts the address from, the note-delivery pair (`recipient` + `shared_secret_salt`), the `intent_hash_hi/lo` limbs, and the opaque `intent_payload = packIntentPayload(encodeIntentPayload(intentData, proofs))` — which for a registration carries the record and its consent/domain/terms proofs (the ~992-byte payload that dwarfs the private broadcast log). Like every `broadcast_sipa` it delivers the recipient (the payer's own wallet) a `SIPANote` carrying the `intent_hash` limbs so it rediscovers the deposit through the normal discovery path; the oxide-hosted relayer discovers the broadcast, verifies the deposit on-chain, and sweeps the intent, which runs `RegistrationController.register`. That sweep is also the user's own manual exit: the wallet can self-sweep a pending registration deposit exactly as a plain deposit offers "Sweep manually" (§2.4.2), via `buildRegistrationSweepCall` (sdk, mirroring `buildSipaSweepCall`) and its payload-keyed front-core wrapper `buildRegistrationSelfSweepCall`, which assemble the SAME deploy-and-sweep from the broadcast payload the wallet already holds (`sipaArgs` + `registrationData` + the consent/domain/terms proofs), name the user's own L1 address as `relayer` so the pool tip returns to them, and submit over the plain self-sweep's l1Wallet / desktop-bridge channel; the on-chain registration fee still comes out of the deposit, so bypassing the relayer changes who submits, not what is charged. The send is platform-specific because it rides a sponsored L2 tx: web's `createWebRegistrationBroadcaster` publishes over the SAME ClaimFPC-sponsored `subscribe_with_name_claim` rail as a plain self-broadcast — the NameClaim authorizes the subscription before the name is on-chain, so the broadcast pays for itself and folds the account's first-ever setup — caching the fresh claim in `NameClaimStore` first so the subscribe leg resolves it; a locked or absent wallet falls back to a deposit-address-only seam a later resume tick re-broadcasts. The contract + relayer half is vendored oxide (the broadcast rail on the pin). The E-track client surface (name-pick, the deposit panel, and the campaign states above) is built against this same session/detection machine — see §3.8's Onboarding paragraph.

**Signed registration terms + the RegistrationController.** The registration payment policy lives in the **`RegistrationController`** (oxide #511/#530): the registry gates `writeRegistration` on the blessed controller (domain-owner settable, so the schedule rolls by deploy + re-bless, no registry redeploy and no name re-pin), and the controller enforces funded-SIPA caller authentication, the fee token, the floor, the beneficiary allowlist, and **`SignedTerms`** — an EIP-712 signature by the domain owner over `(nameHash, owner, fee, minDeposit, nonce, deadline)` under the controller's own `("Oxide RegistrationController", "1")` domain that DEFINES the schedule per registration: present-and-valid terms replace the immutable `REGISTRATION_MIN`/`REGISTRATION_FEE` (a fully-waived grant signs 0/0; the campaign schedule is $10 minimum + $5 fee, an earned tag signing the fee away), present-but-invalid terms revert rather than fall back, and an empty signature keeps the immutables (the permissionless no-server path). The terms ride `proofs` (outside the `intentHash`), so a re-issue never moves the deposit address; the nonce burns on-chain per use. account-service issues them from `/domain/sign` whenever a `registrationController` resolves at boot (the oxide manifest's, else — a stopgap while oxide's manifest omits the field — the one the registry reports) — the reduced schedule under the `ACCOUNT_FREE_WAIVER_MAX` cap, standard after — quoting each name durably (`terms_grants`: one row per name, nonce globally unique, amounts fixed at first issuance so a re-sign reproduces identical values under a fresh deadline; a terms hiccup degrades to a claim without terms, never a failed claim), with the digest pinned byte-for-byte against the contract strings in `registrationTerms.test.ts`. The **reservation hold** is a hard cap anchored at the holder's first reserve (`ACCOUNT_RESERVATION_HOLD_SECONDS`, default 15 days): a same-key re-sign inside a live hold extends nothing, and the name frees for anyone once it lapses; the NameClaim keeps its short validity window and re-signs freely against a live hold. Client-side, the signed amounts flow claim → broadcast payload → `NameClaimStore` (for the manual sweep) → the deposit floor (`termsFor` seam; the controller's immutables, read off `tuple.registrationController` when the pin carries one — the web wallet's tuple loader fills it from the registry's `registrationController()` as a stopgap while oxide's manifest omits the field — price only terms-less claims) → the deposit rows (waived = signed fee 0).

**Waitlist admission + the nameless wallet.** Wallet entry is gated on campaign admission: the campaign's SIWE `walletAddress` IS the wallet's bootstrap EOA, so the wallet proves key possession to the campaign's cookie-free, CORS-open `POST /api/admission/verify` (EIP-191 over `OBSIDION_CAMPAIGN_AUTH_V1:ADMISSION:<address>:<unix seconds>`, ±300s) and caches a granted verdict (`webwallet.admission`; grants are add-only — but the cache is pinned to the L2 identity it admitted, admits no other, and is dropped by `clearWalletIdentity`, so a successor identity on the same device proves its own grant). The entry rule — enforced identically by `WalletGate`, onboarding completion (`finishSignup`), record-only entry, and `/enter` — is granted **or** a funded/confirmed registration (the paid queue-skip admits the moment the deposit is seen) **or** no `VITE_CAMPAIGN_URL` configured (sandbox/self-host); queued users keep the deposit panel with their line position. `WalletIdentity.handle` is optional: nameless entry ("Enter without one") writes an address-only identity, Home shows a standing "Pick your name" card, registering later asserts the EXISTING root passkey pinned to the identity's address (never a second passkey), `/enter` re-enters a nameless account when admission allows, and tag surfaces (the SIPA deposit address, ClaimFPC sponsorship, XMTP, tag-embedded request links) degrade explicitly until a name exists. Full deltas: docs/proposals/registration-terms-and-admission.md.

**Derivation iteration (no backwards compatibility).** A redeploy that moves the SIPA derivation owes prior records nothing: the registration session re-enters an open record only while its recorded address still re-derives (`eqAddr(prior.sipaAddress, derivation.sipaAddress)`) — a drifted record is simply replaced by the fresh claim — and the resume machine removes a record whose re-derivation disagrees with it instead of retrying, falling back to a fresh claim. No derivation stamps, no cutover classification, no migration UI.

**Self-initiated intent credit (seed + heal).** The `SIPANote` a registration broadcast delivers carries only the intent-hash limbs — no implementation — so the recipient-side note scan (`sipaClaims.syncOneNote`) derives every discovered note as a plain deposit intent, and a registration SIPA's note derives to an address nobody funded. Registration credit therefore rides the known-record scan instead: the registration deps (`OxideRegistrationDeps`/`OxideSignDeps`) carry an optional `seedSipaDeposit`, called with the derivation's claim inputs right after the session derives (and again when a resume re-broadcast re-derives), and the web wallet's `makeRegistrationDepositSeeder` writes the SIPA rail's record (`SIPADepositStore`, phase `broadcast`, idempotent — an existing record wins) — address, `shared_secret_salt`, recipient commitment, recovery address — so the rail credits the bridged remainder like any other deposit: the sync indexes locally-tracked records by salt (`localBySalt`) — a note whose salt matches uses the RECORDED address instead of the deposit-intent derivation — and after the note pass it syncs any live record whose note is absent (discovery raced the broadcast, PXE reset) through the same pipeline, so the record alone suffices to claim. `healRegistrationDeposits` (mounted on the web Home screen) is the catch-up pass for records seeded before the seeder existed or whose seed was lost: with the wallet unlocked it re-derives this identity's funds-bearing registrations the rail does not know and seeds the ones whose address still re-derives; one that no longer re-derives is a previous iteration's and stays unseeded per the derivation-iteration rule above. The resume machine's drift-drop honors the same custody line: a CLEAN drifted record is removed for a fresh claim, but one carrying custody (`fundedAt`/`sweptAt`/`fundingTxHash`) only backs off — money may still be reachable through the rail.

**The re-broadcast nudge is paced.** A funded record whose sweep has not landed within `AWAITING_SWEEP_WINDOW_MS` re-broadcasts, on the theory that the relayer never heard about the SIPA. That window is measured from the LAST broadcast, not from `fundedAt`: `fundedAt` never moves, so keying it there re-broadcasts on every 5s poll once the window passes — one client proof per tick, indefinitely, and hardest exactly when the sweep is permanently failing (an unallowlisted fee beneficiary, say) rather than merely slow. `lastBroadcastAt` is stamped by both the initial broadcast and each nudge.

**A drifted derivation never discards money.** The resume tick re-derives the SIPA and compares it to the record; a derivation that no longer lands at the recorded address means the stack iterated under it (redeploy, new scheme), and a CLEAN record is dropped so the caller falls back to a fresh claim. "Clean" cannot be judged from the record's own flags alone: `fundedAt`/`sweptAt`/`fundingTxHash` are written by deposit detection, which only ever polls the record's CURRENT SIPA, so a deposit sent to the address about to be abandoned leaves no trace on it. Detection itself carries the same backstop: `funded` is the transfer sum when the scan sees anything and the SIPA's BALANCE when it does not, so a deposit the log scan missed still advances the record. The tick therefore reads the old SIPA's token BALANCE before discarding (`RegistrationDepositReader.readBalance`, the sdk's `readSipaFundingStatus`) and holds the record for manual recovery when it holds anything. Balance, not transfer logs: `readFunding` is a bounded, chunked log scan and misses a deposit whose log falls outside the window or is dropped by the RPC, which is exactly the case where the guard has to fire.

**No launch-time reconciliation hook.** There is no per-launch tag-state reconciler: a mid-registration crash is covered by the `awaiting_deposit` record above (the resume tick, not a launch pass, is the recovery engine), pre-cutover gateway tags are abandoned by design (they stop resolving on this lineage, and their later re-registration by someone else is legitimate), and a tag-less wallet recovers through the profile re-enter/verify affordance. The one sponsored non-signup op, `Registry.updateUserL2Address(l2Address, rollupVersion)` (`runOxideL2AddressUpdate` — refreshes a migrated account's record to the current generation so post-migration deposits resolve), belongs to the migration flow: it runs in-flow after a completed migration, and a failure sets the account-keyed `addressUpdatePending` marker that re-surfaces a Retry affordance on later launches (`MigrationFlowProvider`) rather than silently re-signing at boot. Two pieces make that op sponsorable: `account-service`'s `opAllowlist` sanctions it as a single-call shape distinct from the four `userSignup`-led batches (same target/value bounds); and it is signed by the account's ACTIVE auth key — post-onboarding the r1/passkey UserOp signer, since an onboarded account rejects a bootstrap-k1 signature (`AA24`) — with an r1-shaped dummy signature on the sponsor request for accurate estimation.

#### 3.4.4 SIPA deposit-note discovery setup

On a dev.json-shaped oxide env, the wallet wires its PXE to discover oxide's resolver-published SIPA
deposit notes. The Labs resolver broadcasts a `SIPANote` from its L2 account via the
`SIPABroadcaster` Publisher (the manifest `l2SipaBroadcaster`, §3.2.1), and a PXE only decodes notes
from registered senders, for contracts whose artifact it holds. `setupSipaDiscovery`
(`@obsidion/front-core`, `src/oxide/`; mobile drives it from `useSIPADepositFlow`) therefore does
three things: reads the resolver-operator records off the L1 `Registry` and picks the one consistent
with the live manifest (`fetchSipaResolverOperators` / `selectManifestResolverOperator` in sdk —
matching on `oxidePortal` + `depositFeeStore`, because operator records survive deployment rolls and
a stale record points at a retired pool). The registry keeps no operator enumeration, so the
candidate set is the `ResolverOperatorUpdated` log history deduped by operator address, each
survivor's current record read back on-chain and an unwritten one (empty `url`) dropped. It then
registers that record's `l2Address` as a PXE sender, and registers
the Publisher contract (instance from the node, artifact via `getGenerationSipaBroadcasterArtifact`
in `@obsidion/front-core`, `src/oxide/`). The registration shape is per-generation: a 4.3.0 PXE
takes the combined `{ instance, artifact }`, a v5 PXE splits it into `registerContractClass` +
`registerContract(instance)` — the branch keys off `canonicalGenerationStack()`. The setup is
idempotent (PXE upserts). The Publisher artifact is codegen'd in-repo from `vendor/oxide`'s
`sipa_broadcaster_contract` under the same class-id-parity discipline as the oxide token —
compiled with `--inliner-aggressiveness 0` to match oxide's deploy pipeline, with a drift-sentinel
test pinning the local-build class id (and, env-gated, the live instance's). Because per-function VK
sizes differ by generation (v4 4064 / v5 4576 fields), a v4 device must register the v4-compiled
artifact; the loader resolves it through front-core's generation-artifact registry
(`registerGenerationArtifact` / `getRegisteredGenerationArtifact`, mirroring
`registerGenerationStack`), which the mobile platform populates at v4 boot (`v4BootWallet`) with the
inert v4 JSON from its `generations/v4` snapshot — the one artifact source front-core cannot reach
directly. Unregistered (v5 / web), the loader falls back to the canonical artifact from the
`@obsidion/sdk` barrel. The sender-side counterpart is `resolveSipaAddress` in sdk — a CCIP-read
(EIP-3668) resolve of `<label>.<ensDomain>` through the Resolver module's `resolve` → gateway
`OffchainLookup` → `resolveWithProof` round-trip, with viem's `ccipRead` driving the HTTP leg,
returning the recipient's counterfactual SIPA deposit address (zero-address results are rejected —
funding the zero address is unrecoverable; resolved addresses are single-use and resolved fresh per
deposit, never cached). The resolve target is the manifest's `sipaResolver`, not the registry: CCIP
resolution lives in a swappable module the registry points at through `latestResolver`. The
`SIPAFactory`'s CREATE2 predictor `predictSIPA` is exported alongside it for offline-derivation
parity checks. The claim path that consumes discovered notes is the Track 2
deposit replacement (§2.4). When `tuple` is a retired deployment, `resolverFallbackTuple` (the live one) supplies the resolver record if none matches — a same-rollup roll re-points the shared sandbox resolver at the new pool, and only the sender identity is needed to discover the retired Publisher's notes.

The recipient-side offline stealth crypto lives in front-core (`core/services/deposits/sipa/`, pure
compute — no contract call, no RPC): pure-JS mirrors of oxide's resolver-lib on `@noble/curves` (the
upstream rides native libsecp256k1 bindings, which don't load in React Native). It covers the
bilinear ECDH `deriveSharedSecret` (needed only for no-note recovery — a discovered note's
`shared_secret_salt` IS the shared secret), `computeStealthRecipientHash`
(`poseidon2([salt, l2Address], SECRET_HASH)` — oxide's `computeRecipientCommitment`), the recovery
key pair (`deriveRecoveryAddress` = `userPub + secret·G`, `deriveRecoveryPrivateKey` =
`userPriv + secret mod n` — a single scalar add for a discovered note, no search), the EIP-191
`recoverERC20`/`recoverETH` digest + signing helpers, and the offline CREATE2 mirror
`computeSIPAAddress`. The SIPA is a **generic intent** primitive: every SIPA commits to one word, `intentHash = keccak256(intentData)`, and is an ERC-1167 clone of an intent-type `implementation` (`DepositSIPA` / `RegistrationSIPA`) with the six per-SIPA immutables `[intentHash, recoveryAddress, rollupVersion, depositPool, depositFeeStore, resweepable]` embedded as clone args, so the address is `CREATE2(SIPAFactory, salt 0, keccak256(cloneInitCode(implementation, args)))`. The deployer is the **`SIPAFactory`**: a permanent, standalone, permissionless contract deployed once per environment which also owns both intent implementations as constructor-time immutables. Deployment is ungated — the address commits to the implementation, so a clone of a non-blessed implementation simply never passes the resolution module's `isSIPA` gate. `computeSIPAAddress` (`packages/front-core/src/core/services/deposits/sipa/sipaAddress.ts`) takes the factory, the `implementation`, and the 32-byte `intentHash`. A received deposit IS the deposit intent (`intentData = abi.encode(recipientCommitment)`, so `intentHash = keccak256(recipientCommitment)`) and its clone delegates to `SIPAFactory.depositSIPAImplementation()` (read once, memoized). The intent builders live in sdk (`services/sipaIntents.ts`): `buildDepositIntent(recipientCommitment)` and `buildRegistrationIntent(intent, consentSig, domainAuth, signedTerms)` each wrap the vendored intent codec (`@oxide/l1-contracts`: `encodeDepositIntentData` / `encodeRegistrationIntentData` / `encodeRegistrationProofs`) and return `(implementation, intentHash, intentData, proofs)`; the on-chain `SIPAFactory.predictSIPA(implementation, intentHash, recovery, rollupVersion, depositPool, depositFeeStore, resweepable)`, `encodeDeploySIPA`, `SipaDeployArgs`, and the 5-arg `sweep`/`encodeSweep(token, relayer, subsidyManager, intentData, proofs)` come from the same vendored package. Every deploy leg — the relayer's, the self-sweep's Multicall3 batch, the sandbox harness's — targets the factory, never the registry. A redeploy that moves the derivation owes prior records nothing (no stamp, no cutover classifier, no migration): a drifted record is simply replaced by a fresh claim. Deriving the SIPA address from a discovered note is primary-path load-bearing: it locates the L1 `Sweep(index, netAmount)` log that supplies the lazy-claim inputs. It is pinned in tests to an independent viem reconstruction of the clone init code and — env-gated — to a locally-deployed factory's `predictSIPA` on anvil and the deployed `SIPAFactory.predictSIPA` on Sepolia.

The claim path composes those pieces in `syncSipaDeposits` (`@obsidion/front-core`, `src/oxide/`):
page the discovered generic `SIPANote`s (`shared_secret_salt`, `resweepable`, and the intentHash as
two big-endian u128 limbs `intent_hash_hi`/`intent_hash_lo`, which `fetchSipaNotes` recombines into
the committed `bytes32`) off the Publisher (`fetchSipaNotes`, sdk), derive each note's SIPA address
offline (a received deposit resolves `implementation = depositSIPAImplementation`; the note carries
no impl word), read the SIPA's L1 `Sweep` events
(`readSweepEvents`, sdk — the only source of the claim's inbox index + net amount; a bounded
backward scan in 10k-block `getLogs` chunks, since an `earliest → latest` range is refused outright
by rate-limited RPCs, so a sweep older than the look-back needs an explicit `fromBlock`), extract
the deposit's L1→L2 message key from the sweep transaction's portal `Deposit` event
(`readDepositMessageKey` matches on the leaf index — one relayer batch can carry several sweeps),
wait for settlement (`isL1ToL2MessageReady`; the claim asserts the settled root, so claiming earlier
just fails), then `TokenService.claimSweptDeposit` runs the utility `store_deposit`
simulation in the recipient's PXE — no tx, no gas, no proving; `balance_of` reflects the net amount
and the next transfer/withdraw consumes the deposit on-chain (the contract sources its own portal
binding and dedups by inbox index). Known SIPAs keep being scanned: a re-used/topped-up SIPA is
re-swept but never re-broadcast, so later `Sweep` events surface only here, each claiming
independently (`claimedInboxIndexes` on the record). A funded SIPA outside the sweep window can
never be swept and flips to `recoverable` — the window is `fee < balance ≤ TX_AMOUNT_CAP + fee`,
since `Pool.relayedDeposit` hard-reverts at or below the fee floor and forwards `balance − fee` on
to `portal.deposit`, where the protocol's per-transaction amount cap is applied to that FORWARDED
amount and not to the balance, and a sweep always moves the SIPA's WHOLE balance so neither end can
be worked around. The cap is a compiled-in constant with no on-chain getter, read from the
vendored `@oxide/oxide-lib` constants; a sweepable-but-unswept SIPA shows `sweeping`
(the permissionless self-sweep fallback is built by `buildSipaSweepCall` — deploy+sweep atomically
via Multicall3 `aggregate3`, or sweep-only when the SIPA is already deployed; its submission channel
is the deposit UX's external-wallet path). Per-note failures are isolated and retried on the next
sync.

**Funding attribution.** The sync loop also recovers the funder identity the retired ens-gateway used to report: the funding is a plain ERC-20 `Transfer(to = sipa)`, so `readFundingTransfers` (sdk, sharing `readSweepEvents`' bounded-chunk scan shape) reads it client-side over the SAME per-SIPA window as the sweep scan, and the first observed transfer stamps `fundingTxHash` + `fundingFromAddress` on the record (first transfer only; per-top-up attribution would need an array). The read runs only while a SIPA is unattributed — once stamped it costs nothing, so the scan-rationing budget is untouched at steady state. On third-party deposits the funder backfills the sender-wallet display identity (`walletAddress`), which is what threads them under a contact in `buildChatMessages`; a connected-session identity is never overwritten — when the on-chain funder differs (the user paid from a different wallet than the WC session), both are kept and the on-chain pair is the truth, the legacy rule. Attribution also fires the optional `onFundingWalletDetected` hook (the legacy gateway hook's shape) exactly once per SIPA — mobile wires it to `upsertDepositL1WalletContact`, restoring deposit-attested L1 wallet contacts for the EIP-681/manual/third-party paths the WC send-path upsert cannot see (user renames stay protected by `ContactStorage`'s `existing.name ?? incoming.name` merge). The known ceiling is the token-level sender: a contract-mediated transfer (exchange hot wallet, router) attributes the intermediary — same limitation the gateway had. The tx-detail sheet surfaces the funding tx as its own explorer-linked row beside the sweep/claim hashes.

**Scan rationing.** Every address the wallet hands out is single-use and permanent, so the watched
set only grows, and a per-tick full scan of all of them is what exhausts a keyless public RPC's
per-IP budget. Measured: `sepolia.drpc.org` sustains ~4.7k requests/min from one IP and its
documented floor under regional load is 2.5k/min, while a 12s loop over 50 SIPAs at 6 `getLogs`
chunks each spends ~2k/min on its own — before the amplification a 429 triggers, since viem retries
it. Three mechanisms bound the cost without changing what is ultimately observed:

- **A resumable cursor.** `SIPADepositRecord.lastScannedBlock` is the L1 height a SIPA's `Sweep`
  logs have been read through; the next scan resumes there less a 128-block reorg overlap
  (`SCAN_REORG_OVERLAP_BLOCKS`) rather than re-walking the look-back. Re-reading a claimed sweep
  costs nothing (inbox-index dedup), so the overlap is pure insurance. The cursor is held **below
  the oldest sweep a run left unresolved** — pending settlement, or a failed claim — because
  advancing past one drops it out of every future window and the retry never sees it again.
- **A slow lane.** `isFastLane` holds a SIPA on the per-tick lane while a sweep or settlement is in
  flight (`sweeping`, `pendingClaim`) or while it is younger than `FRESH_SCAN_WINDOW_MS` (10 min).
  Settled ones (`isSettledSipaPhase`: `claimed`/`failed`/`recovered`) and older unfunded ones
  re-scan at `SLOW_SCAN_INTERVAL_MS` (5 min), tracked by `lastScanAt`. Skips surface as
  `SipaDepositSyncResult.skipped` rather than silently.
- **Per-run shared reads.** One `eth_blockNumber` bounds every SIPA's scan for the run and is what
  each persists as scanned-through (`readSweepEvents` takes an explicit `toBlock`); the per-token
  fee floor is read at most once per run and passed to `readSipaFundingStatus` as `params.fee` — and
  not at all when no SIPA reaches the funding probe. That head is read with `cacheTime: 0`, in both
  `readSweepEvents` and `syncSipaDeposits`: viem caches `getBlockNumber` for a polling interval by
  default, and since the value is an upper BOUND that is then persisted as the cursor, a lagging one
  hides the newest sweeps and records them as already scanned — the 128-block reorg overlap is the
  only thing that would ever walk back over them. The sdk e2e reads with no explicit bounds
  deliberately, because that is the shape which exposes it.

`SipaDepositSyncResult.active` reports what is left on the fast lane, which is what lets a caller's
poll interval follow: the browser's `useSipaDeposits` polls at 12s while `active > 0` and 60s once
it reaches zero (a locked or failed pass reports nothing, so it stays fast). Together these take a
100-SIPA wallet from ~4k requests/min to ~55, which leaves headroom for viem's retry defaults — a
full retry storm at that volume is ~5% of the measured budget, so the transport leaves them alone.
`l1Transport` (`web-wallet/src/config/env.ts`) is the single seam every browser-side public client
is built on, so endpoint policy (a timeout today, a multi-endpoint `fallback` later) reaches
onboarding, withdrawals, tag resolution and the deposit rail together.

SIPA is the **only** deposit flow: `useSIPADepositFlow` (which mirrors the retired legacy hook's
prop contract) owns the four native screens (connect / detail / history / manual) unconditionally —
the `sipaDepositEnabled` env gate is gone with the cutover, the legacy `useDepositFlow` and the
whole CREATE2 stealth client stack are deleted. Capability parity with the legacy flow: the wallet
picker + WalletConnect sends (through the record-free `sendL1Transaction`/`sendErc20Transfer`
channel), the Coinbase EIP-681 deeplink path, the manual screen's QR/copy/share/refresh (refresh
re-resolves a fresh single-use address; a `validityNote` frames the resolver's ~1-day retention),
progress in the wallet-mode thread (SIPA records render beside legacy rows in `buildChatMessages`,
matched by sender wallet; self-initiated records carry the sender-wallet identity; tapping a row
opens the same tx-detail tracking sheet, the SIPA phases projected onto the legacy five-step
ladder), Activity-tab, home recent-list, and home Pending-tab rows (Activity derives from its
existing `ActivityFeed` subscription — the union already carries the SIPA store; the home surfaces
map the flow hook's records through the same row transform, in-flight-only for the Pending tab — all
rendered with the legacy deposit rows' shape/copy and tapping through to the same tracking sheet),
auto-advance from address screen to progress on funding, balance refresh on completion, and
completion notifications (claimed/recovered/failed collapse onto the bridge producer's done/failed
vocabulary, keyed per inbox index so a re-used SIPA notifies per deposit). Two legacy capabilities
are re-based rather than reproduced: funding detection is client-side (a balance poll while the flow
is open, plus the WC receipt, plus the sync loop's funding attribution above) instead of ens-gateway
push — for third-party deposits the recipient's first observable signal is the broadcast note by
design — and the gateway's TTL/expiry model becomes the resolver retention window. New over the legacy flow: the fee-floor pre-check blocks sub-fee
sends before signing (`amount > depositFee` — the pool hard-reverts at or below it, and a
third-party sender has no client guard), and `recoverable` records surface the `recoverERC20` exit
(`runSipaRecovery`: recovery key derived on-device from the stealth scalar + note secret,
fail-closed on an address mismatch, EIP-191 signature, submitted through the connected wallet to the
user's own L1 address, record flips `recovered` on confirmation).

**Deposit fee display (net vs gross).** Depositing costs two things: the relayer's L1 fee, which
lives on-chain in oxide's `DepositFeeStore` and is read from there (`readDepositFee`), and
`FEE_JUICE_FUNDING_FEE`, the fee juice the L2 claim burns, which has no on-chain counterpart and is
set in `@obsidion/core/constants`. `quotedDepositFee(relayerFee, network)` sums them and is the
single place the two meet, so the user is quoted one number (~\$0.50 at 18dp) and never sees the
split. Every fee the user is shown or gated against goes through it: the web deposit screen, both
receive-from-Ethereum screens, the manual-transfer card, the request-link EIP-681 gross-up, and
every send gate. Sandbox is quoted the relayer half alone — its FPC is funded by the local deploy
with nothing to reimburse, so charging the fee-juice half there would quote a cost that never
lands and set the send gate above what the pool actually takes.

Two things deliberately use the relayer half alone, and would be bugs on the total. Sweepability
(`readSipaFundingStatus`) asks the chain, because the pool's revert floor is that half — quoting
the total there would mark a movable deposit unsweepable and push it to manual recovery. And the
`fee` persisted on `SIPADepositRecord` is settlement data feeding `gross = netAmount + fee`; the
pool only ever took that half, so stamping the total would misreport what the user sent.

The fee is not only the floor gate — it is surfaced as the net a deposit actually credits. It is persisted on
`SIPADepositRecord` (`fee`, raw token units) at the funding-observation write in **both** flows: the
self-initiated hooks stamp it from the on-chain relayer fee, and the third-party sync path
(`sipaClaims.ts`) from the on-chain funding status alongside the gross `amount` — so the net derives before the sweep
lands (post-sweep uses the authoritative `netAmount`). A shared exact helper (`depositAmounts`,
front-core) reconstructs gross / net / fee in base units (`gross = netAmount + fee` once claimed,
`parseUnits(amount)` while pending, net clamped at zero) and owns the display strings across the
deposit-value surfaces: the tx-detail header (net, with gross + fee breakdown rows), the in-flow
receive-from-Ethereum detail step (net header + the real fee in place of "Free"), the Activity row,
and the contact chat bubble all show the **net** that credits the L2 balance — except a deposit that
never credits L2, `recoverable` (no sweep can move it) or `recovered` (it already went back out on
L1), which shows the unsigned **gross** that sits at (or left) the deposit address on both the
Activity row and the chat bubble; a `recovered` bubble's role additionally drops to the neutral
`received-cancelled`, while a `recoverable` one stays pending behind its "Needs recovery" label
(unresolved, awaiting the user's recovery), so neither reads as a receipt on either surface; the two
amount-entry screens keep the **gross** as the
typed/sent amount (it drives the EIP-681 deeplink / transfer) and
render a subordinate "Deposit fee" + "You'll receive" breakdown derived locally in SwiftUI from a
fee prop the hooks pass, mirrored on both confirmation sheets. The two address-display screens (the
receive-from-Ethereum one-time-address screen and the manual-transfer "Onchain Deposit" screen) have
no amount context, so they surface the flat fee as a plain "Deposit fee" row from the same
`depositFee`/`feeReady` props, hidden until the on-chain read lands. The asymmetry is intentional —
entry = gross ("how much do I send"), detail/list = net ("what did I receive").

### 3.5 Backend services

| Service            | Port | Stack              | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------ | ---- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config-service`   | 8083 | Express            | Profile-document registry (§5.3): validates + serves `profiles/<profileId>.json` locally exactly as S3 + CloudFront serves it in staging/prod, plus the `/oxide/sandbox.json` route serving the generated sandbox oxide manifest (`OXIDE_SANDBOX_MANIFEST_PATH`). `pnpm validate` is the strict authoring gate; `pnpm publish:profile` stamps `publishedAt`/`gitSha`, uploads, and invalidates the profile path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `oidc-jwk-cron`    | —    | node-cron worker   | `OidcKeyRegistry` maintenance — Apple+Google JWKS rotation via atomic per-issuer `set_issuer_jwks` (hourly, operator role, PasswordFPC pays sync txs). No HTTP surface and no database; the former `email-registry` HTTP service (JWK-id mirror + prices cache) had no consumers and is removed. **The first config-profile consumer (§5.3):** node URL and every contract address come from one document named by `CONFIG_PROFILE_URL`, with no default — an unset value is a refusal to start, never a fallback to some tier. `src/profileBoot.ts` (leaf + core imports, env and fetch injected; its one side effect is the leaf's identity-gated, swallowed oxide-pin advisory) refuses a `network` other than `NETWORK`, a `profileId` other than `CONFIG_EXPECTED_PROFILE_ID`, and a resolved version whose `oidcKeyRegistry` carries no deployed L2 address — a class-only entry is schema-valid, so that last check is what stops the miss surfacing after the wallet boots. The identity pair closes both mixup axes: `network` catches the wrong chain, `profileId` catches the wrong profile on the right chain, which a URL cannot catch for itself. Failures crash the boot deliberately; the retry loop wraps sync runs, not config.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `account-service`  | 5060 | Express + Postgres | The registration claim server (`docs/proposals/registration-fee.md`): signs the EIP-712 `NameClaim` that lets an L1 account claim its oxide `Registry` name, and beside it the operator-signed `SignedTerms` (`nameHash, owner, fee, minDeposit, nonce, deadline` under the `Oxide RegistrationController` domain, `src/services/domain/registrationTerms.ts`) that DEFINE the registration fee and minimum deposit for that name — the reduced schedule while the `ACCOUNT_FREE_WAIVER_MAX` cap has room, the standard `ACCOUNT_REGISTRATION_{FEE,MIN}` after — quoted durably per name in `terms_grants`, so a re-sign reproduces identical amounts under a fresh deadline (the nonce is single-use on-chain, a separate namespace from the NameClaim's). Forked from oxide's `@oxide/account-service` reference; the ERC-4337 paymaster/bundler, App Attest and X sign-in stacks are gone — registration is paid by the user's own deposit, so there is nothing to sponsor. **Boot config** comes from the config profile `CONFIG_PROFILE_URL` names (§5.3) — the only boot source, on every tier: chain id, `Registry` and `RegistrationController` resolved once from one document chain, plus the L1 RPC, where a non-blank `OXIDE_ACCOUNT_L1_RPC_URL` env value wins and the profile's public node is only the fallback (a keyed endpoint is a credential the public document cannot carry — §5.3), with `src/profileBoot.ts` testable without the database or signers (env and fetch injected; its one side effect is the leaf's identity-gated, swallowed oxide-pin advisory). A boot without the variable refuses — there is no env-address path — so config-service is a hard boot dependency: a new task cycling during a store outage stays down until the store is fixed or the image rolled back (the retrying fetch is the only tolerance). The controller is optional on the manifest (absent, or oxide's zero placeholder, means no terms are issued) — as a stopgap for manifests published before oxide added the field, an absent one is read from the registry's `registrationController()` over the L1 RPC at boot (zero or unreadable stays "none"; the boot event's `registrationControllerSource` says `manifest`, `registry` or `none`) — but once one resolves the standard schedule env is mandatory at boot — defaulting it to 0 would silently sign every registration free. `ENABLED_SERVICES` names the one sub-service, `domain`. Every mutating route is gated by the **bootstrap-key credential** (`src/gating/bootstrapKeyCredential.ts`, header `x-obsidion-bootstrap-signature`): the wallet's own bootstrap key signs the route's service-namespaced preimage, so a signature minted for one operation cannot be spent on another, and the subject is the recovered address — no session mint, no stored key material, no replay counter, since the preimage already binds one exact `(nameHash, userAddress)` pair. The header is exported through `CREDENTIAL_HEADERS` (`src/gating/credential.ts`), which feeds both the `cors()` `allowedHeaders` and the CloudFront origin-request whitelist (`iac/modules/backend-tier/account-service.tf`) — two independent allow-lists, both mandatory, or the edge strips the credential and every gated request 401s. `/domain/sign` runs the **name-policy gate** first (`src/stores/PgNamePolicyStore.ts`): an operator-seeded `name_blocklist` refuses outright (`403` + `reason: name_blocked`) and a global `name_reservations` lock refuses a name held by another subject until its hold lapses (`409` + `reason: name_reserved`; the hold is anchored at first reserve — `ACCOUNT_RESERVATION_HOLD_SECONDS`, 15 days by default — and re-signs never extend it), closing the gap the per-device ledger cannot see; `GET /domain/available` answers the same question read-only. Then the durable two-phase `domain_claims` ledger (`src/stores/PgClaimStore.ts`): one live NameClaim per `(device, name)`, replayed free inside its validity window, a lease for crash re-drive, and a hard `ACCOUNT_MAX_CLAIM_ATTEMPTS` cap whose refusal is a 429 carrying `reason: claim_attempts_exhausted` — machine-readably distinct from the route limiter's 429, because only the exhausted class may terminal-fail a client-side registration; the 409s are typed the same way (`reason: claim_conflict | claim_inflight | claim_superseded`, all wait-and-retry states on the caller's own device+name, never "the name is taken"). A repeat carrying a different `userAddress` is refused only while the stored grant's window is LIVE; past the deadline the signature is unusable on-chain, so the row reissues to the new address from the same per-(device,name) attempts budget. Terms issuance degrades rather than fails: a terms-store error returns the NameClaim without terms, and absent terms the contract's immutable schedule applies. Both deadlines are signed against **chain time** (`DomainService.chainNow`; the profile always supplies an L1 RPC, with `OXIDE_ACCOUNT_L1_RPC_URL` overriding it as the keyed-endpoint credential) because the Registry enforces them in block time and the local Aztec sandbox warps anvil time ahead of wall clock; a configured-but-unreadable clock REFUSES to sign — a claim signed off the wrong clock is not degraded, it is unusable — as a 503 with `Retry-After`, thrown before the ledger is touched so no attempt is consumed, with a ~60s last-good staleness cache bridging RPC blips. Every rate limiter counts in **shared Postgres storage** (`rate_limit_counters`, migration 007, `src/gating/PgRateLimitStore.ts`) rather than per process, so N replicas enforce one budget instead of N: one namespace, `onboarding-gated` on `/domain/sign` (40/15min), keyed on the viewer IP — the service sits two proxy hops deep behind CloudFront → ALB, so `trust proxy` is 2, sound only because the ALB refuses traffic that bypassed the distribution. Keys are stored as `HMAC(ACCOUNT_RATE_LIMIT_PEPPER, key)` — never in the clear; the pepper is mandatory, must be identical across replicas, and is seeded per tier in SSM. Store failures PASS THE REQUEST THROUGH: a limiter bounds load, so refusing everyone over an unreadable counter is a bigger outage than the load. The same pepper, under domain-separated labels (`src/stores/identityHash.ts`), keys `domain_claims.user_address` — an equality-only digest column, so no plaintext L1 address sits in Postgres. Retention: a 10-minute unref'd sweep — skipped under `FREEZE=true` (the kill switch: every mutating handler 503s while `/health` stays live) so an incident investigation never races its own evidence deletion — drops `domain_claims` rows past deadline + 24h (gated on wall-clock row age too, since the deadline is chain time and a lagging L1 head must never make a live grant look expired) and lapsed `name_reservations`; `terms_grants` is never swept, being the durable record of what each name was quoted. The raw-pg transaction stores share one teardown (`src/db/rollbackQuietly.ts`) and both pools carry an explicit connection timeout, so a saturated pool errors instead of hanging. The service holds ONE operator key — the domainOwner (KMS-backed, §4.7; non-rotatable: a leak mints arbitrary names and cannot be rotated without redeploying the Registry, so `FREEZE` is the only fast stop). Deployed to the staging ECS/Fargate tier (`iac/deployment` as staging, reachable at `account.staging.zk.money`, built + rolled by `deploy-backend-staging.yml`) with `desired_count=1` — an operational choice rather than a correctness requirement, since the limiters count in shared storage; at boot the service loads `DATABASE_URL`, `OXIDE_ACCOUNT_L1_RPC_URL`, `ACCOUNT_RATE_LIMIT_PEPPER` and the standard schedule from the tier's SSM bundle (`iac/secrets/manifest.json`) — `loadSecretsIntoEnv` never overrides an existing `process.env` key, so the task definition outranks the bundle and non-secret settings are declared there instead. The `account_service_test_mode` module variable declares `IS_TEST_MODE` + `ALLOW_TEST_MODE` that way — sandbox-parity onboarding (any free tag, no credential, no rate limits), off on every deployed tier (`environment.tf` pins it false: a test-mode wallet presents the placeholder keyId `test`, which breaks the campaign↔wallet same-keyId hand-off behind name reservations), paired with `WEB_WALLET_ACCOUNT_SERVICE_TEST_MODE` on the tier's wallet build (unset — testnet builds fail closed to the real gate). Prod refuses it three ways: a module validation refuses it with `env == "prod"`, `environment.tf` pins it false, and both keys are ALWAYS declared in the task def (pinned `"false"` when off), so the SSM bundle — which never overrides task-def keys — cannot inject test mode either. |
| `zkmoney-api`      | 5070 | Express + Postgres | Self-hosted analytics ingest — the repo takes no third-party trackers. Three append-only tables. `events` (indexed `event` / `session_id` / `created_at` columns plus a `payload` jsonb; `session_id` carries the wallet's persistent anonymous device id — §3.8 Usage analytics): the web wallet fire-and-forget POSTs allowlisted funnel and per-tx `tx_timing` phase-duration events to `/events` under the blanket analytics consent, and the paylink-web + launch-campaign-web landing/waitlist beacons (§3.8.1) POST identifier-free rows to the same route (no `session_id` at all); error text never enters this table, only closed-set failure codes. `error_reports`: the error modal's Report button POSTs full diagnostics (title, message, stack detail, flow context) to `/error-reports` — consent is the click itself, deliberately independent of the analytics gate so user-testing reports arrive even from users who declined analytics; free text may embed tags/addresses, so the table is a debugging aid with a purge-after-~90-days expectation, not a permanent store, and is rate-limited far tighter than `/events`. `paylink_events`: the paylink lifecycle funnel — the two-stage join key, hour coarsening, append-only rationale, and read-time k-anonymity are all specified in §2.3. Reads are plain SQL, except the paylink funnel, which is readable only through its k-anonymous views (`zkmoney_reporting` holds SELECT on the weekly views and nothing on the base table). No IP or geo column by design: the client IP is used transiently for rate limiting and never stored. With `POSTHOG_API_KEY` set, the service dual-writes to PostHog server-side — `/events` passthrough near-realtime, the paylink funnel only as a ~24h-delayed degraded copy under a second pepper (§2.3 PostHog dual-write); unset, forwarding is silently off and nothing else changes. Deployed to the staging ECS/Fargate tier (`iac/deployment` as staging, reachable at `api.staging.zk.money`, built + rolled by `deploy-backend-staging.yml`) with a per-service Postgres DB; at boot it loads `DATABASE_URL`, `ANALYTICS_PEPPER` and `METRICS_KEY` from the tier's SSM bundle and refuses to start if the pepper or metrics key is absent or still the `REPLACE` seeding sentinel. The bundle also carries the PostHog pair: `POSTHOG_PAYLINK_PEPPER` is generated at seed time (present even while forwarding is off), and `POSTHOG_API_KEY` is the optional operator-supplied value that arms the dual-write (§2.3). Ingest mounts under `/v1/usage/*` — the service's versioned namespace on the shared `api.<domain>` host (`/health` stays at the root for the compose healthcheck and deploy --wait). Ingest routes 401 unless the request carries the matching `x-metrics-key` header, stamped server-side by the web wallet's /svc proxy (`web-wallet/ZKMONEY_METRICS_KEY` — same value). Its CloudFront origin forwards `User-Agent` — the service stores it per event/report, and the edge otherwise rewrites it to "Amazon CloudFront" — and `x-metrics-key`, which the edge would otherwise strip before the gate. |

The config profile decouples deploys from code: every service reads contract addresses at startup
from the document named by its profile env pair (§5.3), not from hard-coded constants. Local
sandbox additionally uses
`packages/backend/scripts/deploySandboxOxide.ts` (`pnpm oxide:sandbox:deploy`) to deploy/configure
the local oxide stack, validate/write the local oxide manifest, and generate service env files. It
relocates a freshly deployed EntryPoint's runtime to the canonical address `OxideAccount` pins, and
rewrites the same address into its `SenderCreator` — a separate contract that runs `initCode` and
only accepts calls from the EntryPoint address baked into it at construction, so without that
rewrite every onboarding op deploying its own account reverts `AA97 should call from EntryPoint`.
`pnpm run:deploy -n sandbox` then deploys Obsidion's custom `sponsorFPC` (one run walks the whole
contract graph) using Aztec's canonical sandbox SponsoredFPC only as the temporary deploy payer. Phone smoke funding uses `packages/backend/scripts/fundSipaSandbox.ts`
(`pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>`; root shortcut
`pnpm fund:sipa --sipa <address>`, amount defaults to 1000) to mint the local `TestERC20` and
transfer it to a SIPA deposit address without MetaMask custom-network setup, after checking the
manifest's deposit-fee floor. `packages/backend/scripts/fundSandboxOxideDeposit.ts`
(`pnpm sandbox:fund-oxide`) drives an OxideToken deposit through the L1 oxide portal
(oxide-token supply enters only via the bridge, and the script self-drives the empty blocks
needed for its own L1→L2 message to ripen before handing off), and
`packages/backend/scripts/driveSandboxBlocks.ts` (`pnpm sandbox:drive-blocks`) advances the chain
with empty txs so out-of-band L1→L2 messages and deposits (the SIPA/UI-deposit rail, which has no
self-driver) finalize. This ticker is a double-edged tool: `aztec start --local-network` warps the
chain clock ~72s per block (~9× wall-clock under a 10s tick), so a ticker left running drifts the
sandbox past UTC midnight within minutes and trips the App-Attest FPC's day-freshness check
(§2.2.2). The bring-up scripts therefore run it by default but expose `--no-ticker` — flows that
already mine their own blocks (onboarding/create/claim mine one per tx; paylink funding self-drives)
don't need it, and CI's web-wallet-e2e passes `--no-ticker` (§4.3) so its clock stays inside one UTC
day.

The sandbox dev-env orchestration is unified under `scripts/dev-env/` (shared by web + mobile):
`sandbox-up.sh` (headless full-stack bring-up, `--no-ticker` above), `sandbox-down.sh` (teardown —
kills LISTENERS only via `lib.sh`, so a browser tab connected to the aztec node/dev server is never
reaped with the stack; default keeps per-sandbox state, `--wipe` drops postgres volumes + generated
state, `--wipe-app` uninstalls the booted iOS simulator app), `start-servers-sandbox.sh` (the
backend launcher, moved here from the mobile workspace), and `lib.sh` (shared helpers).
`pnpm sandbox:{up,down}` in both the web-wallet package and the repo root point straight at these
shared scripts (no per-package wrapper); the mobile interactive launcher (`dev-up.sh`) keeps its
per-window Terminal UX but delegates the sandbox backend launch and teardown to them.

Six invariants inside these scripts are load-bearing enough to state. **One deployment slot,
read not hardcoded.** The deploy's envelope is keyed by slot and the sandbox profile generator
refuses an envelope whose slot is not `CONTRACT_SERVICE_VERSION` — so a sandbox deployed into any
other slot never reaches a profile, and the wallet reports no addresses rather than failing loudly. `sandbox-up.sh` builds `@obsidion/core` before any deploy — the deploy scripts read their version pins (`OXIDE_SANDBOX_VERSION_KEY`, `CONTRACT_SERVICE_VERSION`) from its `dist/`, and a stale build silently deploys under the previous keys; `oxide-relayer/run.sh` derives its `OXIDE_VERSION` default from the same pin, and `deploySandboxOxide.ts` writes `OXIDE_RESOLVER_REDIS_URL` (default `redis://localhost:6379`) because the vendored resolver refuses `all` mode without a shared rate-limit store. `sandbox-up.sh`'s `DEPLOY_VERSION`
and the launcher's `CONTRACT_VERSION`/`OBSIDION_VERSION`
therefore all default to that constant (read out of `@obsidion/core/constants`), and the sponsorFPC
funding step is passed the same value; `dev-up.sh` gates readiness on the generated profile
document answering, which exists only after a deploy into that slot succeeded. **One aztec version, read not hardcoded.** The node it
starts, the `aztec-nargo` that compiles the vendored oxide contracts, and the `@aztec/builder` that
codegens their TS bindings must all be the repo's pinned SDK version — bindings emitted by one
builder against another's artifacts do not typecheck. `AZTEC_VERSION` (exported by CI, otherwise
read out of `packages/backend/package.json`'s `@aztec/aztec.js`) selects both the
`~/.aztec/versions/<v>/bin` toolchain and the builder copy in the pnpm store. The builder needs the
store path because it is nobody's direct dependency (it arrives under `@aztec/pxe`), so there is no
hoisted copy to resolve; a hardcoded version there survives a `pnpm bump` as a stale glob that
resolves to nothing and fails the bring-up. The lookup matches the version EXACTLY, by testing the
two pnpm layouts (bare, and peer-suffixed) rather than globbing a trailing `*`: the store keeps
prerelease siblings of the same release, and `5.2.0-nightly.<date>` sorts BEFORE `5.2.0_<peerhash>`
(`-` < `_`), so a loose glob taking the first hit links the NIGHTLY builder while reporting the
pinned version — the silent half of the same failure. Test candidates rather than passing both to
`ls`, too: a literal path that does not exist is not removed the way an unmatched glob is, so `ls`
exits non-zero over it and `set -e` plus `pipefail` kills the bring-up on what looks like a
compile failure. **The embedded anvil gets its own port.**
`aztec start --local-network` always spawns a bare anvil of its own (`aztec.sh`), and
`--l1-rpc-urls` redirects only the node, not that spawn. Left on 8545 it races the P256-enabled
anvil the script started: on linux it merely fails to bind, but on macOS a `127.0.0.1` bind wins
over the script's `0.0.0.0` one and every subsequent L1 call silently lands on a chain with no
P256VERIFY at `0x100` — the stack comes up clean and onboarding then reverts `AA23`.
`ANVIL_PORT=8546` parks the throwaway anvil elsewhere so the precompile probe stays true for the
whole run. **A sandbox deploy's "already deployed" gate keys on `sponsorFPC`**, which the deploy
persists — a paylink address never reaches the registry file, so gating on one re-ran the full
deploy on every warm launch and starved the health waits that follow. **Generated deploy bindings are pin-stamped.** `deploySandboxOxide.ts` deploys
`OxideToken`/`SIPABroadcaster` through the generated `@oxide/noir-contracts.js` bindings, whose
`dest/` is materialized by `sandbox-up.sh` (compile + codegen + tsc) and gitignored — so a `dest/`
left over from an older vendor pin silently deploys the OLD contract classes even after a full
sandbox wipe, and the wallet (whose artifacts track the new pin) then fails with "No artifact
registered for contract class". The materialize step therefore keys on a `dest/.vendor-sha` stamp,
not mere existence: a pin bump rebuilds the bindings before anything deploys. **A backgrounded
launcher is trusted only once it says so.** `start-servers-sandbox.sh` keeps working long after
config-service and account-service answer `/health` — the mock enclave still has to start and
register, the oxide relayer has to finish its runtime build and boot (the deposit-flow e2e needs a
live sweeper), and every service it started is torn down if that fails. `sandbox-up.sh` therefore holds
its endpoint summary until the launcher writes `LAUNCHER_READY_FILE` (at the idle `wait` that is its
steady state) or exits, and fails the run on any endpoint that is not 200 — resolver-service on 5070
excepted, since it finishes a one-time build in the background and gates SIPA deposits only. Absent
that gate the summary was a snapshot taken mid-bring-up, reporting ports the launcher killed seconds
later. Two properties keep it from being reached at all. The enclave wait must clear BOTH enclave
ports: tee-proxy binds the HTTP one and serves `/health` at once, while the enclave behind it binds
TCP 5001 only after Barretenberg CRS init and worker spin-up (`mock-oxide-tee/index.ts` fills the uncompressed `~/.bb-crs` cache in-process before the pool spawns — each worker inits a 1-point CRS that bb accepts only from that cache, so a cold cache otherwise fails every worker and their racing downloads tear the file for other bb.js readers), and registration reaches that backend
through the proxy — so waiting on `/health` alone hands registration the `502`/`ECONNREFUSED` the
wait exists to prevent. And teardown walks the process tree: services start as `( … ) &`, so the
recorded pid is the subshell (or the `run.sh` it tail-exec'd), and killing it alone orphans the
node/tsx server underneath onto init, still holding its port — which the retry's replacement enclave
then collides with as `EADDRINUSE`.

**SIPA sweeper + withdrawal finalizer (oxide upstream, sandbox tooling).** In production, SIPA
deposit sweeping and L2→L1 withdrawal finalization run on OXIDE's own hosted relayer — the wallet
operates no production relayer. For local sandbox parity the repo carries a thin runner at
`packages/backend/oxide-relayer/` (`pnpm start` / `pnpm start:dry`) around oxide's own
`@oxide/oxide-relayer`, run from source at the `vendor/oxide` pin — configuration only, no fork. It
is deliberately NOT a pnpm workspace member: `run.sh` builds a self-contained copy of the vendored
yarn workspace under its gitignored `runtime/` and runs it against the local sandbox. The copy is
load-bearing — the wallet's pnpm install plants node_modules inside the vendored packages, so a
build sharing that tree mixes two `@aztec/foundation` realms and cross-package `instanceof` checks
fail at runtime; one module realm per process. The run requires an explicit sandbox manifest
(`OXIDE_ENV_REGISTRY_URL`, no default — a missing one fails loudly), uses `--resolver-scope all`,
namespaces its sqlite state DB by manifest name plus the live l2Token fingerprint (the relayer
hard-guards against reusing one deployment's DB for another; a name-only tag trips that guard after
every same-URL sandbox redeploy, and the portal is no better a key — it is CREATE-deterministic on a
fresh anvil, so identical across fresh-chain redeploys, while l2Token is the guard's own comparison
key), and reads the SubsidyManager live from that manifest (passed as `--deposit-subsidy-manager`,
plus `--withdrawal-subsidy-manager` in withdrawals mode — the relayer CLI split them with no
cross-fallback; the manager rolls with each deployment, so a stale value points at a retired
contract). The manifest must also carry `current.operationExecutor`: the relayer's env-registry
parse hard-requires it at boot and its L1-operations submitter sends sweep/finalization transactions
THROUGH that contract, so `deploySandboxOxide.ts` deploys the stateless `OperationExecutor`
(vendored `@oxide/l1-contracts` helper) alongside the other L1 contracts and publishes it in the
manifest — a manifest without one kills the relayer at startup with
`Invalid address string: undefined`. `--allow-unprofitable true` keeps the economics floor off, so
it finalizes an exit whatever its tip, absorbing the gas on a local anvil key; `--disable-submission true`
gives a signerless boot/idle check. Modes default to `--modes deposits` (no enclave to back
withdrawals until one is registered — override via `OXIDE_RELAYER_MODES`).

**Resolver-service (oxide upstream, sandbox).** The CCIP deposit-address gateway + SIPA watcher
behind `Registry.resolve()`'s ERC-3668 `OffchainLookup` — `packages/backend/resolver-service/`,
out-of-tree for the same module-realm reason as the relayer (its dependency chain, unlike
`@oxide/tee-enclave`/`oxide-client`/`l1-contracts`, isn't pnpm-buildable via
`scripts/build-oxide-tee.mjs`). Proving is unconditional — there is no mock/stub switch — and proves
against oxide's committed **pinned** `resolver_circuit` (`pinned/{resolver_circuit.json,vk}`, no
local Noir compile). `scripts/build-oxide-resolver-circuit.sh` (idempotent on the vendor sha) guards
the pin: it regenerates the Solidity verifier from the pinned vk into a scratch path and diffs it
against oxide's committed `PinnedResolverVerifier.sol`, since the pinned vk and the on-chain
verifier are independently-generated artifacts that can silently drift, and a mismatch otherwise
only surfaces as an on-chain revert during an on-device resolve. The check is only meaningful under
the bb the pin was MADE with — oxide's `repin.sh` takes it from `@oxide/resolver-proof`'s
`@aztec/bb.js`, the version that proves at runtime, and a different major emits a different verifier
template. `resolver-proof` is deliberately not a workspace member here, so that bb is usually absent
and the guard SKIPS rather than fails: verifying with whatever bb happens to be on hand reports a
divergence that isn't one, and failing closed on it takes the entire dev stack down. Oxide's own
`repin.sh --check` remains the authoritative gate. `deploySandboxOxide.ts` registers the resolver
record with a locally-generated stealth keypair and writes that same private key to the service's
`OXIDE_RESOLVER_PRIVATE_KEY` — the gateway proves with this key and `Registry.resolveWithProof`
binds the proof's resolver pubkey to the record, so reusing an unrelated key reverts every resolve.
It also deploys the service's L2 broadcast Schnorr account (upstream that deploy belongs to oxide's
resolver-cutover step; the SIPA broadcaster hard-fails while it is undeployed —
`deployResolverL2Account.ts` is the standalone recovery op). That account's signing key must come
from oxide's own domain-separated derivation (`deriveSchnorrSigningKey`, the secret under a
`schnorr_signing_key` separator) and not the wallet's default: the broadcaster derives its sender
that way, so the two derivations name different addresses and deploying under the wrong one leaves
the broadcaster's account undeployed. The deploy asserts the derived address matches before spending
anything and writes a deployment-scoped `OXIDE_RESOLVER_DATA_DIR` (l2Token fingerprint): the watcher
persists an L1 scan cursor there, and a fresh chain's tip sits behind the old deployment's cursor,
which the watcher refuses to scan past ("chain tip N is over 64 blocks behind the scan cursor M").

**Mock TEE/enclave (sandbox).** `packages/backend/mock-oxide-tee/` serves the manifest `enclaveUrl`
on `:5071/rpc`, speaking the real `FleetSigner` wire protocol against the stock
`@oxide/tee-enclave` runtime (`EnclaveSession` + `tee-proxy`'s HTTP↔TCP framing) — no
vendored-runtime patching. `deploySandboxOxide.ts` deploys `MockNitroValidator` in place of a real
cert-manager-backed `NitroValidator`; because `MockNitroValidator.validateAttestation` ignores its
input entirely and returns pointers pre-configured via `setRegistrationPtrs` (called immediately
before `registerTee`, using the L1 client's own current block timestamp — Anvil time can run ahead
of wall-clock time in the sandbox harness), the enclave's attestation is a flat, unsigned
`PCR0(48) || userData(32)` byte concatenation, mirroring oxide's own Foundry registration precedent
(`OxidePortalBase.t.sol`'s `_registerSigner`) rather than the real COSE_Sign1/CBOR path
`register_enclave.ts` requires. `EnclaveSession.create()` mints fresh keys every boot, so the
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
vendored **`OxideAccount`**, **`TestERC20`/oxide token** (upstream OpenZeppelin-default ERC-20,
18 decimals), **`Pool`**, and **`OxidePortal`** in `vendor/oxide/l1-contracts`, with deployed
addresses resolved from oxide manifests (`dev.json` / `staging.json`) and mirrored into the address
registry.

The account contract is oxide's vendored **`OxideAccount`** (ERC-4337), which beyond the auth-key +
signup surface exposes a per-account arbitrary KV store — `setData(bytes32,bytes)` /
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
deploy L1 contracts. When the vendored `@oxide/l1-contracts` carries the registration-by-deposit
`AccountRegistry` (a seven-arg constructor), that script deploys the fee token ahead of the registry
and injects the registration wiring — the pinned `OxideAccountFactory`, an initial fee beneficiary
(the sandbox domain owner, allowlist id 0), the fee token, and `REGISTRATION_MIN`/`REGISTRATION_FEE`
(both 0 on sandbox unless overridden by `OXIDE_SANDBOX_REGISTRATION_{MIN,FEE}`) — then seeds fee
beneficiary id 1 via the domain-owner-gated `addBeneficiary` (a stand-in FPC funder, anvil account 1,
overridable with `OXIDE_SANDBOX_FEE_BENEFICIARY`; the deploy asserts it lands on
`SANDBOX_REGISTRATION_BENEFICIARY_ID`), since registrations commit to that id and a non-zero fee
would otherwise make every sweep revert on the missing beneficiary.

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

The launch-campaign browser wallet (React + Vite). It sits at the same altitude as
`wallet-mobile/src` in the layer model (§3.1): features compose the shared front-core providers and
sdk services; `src/platform/` holds the browser implementations of the same seams mobile implements
natively — `WebStorageAdapter` (localStorage namespaced per account under `obsidion.<storageId>.`,
the id a hash of the MSK set on commit and cleared on logout, so several accounts on one browser
keep separate contacts, history and stores; the passkey identity map, the active network and the
`obsidion_config:*` settings — answered on the claim page before any account exists — stay
device-global under `obsidion.`; `clear()` wipes only the active account's namespace, never the
FPC tx-index or the claimed identity), `BrowserContractServiceStorage`, `WebAlphaAuthService` +
`BrowserPasskeyCeremony` (the only `navigator.credentials` caller), and `WebPasskeyIdentityMap`
(device-local recovery breadcrumbs). A browser tab holds exactly one WebAuthn request, so the ceremony owns a tab slot: ceremonies queue rather than overlap, a holder that outstays the handoff window is aborted as wedged, a request waits for a hidden or unfocused document rather than parking where nobody can answer it, and a browser that still reports a pending request is retried on a backoff before the caller is told to reload. `WebAlphaAuthService.unlock()` shares one in-flight ceremony between concurrent callers for the same reason. Contract artifacts and addresses resolve through the shared
`ContractService` (`getArtifactForContract` / `getContractAddress`) — no direct artifact-JSON
imports and no wrapper layer.

**UI shell (desktop-first).** `ui/AppShell.tsx` + `ui/shell.css`: the wallet surface renders in a `SidebarLayout` — a sticky 236px sidebar (brand, Home/Activity/Contacts/Settings nav, the claimed-identity card) beside a scrolling content column (max-width 920px), degrading through three breakpoints: ≤1080px stacks the home grid to one column, ≤900px collapses the sidebar to an icon rail, and ≤640px hides it behind the design-system bottom `TabBarShell` while modals present as bottom sheets — while onboarding, `/enter` and the public `/link` view render in `OnboardingLayout`: an aurora brand panel (wordmark + feature rows, hidden under 960px) beside a centered sheet card hosting the step content. Routed flows (contact pay, paylink, receive, withdraw, my-code, connect) render as a narrow `.ww-flow` column inside the content area. Home is a dashboard: greeting, hero balance with a persisted hide toggle shared with Settings (`ui/prefs.ts`), quick actions, a recent-activity preview (top rows of the shared feed) and get-paid / payment-link cards. Send/Request quick actions open a recipient-picker modal (`ui/PickRecipientModal.tsx`) that routes into the existing contact-pay flow; `/settings` (`ui/screens/SettingsScreen.tsx`) is a single 434px card mirroring the mobile profile: identity header, a "Help us improve" banner, General (hide-balances + analytics-consent toggles, tag, network), Others (Report a bug, FAQ link) and Socials, plus the build version; the feedback and bug-report sheets (`ui/FeedbackModals.tsx`) are UI-only placeholders with no submission backend yet. Log out lives in the sidebar (`ui/LogoutModal.tsx`) and is local-only (clears `webwallet.identity`; the passkey and the on-chain claim survive, so `/enter` recovers). The layout implements the zk.money design-system "Web Wallet" mockup from `@obsidion/web-ds` tokens and components.

**Migration detection (funds-gated).** `src/features/migration/` — `MigrationDetectionMount` (in `WalletGate` beside `XmtpMount`, post-PXE post-unlock) runs one boot probe per signed-in identity: `IntraRollupMigrationService.detectHistoricDeployments` fetches the manifest's retired tuples (`historic.length === 0` is the steady state and costs nothing), then `probeHistoricResiduals` checks each retiring deployment for user value three ways — private balance on the historic `l2Token` (a `TokenService` pinned by explicit address), SIPA deposits, and unclaimed paylink escrows (`paylinkRefundEligibility` over rows attributed by `tokenAddress`, timestamp-before-roll fallback for legacy rows). SIPA detection is same-rollup and storage-free: the mount registers each historic deployment's resolver sender + `SIPABroadcaster` in the live PXE, pages all notes for the signed-in account, derives each address clone-model from the deposit implementation read off that tuple's `SIPAFactory` plus the note's immutable args, and binds `scanRefundableDeposits` to the historic portal over one explicit `[0, shared L1 head]` range (the SDK reader chunks it into 10k-block calls). Live ERC-20 `balanceOf(SIPA)` detects funded/finalized-but-not-yet-swept value; `Sweep` + matching portal `Deposit` events identify swept candidates; the deposit-message nullifier at the current rollup tip excludes deposits already consumed on L2. Thus neither `SIPADepositStore` phase nor `claimedInboxIndexes` participates in the same-rollup result. The probe runs over every entry in `history[]`, so funds stranded on A still surface after a second roll (A→B→C). In-flight withdrawals (`WithdrawalStorage` records in a non-terminal phase) are counted and shown as informational only — their burns are already on chain, so migration neither waits for nor touches them. Each `WithdrawalRecord` is stamped at create with the `deployment` (portal / pool / l2Token) it burned on; `WithdrawalTrackingService` derives the withdrawal id and polls `$isWithdrawalSpent` against THAT portal via the injected `readerForDeployment` factory, so a withdrawal started before a roll still reaches `done` after it (unstamped legacy rows fall back to the boot-time pair). Any residual pops the "Migration detected" modal; Close is a SESSION dismiss only — there is no persisted acknowledge, so funds on a retired deployment re-prompt every boot until migrated. Probes are individually isolated and only ever under-report (failures log a `[migration]` warn); detection failures never break boot. The modal is also the communication surface for residuals migration cannot move, and it points at the existing Activity exits rather than growing parallel action rails. Historic creator escrows count through front-core's `paylinkHasEscrowValue` (refund eligibility minus the within-window rejection, so unexpired links surface too) and split by the same `creatorLinkAction` verdict Activity's buttons use: actionable rows (in-window DIRECT cancel via the policy's `paylinkDirect.claim`, expired EMAIL reclaim via `paylinkEmail.refund_post_claim`) get a "reclaim from Activity" pointer, in-window EMAIL rows show their expiry date ("nothing to do yet" — the boot re-prompt is the reminder), and an expired DIRECT link has no sponsored exit (no direct refund selector in the immutable policy). What makes those Activity buttons work across a roll is `paylinkDepsForRow` (`features/paylink/sponsoredPaylink.ts`): when a row's `tokenAddress` is not the current `l2Token`, `LinkRecoverModal` swaps in a `TokenService` pinned to the historic token and `sponsorTargets` selecting the retired generation's ClaimFPC (`SponsoredPaylinkDeps.sponsorTargets` → `claimSponsorContext({targets})`, the same retired-FPC selection the migration burn uses). Reclaimed funds land as private balance ON the historic token, which the next probe reports as a `balance` residual for the ordinary Migrate action — reclaim-then-migrate composes. In-transit deposits (SIPAs still holding L1 funds) likewise point at the existing Activity-row recovery exit (`recoverERC20` to a user L1 address), whose stuck-sweep offer covers `broadcast` records too — a broadcast record no relayer acknowledged for 30 minutes, the signature of a deposit funded on a since-retired deployment.

**Error handling.** The web wallet has one app-wide reportable error surface (`src/errors/ErrorModalHost.tsx`, mounted beside the router in `App.tsx`). `showReportableError` normalizes caught values into a modal payload with the error message, stack and flow context; the Copy action writes that diagnostic text to the clipboard, while the visible Report action is intentionally inert until the backend report endpoint is wired. Screen actions route their catch branches directly through that helper while preserving their retry/reset state, and `useAsyncAction` does the same for onboarding actions. The host's `error` / `unhandledrejection` listeners are only the final net for failures no caller caught — caught promises never reach those browser events. Error Toasts are not used anywhere in the web wallet; retry buttons and inline validation remain on their owning screens, but operational failures always use the global modal so they cannot be silently swallowed into local state.

**Usage analytics (`src/lib/analytics.ts`).** Every event the wallet emits is a member of the closed `AnalyticsEvent` union, fired through `fireEvent` behind the opt-in consent gate (§3.3 LocalConfigStore) to zkmoney-api's `/events` — no autocapture, no third-party SDK, no identify call. Demo mode (`?demo`, dev-only) forces the gate closed regardless of consent and stubs the error-report POST to a local success, so fixture-driven UI reviews and recordings never write a row to PostHog or Postgres. The wire identity is `sessionId()`, a persistent **anonymous device id** (never derived from account material, wiped with site data), which is what makes cross-session funnels and retention computable. It is derived, not stored: the only persisted analytics key is `zkm_bid`, a random base id that never leaves the device (ULT-740) — both wire ids are one-way SHA-256 derivations of it, domain-separated and UUID-shaped so the `session_id` wire field and server schema are untouched. The server therefore cannot link the event stream to the error-report stream, while a user who reveals the base id to support joins their own two histories deliberately — the reveal surface is Settings → Support ID (`SupportIdModal`), which displays and copies `baseMetricsId()` without ever sending it (ULT-741); the derivation is a public contract pinned by test vectors. Every event carries a coarse `viewport` bucket (`sm` ≤ 640px, `md` ≤ 1080px, `lg`) for the mobile/desktop split — never exact dimensions. Funnels are instrumented per step so drop-off is attributable: onboarding (`onboarding_started` → `onboarding_account_created` → `onboarding_completed`, whose `named` prop separates tag-claiming completions from nameless wallets — the spine is only what EVERY completion emits: `onboarding_handle_checked` and the tag events `onboarding_tag_claimed`/`onboarding_tag_custody` are branch steps, never required: nameless entries skip the availability check and the claim entirely, and passkey hand-offs skip the availability check — a named hand-off still claims), paylink create (`paylink_create_opened` → `paylink_create_amount_confirmed` → `paylink_create_submitted`; success is the `/paylink-events` `created` stage), contact send (`send_contact_selected` → `send_amount_confirmed` → `send_submitted`), withdraw (§2.4.2 events), SIPA deposit (§2.4.1 mechanics; the funnel spine is `deposit_sheet_opened` → `deposit_address_shown`, whose `pooled` prop marks a pool hit vs the Generate fallback, → `deposit_funded`, whose `funding` prop separates the connected-wallet send from an external transfer caught by the screen's funding poll, → `deposit_swept` — the resolve/publish events time only the Generate fallback), and pay-a-request (`request_created` / `request_opened` / `request_paid` / `request_declined`, each with a `source` prop separating contact requests from request links and an amount **bucket** only — an any-amount link reports `"any"`). The campaign↔wallet crossing rides `onboarding_started`'s `entry` prop (`campaign | link | direct`): the campaign hand-off appends a constant `src=campaign` to the `/claim/:handle` deep link (§3.8.1) — a cohort label, never a per-user id, so campaign vs organic is a breakdown on every onboarding panel while the shared bootstrap EOA stays out of analytics entirely. The admission gate reports through `admission_checked` (`outcome ∈ granted | queued | unknown | unreachable`, `surface ∈ gate | enter | onboarding`), emitted once per verify resolution in `admission.ts` for all callers — the WalletGate bounce runs no verify and reports `unknown`/`gate` — with a verify transport failure additionally reporting `action_failed (admission_check)` and the `admission:verify` report context; `hasWalletEntry()`'s fail-closed decision itself is untouched. The registration deposit (deposit-to-skip, the campaign's paid admission path) is a funnel between `onboarding_account_created` and `onboarding_tag_claimed`: `registration_terms_accepted` (`fee_waived` hint + `deposit_intent`) at the terms fork, then `registration_deposit_shown` → `registration_deposit_funded` → `registration_deposit_swept` latched per registration in localStorage (`registrationFunnel.ts`) so the onboarding panel, the feed row, the detail modal, and the manual sweep never double-count one registration, with durations from the durable record's own timestamps; `registration_lapsed` (`phase`) is the abandonment terminal for a reservation that expired unfunded, and `onboarding_completed` gains `fee_waived` from the persisted terms so paid vs free cohorts split every onboarding panel. No registration event carries an address or an amount — the floor is a fixed $10, so there is nothing to bucket. Proving health has three signals shared by the proving flows (`flow` + `stage` props only — the watch spans the whole in-flight phase, and `stage` separates a true mid-prove exit from building/submitting/sign-in): `proving_cancelled` (in-app navigation away while a tx was in flight, from `useProvingOutcome`'s unmount arm), `proving_abandoned` (tab/page teardown mid-flight, from its `pagehide` arm — the keepalive POST survives unload), and `retry_clicked` (a flow re-submitted after a failed attempt). Error reports carry their own derived id (`reportId()`), never the analytics id: reports bypass the analytics consent gate and may quote raw tags or addresses in free text, so sharing the analytics id would let one report de-anonymize the device's entire event stream — reports correlate with each other, never with `/events` rows. Exact amounts, addresses, tags, and error text never leave the device: amounts cross only as `amountBucket` ranges and failures only as the closed `FailureCode` enum.

**Config** is the single seam every network-dependent value flows through: `src/config/env.ts`
`loadConfig()` resolves the env half — the network, node/service URLs, `l1ChainId` + its viem
chain, and `accountServiceTestMode` — which FAILS CLOSED: the gate bypass defaults on only for
sandbox and an explicit `true` is refused on mainnet. The `oxideProfile` is deliberately absent
from that half: only the resolved profile version supplies the pointer (no `VITE_OXIDE_*`
variables exist), so `mergeProfileConfig` is what produces the complete config, and `getConfig()`
throws until `resolveBootConfig` has seeded it — a pre-boot read is a boot-order bug, never a
config without a pointer. Runtime consumers go through that seeded `getConfig()` (and
`getOxideTuple()` for the manifest, fetched once per profile), so a future config change replaces
one accessor, not N call sites. `App.tsx` hands the profile to
`contractServiceOptions.oxideEnvProfile`; onboarding, tag resolution and the SIPA rail all read
the same value, so pointing the app at another tier is a profile-document change rather than a
code edit.

That accessor is what the config service feeds. `resolveBootConfig()` runs before React
mounts: it fetches and identity-checks the profile `VITE_CONFIG_PROFILE_URL` names (§5.3) — the variable is
required, since the wallet has no other address source — merges
the version's `nodeUrl`, `l1RpcUrl` and `accountServiceUrl`, the document's shared `xmtpEnv`, and its oxide pointer
into the config, and seeds `getConfig()`'s cache with the result — so every direct consumer reads
merged values with no re-plumbing, which is the whole reason the accessor exists. An explicitly-set
`VITE_*` still wins over the profile for the endpoint fields, and the profile wins over the built-in localhost defaults. The
analytics endpoint is the one field the seam cannot serve: it is read from `import.meta.env` at
module scope, before any async boot could seed anything. The oxide pointer is merged rather than
passed as a provider option alone, because `getOxideTuple()`, onboarding and tag resolution read
`config.oxideProfile` — feeding only the contract service would let a profile select one stack while
tag resolution used another.

**PXE boot chain**: `boot.tsx` (the HTML entry: a dynamic import of `main.tsx`, so a profiling build
can load zone.js before any other module evaluates — **Profiler** below) → `main.tsx` (root error boundary, then a boot gate that holds the tree until the
config resolves — a profile that cannot be fetched, parsed or identified, or that describes another
network, shows a retry rather than mounting on endpoints nobody chose; there is no other boot
path) → `App.tsx` `createAppServices()` (first
render, not import time — a config throw renders as text) → `ObsidionCoreProvider` →
`PxeBootProvider`, which waits for the network from storage, opens the PXE store, and calls
front-core's shared `initializePXE({ proverEnabled, store })`. The store
(`src/platform/storage/createPxeStore.ts`) is upstream `@aztec/kv-store/sqlite-opfs` scoped
`pxe_data_<rollupAddress>` (the `@aztec/wallets` BrowserEmbeddedWallet convention; a chain wipe
opens a fresh DB). It takes the rollup address, not a node url — `PxeBoot` reads that through
`createNode(nodeUrl, nodeApiKey).getL1ContractAddresses()` before opening the store, so the store
factory stays free of node-transport concerns and the RPC failure happens before the OPFS pool lock
is taken. `nodeApiKey` comes from `VITE_NODE_API_KEY` (§3.2) and is baked, not runtime-injectable:
the desktop launcher's endpoint overrides validate every value as a URL, so a key has no slot there.
There is no unscoped fallback: an unreachable node is a boot error with a retry button, and the boot promise is module-shared so StrictMode's
double effects cannot double-open the OPFS SAH-pool lock. Route gates then layer: `AccountGate`
(PXE + contract service → `AccountProvider`) → `AssetGate` (token service + TEE signer, deliberately
NOT around onboarding — its PXE work starves the sponsored setup tx on the single-threaded browser
PXE) → `WalletGate` (claimed identity) → `UnlockGate`: the MSK is memory-only, so a refreshed
session re-asserts the passkey (`WebAlphaAuthService.unlock()` + front-core's
`unlockError`/`retryUnlock`) before the wallet surface renders.

**Profiler (`src/profiling/`).** A recording overlay that times every wallet, PXE, circuit, oracle, node, HTTP and bb.js WASM call of a flow and draws them as a waterfall with a per-category roll-up — the measurement surface for "where do the seconds go", complementing the coarse per-phase `tx_timing` analytics event (sync / simulation / enclave / witgen / proving) that ships from every consenting session. Ported from aztec-kit's `apps/swap` profiler. It instruments from OUTSIDE: `instrumentWallet` wraps the methods of the live `ObsidionWallet`, its PXE, the node client and the PXE's own sub-services in place, and the interceptors patch `window.fetch`, the circuit simulator's prototype (reached through the PXE instance, so no `@aztec/simulator` import can drag node deps into the browser build), bb.js's two singletons, and `ServiceBase.setTeeSigner` — the point `useAsset` fans the resolved `TeeSigner` into TokenService and PaylinkService, which is the one seam that catches every enclave call without the signer source, front-core or the sdk knowing the profiler exists. The staged-execution finalizer is caught the same way, in transit: `finalize` travels as a property of the options bag `sendTx` takes, so wrapping that method wraps the hook, and the whole TEE phase (§2.2 — membership-witness reads per spent deposit, spend-metadata per nullified note, the token-operation build, then the enclave call) becomes one `tee` span with the gathering RPCs and the enclave sign as its children. `finalize` minus `signTokenOperation` is therefore the assembly cost, which is the number that matters — the enclave leg alone is what `tx_timing.enclave_ms` already reports. Front-core and sdk carry no profiling code and no marker calls. Objects that cannot be patched in place — PXE's caching node wrapper is a `Proxy` whose `get` trap synthesizes methods, and writing through it recurses infinitely — are detected by probing whether a write reads back, and get a facade installed at each property site instead. Parent attribution is causal, not heuristic: each span forks a zone.js zone carrying its id, so concurrent async work is never mistaken for nested work. `VITE_PROFILER` gates it at build time, all or nothing: unset is production (neither the panel chunk nor zone.js is emitted, since the flag is spelled inline at each branch site so the comparison folds and the dead `import()` drops), `true` adds zone.js plus a whole-bundle lowering to `chrome54`, the newest engine predating async/await, because V8 resumes a native async function without ever calling the user-space `Promise.prototype.then` that zone.js patches. There is no un-lowered profiling mode: without the lowering every span is a root and the waterfall carries no causal structure, which is the whole point of it. The lowering is also why a recording's absolute numbers are not production's — read proportions, and compare only against another profiling build — and why a browser target rather than an `esNNNN` one: only the chunk pass tolerates the BigInt literals the wallet and aztec are full of. Every report stamps network, node URL, app version, origin, core count and whether zone tracking was live. Modes and operator recipes: [`src/profiling/README.md`](packages/web-wallet/src/profiling/README.md).

**Onboarding** runs account creation through front-core's shared `useAccount().createAccount` (same path as mobile); the residual web glue — the deposit-gated L1 claim (registration-fee.md), the `subscribe_with_name_claim` batch build, and returning-user passkey recovery (reuse a credential for a new tag; fresh-device enter via on-chain reverse-lookup) — lives in `features/onboarding/oxideOnboarding.ts` over shared front-core primitives; every path seeds the `useAccount` context and persists to `AccountStorage`. The invitation step (`steps/InvitationStep.tsx`) reads a typed handle straight off a live Registry lookup (`getClaimStatus`) — no external sign-in gates it — then chains into passkey creation and `claimTag`, which drives `startOxideRegistrationSession` and gates its one account-service call, `/domain/sign`, through a `BootstrapKeyProvider` (the wallet's own bootstrap key signs the request; `config.accountServiceTestMode` sends a synthetic keyId against a pass-through gate instead, sandbox/e2e only). A fresh claim almost never completes on the spot now — the first-ever claim for a name always returns `awaiting_deposit`, carrying the NameClaim (deadline + signed terms) that `applyClaimOutcome` stashes as `freshClaim` before routing to the pending step; only a re-entry that already matches the Registry gets the immediate `registered` custody hit routing straight to All set.

The pending step (`OnboardingScreen`'s `step === "pending"`) is therefore also the campaign screen (registration-fee.md Campaign: Reserve / Instant access / Free names): whenever the open record's phase is `awaiting_deposit`/`funded`, it renders `steps/RegistrationDepositPanel.tsx` — the record's `sipaAddress` as a `uqr` QR + copyable address, the deployment's flat `REGISTRATION_MIN`/`REGISTRATION_FEE` (`@obsidion/core/constants`), and, only while `freshClaim` is still in memory (never persisted — a reload has the address but no deadline/waiver to show), the reservation deadline and a waived-fee badge when `signDomain` granted one. Instant access rides the same background effect that already routed `confirmed`: once a detection tick promotes the record to `funded`, the pending step enters immediately — `completeSignup` with wizard keys still in memory, else `enterWithRecordIdentity` off the record alone — never waiting on the relayer's sweep. A `?mock=deposit|deposit-free|funded` dev preview (`dev/mockOnboarding.ts`) seeds a synthetic record + claim local to the component, never the real store, and that same effect is skipped whenever the preview is active so iterating on the panel never self-navigates away. The pending step's retry, when this tab holds no in-memory keys, reuses the device passkey in its own click (verified against the record's l2Address) before a forced tick that builds sign-deps lazily from whatever keys are then in memory (`buildRetrySignDeps`) — arms on any deployment now that bootstrap-key signing is the sole `/domain/sign` gate, not just test mode, so a claim stuck there (e.g. a reverted op from an expired NameClaim deadline) clears through the same retry production will use.

**Deferred account setup — batched into the first tx.** Onboarding sends NO tx: after the gasless L1 claim it caches the NameClaim artifacts per L2 account (`NameClaimStore`, front-core, on the shared `RecordStorage` kernel) and lands on Home directly. The first ClaimFPC-sponsored flow (paylink create or claim, withdraw) then rides `subscribe_with_name_claim` instead of `sponsor` — ONE tx that mints the fee subscription, initializes the account (§2.1 `entrypoint_setup_intents_only` takes the batch's account-call slot in place of `authorize_intents`; same intents-only signature hash, so the flow's single passkey assertion covers everything), and runs the flow's own calls. The seam is sdk-side: `ClaimSponsorContext.subscribe` (`ClaimSubscribeContext`: the `NameClaimWitness` + optional setup pubkey) makes the sponsored legs swap account call and entrypoint; web-side, `subscribeContext` (`features/onboarding/accountSetup.ts`) composes the two legs from two INDEPENDENT chain reads — `getIsInitialized()` for the setup call, `has_subscription` for the entrypoint (§2.2) — never from the presence of a local record. The cache survives a landed subscribe on purpose; the gateways only memoize the chain answer (`noteSubscribed`). Contact send rides the same rail (`TokenService.sendTokenSponsored`), so it subscribes and self-initializes exactly like the others; the record's dynamic `setupPubkey` (omitted once initialized) keeps a later subscribe consistent. **EVERY sponsored rail batches, SIPA included**: because the SIPABroadcaster's `broadcast_sipa` is an ordinary batch member rather than an entrypoint (§2.2), the Receive screen's first address publication carries the subscribe and the setup itself — there is no separate "set up deposits" gate, no standalone subscribe tx, and `useSipaDeposits` runs its background sync unconditionally (a `claimSweptDeposit` is a utility simulation, so it never burned the witness anyway; and by the time any deposit exists the first Receive has already subscribed). `claimSponsorContext` registers the ClaimFPC instance in the PXE for every sponsored rail, ahead of the `has_subscription` read it feeds: a PXE holding neither instance nor class throws instead of answering, and that throw reads as "unsubscribed" — replaying the one-per-account claim nullifier on any device whose store never held the FPC (a second device on the same passkey, a wiped browser). The one signature the rail ever asks for is the setup assertion on a still-uninitialized account (only the account's own passkey can enable that key); once any earlier sponsored flow has initialized the account, `pendingSubscribeContext` omits `setupPubkey`, the batch is the broadcast alone, and the whole Receive is signature-free. A wiped device carries no cache, and needs none: `recoverNameClaim` rebuilds the artifacts from the Registry's `NameClaimed` log (`readNameClaimLog`, sdk) using the MSK-derived bootstrap key to predict the OxideAccount, so `/enter` recovery and an FPC redeploy both re-subscribe with no user interaction. Only an account whose tag was claimed by a different device's bootstrap key has no witness to recover; those flows fall back to the SDK's in-tx self-initialization, without a ClaimFPC subscription.

**Paylink** web glue (`features/paylink/sponsoredPaylink.ts`) supplies the web-specific inputs to
the shared `PaylinkService` — the `PaylinkSponsorContext` (ClaimFPC address + artifact + validated public policy manifest) and the
localStorage-parked funding-deposit redemption — and records each create/claim in the shared
`TransactionStorage` through the same `TxLifecycleService` path as mobile: a Pending
`PaylinkTransaction` synth row before sign/prove, the tx hash plus paylink fields (secret, claim
window, share URL) patched after submit. No lifecycle poller runs on web, so the terminal
success/failed status is written as soon as the sponsored call resolves
(`claimSponsoredPaylink` returns the claim tx hash for this); claiming a link this account created
flips its create row to claimed. Amounts parse through front-core's `parseEscrowAmount` at the
token's real decimals (`TokenService.fetchTokenInformation`). The create screen's MAX and overspend gate read `Asset.balanceAtomic` — the exact base-unit balance front-core carries beside the lossy display `balance: number` — so MAX fills `formatUnits(balanceAtomic)` and the gate compares `parseEscrowAmount(...).atomic` as bigint; a Number-rounded 1.999999999999999999 would otherwise submit 2 and revert after proving. Links are self-contained in the URL
fragment; the sandbox e2e funds the account via
`packages/backend/scripts/fundSandboxOxideDeposit.ts` (an L1 portal deposit whose STORE PARAMS
land in localStorage and are redeemed as a free utility sim). The TEE co-signer reaches the enclave through front-core's `createOxideTeeSignerSource`, dialing the manifest's own `enclaveUrl` — the URL the attestation triple binds to `portal`/`pcr0` — because the staging and mainnet enclaves are HTTPS hosts serving `Access-Control-Allow-Origin: *`. Sandbox is the exception: its mock TEE is CORS-free, so `loadConfig` defaults that network to the same-origin `/svc/enclave` vite proxy, and any tier whose enclave predates oxide's CORS fix sets `VITE_ENCLAVE_URL=/svc/enclave` explicitly (`.env.devnet`). Nothing proxies the enclave on a deployed slot, and neither does a packaged desktop tier build — its settings-page retarget rides `__ZKMONEY_ENDPOINTS__` (§3.9) like the node and L1 RPC overrides, so `RuntimeEndpoints` carries `enclaveUrl` and outranks the baked value.

**SIPA deposits** compose front-core's `setupSipaDiscovery`/`syncSipaDeposits` through a
process-singleton gateway (`features/deposit/sipaGateway.ts`); the wallet, `ContractService` and
`TokenService` are injected per call from the shared contexts, and the Home balance renders from
front-core's `useBalance()` — the sync loop only triggers `loadAssets` when a claim credits the
account. Receiving derives the deposit address from the user's own stealth key and publishes it over
the subscription-gated self-broadcast path of §2.2, so the browser carries no resolver-gateway dependency.
Each address is single-use — a view derives its own, so no two senders paying this wallet share one
— at a cost of one proof and one sponsored-broadcast slot per view. The only address carried across
views is one whose broadcast never landed: abandoning it would strand anything already sent to it,
so the next view finishes publishing it rather than deriving over it. That carried entry is keyed
per account AND deployment, since pool and registry roll with every redeploy and a tag can be
re-claimed by another account, and a cross-deployment hit would resume an address this wallet cannot
sweep. The address handed to the user and the address the broadcast publishes are bound together:
the publish is single-flighted per derivation and re-derives independently, refusing to broadcast if
the two disagree.

**Contacts** (`features/contacts/`) is a full-screen route pair inside the wallet gates — `/contacts` (directory) and `/contacts/:idOrTag` (minimal detail) — a sidebar destination, also fed by the Send/Request recipient-picker modal. The directory drives front-core's shared `useContactsDirectory` / `useInlineAddContact` / `useAddContactSheet` with the web registry binder injected (type-ahead resolves over the cached manifest tuple; the add-by-tag sheet commits against a fresh fetch) and composes `@obsidion/web-ds` rows and avatars — `avatarColors` gives the same tag the same gradient as mobile. The detail screen shows the identity header, address-kind line (routable L2 / pending-handshake / L1), delete behind a confirm, and the payments chat: transfers, payment requests, and SIPA deposits merged chronologically (front-core's `buildChatMessages` over the shared stores, explorer-linked bubbles, a catching-up indicator while the inbox syncs). Tag-routable L2 contacts expose a Request compose — the outgoing row persists to the shared `RequestStorage` first, then announces best-effort over the leader tab's XMTP client with the recipient's XMTP address freshly registry-resolved — and Decline on incoming pending requests (monotonic status flip, best-effort signal). Send rides the ClaimFPC-sponsored `TokenService.sendTokenSponsored` (`features/contacts/contactPay.ts`), the same gasless rail as withdraw and paylink. Both compose forms take an optional note (capped at the XMTP content-type limit of 500 chars): a send note is persisted as the outgoing row's `memo` in the same `TransactionStorage.addTokenTransaction` write as the row itself (no second post-settlement write that could fail after funds moved) and rides the `AztecSendTransfer` DM as `memo`; a request note rides the announce and the stored `RequestStorage` row. The web send/request entry is the `/send` panel (paylink shortcut + recent contacts) with the pay flow as a modal over it, landing in the contact chat on success. `/contacts/my-code` mints the user's connect QR + copyable link on the minting deploy's own origin (`<this deploy>/connect#<packet>` via `mintableOrigin`, so a preview links back to itself; the shared share core; XMTP handle derived from the in-memory MSK, tag carried in the packet), recording each per-share uuid in a per-device `IssuedConnectStorage` ledger. Inbound `/connect#` links are received by stash-and-replay across the gates: the packet fragment alone is stashed to sessionStorage at the app shell (consume-once; the fragment is stripped from the URL — nothing outside the fragment is read, so no host label can be mistaken for the sharer's tag), replayed post-unlock as decode + registry verify only, and the contact write plus the queued connect-back (`PendingConnectBackStorage`, flushed by the leader tab's XMTP mount) happen only on the user's explicit confirm — a dismissed confirmation writes nothing. Persistence is multi-tab-safe: `ContactStorage` is constructed at app creation with a `navigator.locks`-backed `contacts-write` mutex (`platform/storage/contactsLock.ts`) so every read-modify-write re-reads the persisted book inside the lock — the connect handshake ledgers (`IssuedConnectStorage`, `PendingConnectBackStorage`) share the same mutex over their own keys — and `WebStorageAdapter.subscribe` (over the cross-tab `storage` event) invalidates the caches. The locks degrade to direct calls where Web Locks is unavailable, matching mobile's single-context behavior. Contacts live in plaintext localStorage; the directory's empty state says clearing site data deletes them.

**Activity** (`ui/screens/ActivityScreen.tsx`) is a list over the shared `TransactionStorage`: token sends/receives, faucet drips, and paylink rows project through the pure `activityView.ts` builder (mobile's admission and label rules), re-rendering on `globalEventEmitter` transaction updates, interleaved newest-first with the bridge `ActivityFeed` rows (SIPA deposits + L2→L1 withdrawals, §2.4.2) and with pending payment-request rows from the shared `RequestStorage`, projected through front-core's shared `buildRequestRows` (the same admission and labels as mobile: incoming "You owe" with Decline/Send, outgoing "Owes you" with Cancel/Remind; a link request offers Share alone — mobile still shows Cancel there, but a minted link is a bearer document whose SIPA is already broadcast, so no local flip revokes it and neither the row nor its sheet pretends otherwise: the payer's landing page reads no status, funds still sweep, and `sipaDepositFulfillsRequest` would flip a "cancelled" row back to fulfilled on payment). SIPA deposits whose address is stamped on a request row are omitted — the request *is* that payment — and once claimed, `buildPaidLinkRows` keeps the fulfilled link visible as a paid incoming row showing what actually arrived (verified receive amount, else deposit net, else the requested amount). A verified L2 receive whose `txHash` matches that row's `fulfillmentTxHash` is likewise omitted (`withoutPaidLinkReceives`); the receive stays in `TransactionStorage` for contact chat. Request actions wire through `features/contacts/requestActions.ts` — shared with the contact chat: decline signals the requester over XMTP, remind re-announces the stored row, cancel is a local status flip. Send routes into the contact send flow carrying the request through router state: the amount arrives pre-filled on the confirm step, an unsaved requester tag works (the send rail registry-resolves it), and a landed send fulfills the request — the local row flips to fulfilled with the tx hash, the requester is signalled `request-fulfilled` best-effort over XMTP, and an unsaved requester is saved as a contact (mobile's confirming-send auto-add). The feed assembly lives in `ui/screens/useActivityEntries.tsx` — shared with Home's recent-activity preview — with each entry carrying direction and pending flags that drive the page's All/Sent/Received/Pending filter chips. Counterparties resolve through front-core's shared `resolveContactByCounterparty` / `resolveContactForTx` (§3.3), so a saved contact renders its name + gradient-initial avatar (`avatarColors` seeded on the contact id, matching mobile) and an unsaved one falls back exactly like mobile — raw tag, truncated address, "Private Money", or "Faucet" for a zero-address mint. The hook owns every detail and exit surface so Home and Activity don't duplicate open/close state: tapping an L2 transaction row opens `TxDetailModal` (mobile's TxDetail sheet): hero amount + status pill, date, and a transaction-id row linking to Aztec Scan; tapping an outgoing request-link row opens `SharePaylinkModal` to re-share the reconstructed URL — the requested amount as the hero over the copyable short URL and the created date, the Copy link / Share pair, then a `Status` / `Note` / `Link expiry` card, so the sheet reads as a request rather than as an outbound paylink (`requestShareStatus` says **Unpaid**, the same word the row uses for the same object, and the fee block states who bears the deposit fee rather than quoting an amount: `Fee — Paid by sender`, then `Received` and a note reading 'You receive <ask>. The fee is added to the sender's total if they pay from an external wallet' — true because the accountless pay page bills the payer requested + fee, so the requester nets the ask. It is forward-looking, so it renders only while the link is unpaid, and an any-amount link keeps the Fee row but promises no figure. A settled link's real fee and net live on the deposit record and are not surfaced here yet); a fulfilled link shows Paid and, when the matching receive has landed, a **Paid by** row (`payerForPaidLink` — saved-contact name or `@tag`). On a creator paylink row that status pill *is* the link's lifecycle — seeded from front-core's shared `paylinkStatusFor` (the same row-derived lifecycle mobile shows: Unclaimed / Claimed / Refunded / Migrated / Expired) and refreshed against the chain on open (web runs no claim reconciler, so the stored claim flag only knows self-claims; refunded/migrated row flags win over a note-gone read since claim and refund share one nullifier) — derived through the same `activityStatusLabel` the feed row's badge reads, so the refresh can only sharpen which lifecycle goes in and an expired link reads as awaiting its reclaim in both places rather than as complete in one. Such rows add the share section: the tap-to-copy claim URL (`CopyableLinkRow` in `@obsidion/web-ds`, shared with request-link and paylink create/view), and Open link into the `/link` view, which offers the same copy affordance while a link is unclaimed. Bridge rows open their own sheets the same way: `ui/screens/DepositDetailModal.tsx` (amounts, addresses, and each L1/L2 leg linked to its explorer) and `ui/screens/WithdrawalDetailModal.tsx` (the tracker's phase ladder over front-core's `WITHDRAWAL_STEPS`, plus what the record is still waiting for via `waitingNote`). Where a record has an exit the row also carries it as a button — Sweep manually / Recover on a deposit (§2.4.2), Finalize manually on a delayed withdrawal, Reclaim funds / Cancel link on a creator paylink whose escrow is still the creator's to take (`creatorAction`, the same `creatorLinkAction` verdict the sheet reaches, off the row's stored flags and the clock since the feed reads no chain) — and each of those sheets is held by value rather than by id, so a submitted exit or recovery outlives the row advancing out of the filtered list under it. The badge each bridge row wears comes from `activityView.ts` (`depositRowStatusLabel`, keyed on the phase alone in the same words `depositStatus` gives the sheet) and from the `WITHDRAWAL_PHASE_LABEL` the sheet exports, so the feed and the sheet a tap opens never word the same state differently — with one exception: a `delayed` withdrawal row substitutes `Pending`, because `@obsidion/web-ds` styles no badge for `Finalizing` and draws an unstyled label as nothing at all. A creator row whose escrow the refresh still finds unspent also carries its **recovery** here — the same one the feed row offers, re-derived against the live status before anything is spent (`features/paylink/creatorLinkActions.ts` gates both, `LinkRecoverModal` confirms both): **Cancel paylink** while `now < fromClaimable` (the sponsored `refund_pre_claim` grace refund), and **Reclaim funds** once `now > untilClaimable` (the sponsored `refund_post_claim` leg the `/link` view already used) — both flavors, and nothing while the claim window is open. The gate is front-core's shared `isPaylinkWithinGracePeriod` / `paylinkRefundEligibility`, read against the chain tip where it is legible, since the escrow checks block time at inclusion. A cancel is bookkept as a refund exactly like the reclaim, and either way the round trip stays one row: the web feed does not admit the `CLAIM_BACK` row at all, and `markCreateRowRefunded` flips the PAY row's `isRefunded`, scrubs its link and stamps the refund transaction on it as `refundTxHash` — that row then reads "Refunded", carries both hashes (the detail sheet adds a **Refund** row linking the second one), and is the only record either transaction has. Listing the refund beside it would double one movement of money: the escrow left and came back. Claim, reclaim and cancel all spend the escrow's one nullifier, so whichever loses the race reverts; that revert is mapped through front-core's `isPaylinkAlreadySpentRevert` / `PAYLINK_ALREADY_SPENT_MESSAGE` on both this sheet and the `/link` view, and everything else stays reportable.

**Request links (create + pay)** — `features/requests/`. Creation (`/requests/new`, inside the wallet gates): `NewRequestLinkScreen` derives a fresh SIPA via `getSipaDepositGateway().depositAddress({ fresh: true })`, awaits that address's `published` promise (`wallet.sendTx` of `broadcast_sipa` — prove + submit, not L2 inclusion), then drives the shared front-core `mintRequestLink` (the same pure mint mobile uses — `Fr.random()` requestId, v3 fragment carrying `sipaAddress`, row stamping) through `createAndStoreRequestLink`, which awaits the `kind:"link"` row into the shared `RequestStorage` before exposing the URL, then renders the `uqr` QR + copy/share. A failed broadcast leaves no row and no URL (retry). The create button surfaces Receive's resolving/broadcasting stage copy while that tx is in flight. Paying: the `/request#<fragment>` route (`RequestLandingScreen`) mounts **outside `AccountGate`** — an accountless visitor pays zero PXE boot — and branches synchronously on `loadOnboardedIdentity()`. With an identity it validates the packet (`validateRequestPacket`: soft expiry, `networkId` vs the node's rollup address, `tokenAddress` vs `tuple.l2Token`; legacy v1/v2 tolerated) and hands off to the existing contact send flow with the request in router state — `ContactPayScreen` starts on confirm for a fixed amount (amount entry for any-amount links), threads the packet's `requesterAddress` into `sendToContact`'s send-time pin, and on success calls `fulfillLinkRequestById`, the link-aware fulfil that signals the requester unconditionally (the payer has no local row for a link — `fulfillRequest`'s applied-gate would silently swallow the signal) with the packet's tag resolved fresh. Home's paste field routes request links too (`pastedLinkRoute` tries the paylink codec, then the request codec). Without an identity the route renders the accountless surface — the `.ww-onboard` two-column shell with the payment panel where the brand panel normally sits (a `--request` modifier keeps it visible stacked under 960px) beside the signup card ("Create an account" / "Enter with your passkey", both carrying `state.next` back to `/request#…` so finishing onboarding re-enters the pay flow). A packet with an embedded SIPA paints **immediately** from the fragment (copyable address + QR; no CCIP spinner); `resolveAccountlessRequest` then reads the deposit-fee floor and upgrades the QR to an EIP-681 `ethereum:<tuple.token>@<chainId>/transfer` URI carrying **requested + deposit fee** (the requester nets gross − fee; any-amount links get an amountless URI plus the fee-floor warning — at or below it the funds strand). The embedded SIPA is the payee: a tag pin (`resolveTagForCommit` + `requesterAddress`) that fails or mismatches is a warning, not a gate. Packets without `sipaAddress` still CCIP-resolve `<tag>.<ensDomain>` (viem-only; single-flight, 60s timeout — the resolver proves per resolution). Accountless limitations are stated on the page and here: legacy links without `tokenAddress` are rejected (token pairing unverifiable), and no XMTP identity exists so **no fulfilled signal is sent**. For a packet that carries `sipaAddress`, the creator's wallet joins a claimed `SIPADepositStore` record to the minted outgoing row by that address (`sipaRequestFulfillment`, armed from `useSipaDeposits`) and Activity collapses the matching deposit into the request row (mobile does the same via `requestLinkedSipaAddresses` on the Activity + Home feeds). Because that collapse hides all deposit-row progress, the pending link row itself reflects the funding→claimed window: `buildRequestRows` takes the linked SIPA records and flips the row's status to "Payment detected" on any evidence of funds (a nonzero balance or a phase past `broadcast`), while "fulfilled" stays gated on `claimed` — the label carries the same in-flight amber a deposit row wears, since it stands in for that deposit, and it has to be in `ActivityListRow`'s `STATUS_STYLE` at all: that component guards the badge on the STYLE rather than the label, so an unmapped label renders nothing and the state disappears from the feed silently (`statusBadgeStyle` is exported so the labels a surface emits can be pinned in a test) — web feeds it `sipaRecords`; mobile passes nothing yet and keeps the plain pending label. An in-app L2 pay of the same link is collapsed the same way: the paid-link row is canonical and the matching receive is omitted from Activity; tapping it shows who paid. Packets without `sipaAddress` (mobile mint / CCIP consume-time resolve) still have no L1 join — the deposit credits via ordinary SIPA discovery but the request row stays pending. `paylink-web`'s `index.html` gains its only JS: a client-side `location.replace` hop that carries the fragment (which never reaches any server) from `paylink.zk.money/request` → the wallet's `/request` (and `/claim` → `/link`), with the wallet origin a TODO constant until DNS lands.

**Messaging (stage 3: full inbox — transfers, requests, connect-backs)** — `platform/xmtp/` implements front-core's XMTP client port over `@xmtp/browser-sdk`. Identity is shared with mobile: signer + inbox address derive from the in-memory MSK (`deriveXmtpSigner(msk.toBigInt())`), the SQLite-over-OPFS DB is encrypted under the shared `deriveKeyFromSecret(msk, "xmtp-store")` key (re-derived every session, never persisted), and warm start (`Client.build`) is keyed by a cached inboxId under `xmtp.v2.inboxId.<xmtpAddress>` (the XMTP address derived from the MSK) so two accounts on one origin each keep their own installation — a leftover unkeyed `xmtp.v2.inboxId` is ignored and dropped after a successful start; a warm start that throws or whose local DB holds no registered installation (stale flag after a wallet re-create, OPFS wipe, or env switch) closes the built client and falls back to a cold `Client.create`, since `Client.build` never registers and every network op would otherwise throw "Uninitialized identity"; XMTP `env` comes from `config.xmtpEnv` (defaults `"dev"`, matching mobile; `VITE_XMTP_ENV` overrides). The browser-sdk's OPFS VFS is single-connection, so the client is visibility-scoped behind the `xmtp-client` Web Lock (KTD-3): `XmtpMount` (inside the unlock gate) constructs it only in the visible leader tab; a hidden leader closes + releases, a visible non-leader holds a pending request and auto-promotes, a hidden non-leader withdraws its request. `messagingCapability()` (Worker + WASM + OPFS + Web Locks) gates construction, and `MessagingBanner` on the contacts surfaces renders "wallet open in another tab" / an unsupported-browser note while directory/add/delete/my-code stay functional. As leader, the mount runs the hoisted receive driver with the full receiver set wired over web adapters (`platform/xmtp/adapters.ts`): `TransferReceiver` verifies incoming transfer DMs through front-core's shared claim-verification factory (`createTokenTransferVerifier` — claims parse, PXE sender registration, `TokenService.verifyTransferClaims`; both platforms' adapters are thin delegates, web adding a transient not-ready guard) with the sender tag always forward-resolved through the Registry with a fresh manifest — the contact cache is display-only — writing verified rows into the shared `TransactionStorage`; `RequestReceiver` lands payment-request lifecycle messages in the front-core `RequestStorage` (serialized under its own `requests-write` Web Lock — the leader's receiver and any tab's compose/decline share the store), and on web the lane is sender-authenticated: a request is accepted only when the DM peer matches the Registry's freshly-resolved published XMTP binding for the claimed tag, and a fulfilled/declined flip only when the peer owns the stored row's tag — mismatches are skipped without persisting, registry transport failure defers and retries, never accepts (mobile stays content-only dispatch until it wires a resolver); `ConnectBackReceiver` completes the handshake loop. Web wires `registerL2` like mobile: a first-time verified sender auto-adds to the contact book (idempotent `addOrMergeContact`; an existing colliding row wins) and the row attributes by the registry-verified `senderTag` (a saved contact's tag wins), with the raw address kept on `senderL2Address` — and no consent writes happen in the receive path (the driver only processes allowed/unknown conversations, matching mobile). Catch-up is explicit (KTD-10): a fresh installation runs a history sync (`sendSyncRequest` + `syncAllDeviceSyncGroups`), and every leader acquisition (unlock / tab promotion) runs one full cursor drain, with the shared inbox state flipping `catching-up → ready` at drain completion or a bounded deadline, whichever comes first (the drain continues in the background) — local content renders throughout; the flag is display-only for chat surfaces. The pending connect-back outbox flushes as the leader comes up. Leader client construction is itself time-bounded: a failed or timed-out construction surfaces as a retryable error banner and retries on the next visibility transition, while the unsupported state is reserved for the capability probe. The shared `@obsidion/sdk` codecs register as-is — browser-sdk's codec interface is the registry-free content-type-primitives shape they already implement. Wallet reset wipes the OPFS DBs + cached inboxId and best-effort revokes the installation (`wipeXmtpLocalState`).

**Withdrawals** (`features/withdraw/`) ride the ClaimFPC-sponsored exit (§2.4.2):
`withdrawGateway.ts` seeds a `WithdrawalRecord` pre-sign, calls
`TokenService.exitToL1PrivateSponsored`, then `markMined` + arms the shared
`WithdrawalTrackingService` — booted once per page load from the tuple via front-core's
`resolveWithdrawalWiring` and an sdk `L1WithdrawalFinalizationReader` over the config's L1 RPC. Web
ships no cancel/race machinery: a throw keeps the record (`failed` only ever reflects a pre-mine
error — the sponsored send resolves after the L2 receipt), and post-mine retries are `tracker.retry`
only ("Check again" on a `delayed` row), never a re-burn. A `finalizing_l1` row that has gone
`delayed` additionally offers "Finalize manually" (`features/withdraw/selfFinalize.ts` +
`WithdrawalExitModal`) — the §2.4.2 self-finalize exit, submitted over the same `L1ExitChannel` pair
as the deposit exits (injected wallet, or the desktop launcher's helper page) with **no destination
prompt**, since the burn already named the recipient. The node and TEE signer come from React
context (`useAztecContext` / `useAssetContext`) rather than a module-level getter, so a locked
wallet is refused at the modal instead of deep in the flow. The Activity tab renders the
`ActivityFeed` union of SIPA deposits + withdrawals and, by mounting `useWithdrawals`, re-arms the
watcher so records left in-flight by a closed tab resume advancing. `WithdrawScreen` offers the
injected wallet's connected account as a recipient quick-pick alongside a pasted address.

**L1 wallet connection (RainbowKit).** `features/deposit/l1Wallet.ts` is the one seam every browser L1-signing path (deposit funding, deposit exits, withdrawal self-finalize, the withdraw quick-pick) goes through, backed by wagmi + RainbowKit. `features/deposit/wagmi.ts` builds the wagmi config from the active network only — `l1ChainFor(l1ChainId)` over the shared `l1Transport`, wagmi state in localStorage (never cookies, which would ride every same-origin API call) and the WalletConnect project id from `VITE_WALLETCONNECT_PROJECT_ID`. `App` mounts `WagmiProvider reconnectOnMount={false}` → `QueryClientProvider` → `RainbowKitProvider` (compact modal, theme mapped onto web-ds tokens) outside every other provider: a page load reads no wallet until the user connects. Every connect entry point (Receive's "Connect your wallet" row, `DepositExitModal`, `WithdrawScreen`) calls `useL1Wallet().connect`, which opens RainbowKit's stock "Connect a Wallet" modal — the Figma design IS that modal, so there is no wallet list of our own. Once a wallet is connected — or on the desktop launcher, whose profile has no wallet extension and approves the transfer on a helper page in the default browser (`isDesktopL1SubmitActive`, the `awaiting-browser` stage with the copyable URL) — Receive's row instead opens `DepositFromWalletModal` ("Deposit from <connector name>"), generating the SIPA address first if none is shown yet (the sheet opens only once the derivation succeeds): amount entry where the typed amount is what lands in the wallet and the L1 transfer is that **plus the protocol fee** (`chargedAmount`, decimal-safe via `parseUnits`; the SIPA-copy path cannot prefill, so there the fee comes out of whatever arrives), a $1 minimum, the wallet's L1 token balance as the ceiling on the charged total (`useL1TokenBalance`, refreshed from a rejected transfer's `InsufficientL1BalanceError`), a Sent / Fee / Received breakdown, the depositing EOA screened through `useScreenedAddress` (Deposit stays disabled until `compliant`; bridge mode has no EOA to screen), a switch-network button while on the wrong chain, then a confirmation step (amount headline; From / Token / Network / Sent / Fee / Received) whose "Confirm deposit" runs `gateway.deposit` (sandbox always mints from the `TestERC20` faucet first). The sheet cannot be dismissed while the transfer is in flight — the address is single-use. The wallet path always moves the **manifest token** (`depositTokensFor(network)[0]`); the picker's other stables exist on mainnet only (the pool's Curve route), serve the copy/QR path, and are not offered elsewhere since they would strand. The protocol fee is fail-closed: a `loadDepositDisplayFacts` failure is reported and Show / Copy / Deposit stay disabled until it loads, so the wallet path can never charge amount + 0 while the pool deducts the real fee. A mined-but-reverted transfer is a failure (`receipt.status` is checked before stamping). The gateway stamps the confirmed transfer onto the record as a `FundingStamp` — `fundingTxHash` plus the connected wallet's `walletName`/`walletAddress` and the picked token's `tokenSymbol` (the record otherwise carries the bridged manifest token's on-chain symbol, which is what third-party deposits show) (stashed until note discovery creates the record, as before) — and Receive opens `DepositDetailModal` the moment the wallet has broadcast the transfer (`onSubmitted(txHash)`, the `confirming` stage): until note discovery creates the store record it renders a client-side `funding` stand-in built from what the send knew (`pendingDepositRecord`: hash, amounts, token, wallet — never written to the store), then the real record as the sync loop advances it. A confirmation failure after the hand-off (`onSendFailed`) drops the stand-in and reports the error; the modal itself is already gone and raises nothing. That loop (`useSipaDeposits`) is mounted once in `WalletGate` (`SipaDepositsMount`, beside `XmtpMount`) rather than on Home, so the store — and any open deposit sheet, on any wallet route — keeps advancing through sweep and claim. The detail sheet is the Figma deposit detail: `$amount` headline over the date, then Status (a per-phase label on the pending badge while in flight — Awaiting funds / Waiting for L1 confirmation / Detecting funds / Sweeping into Aztec / Claiming on Aztec — then Completed, Canceled; the Activity row uses the same words for every phase it names outright), From (`walletName · funder`), Tx Hash, Token, Network, Sent, and — only for a deposit that will credit L2 (`neverCreditsL2` is false and the net is read) — Fee and Received; the deposit address and the sweep / recovery / claim legs stay as explorer rows for testing. RainbowKit's account modal (switch / disconnect) is reachable from the other surfaces' `connect` while connected. `useL1Wallet` wraps `useAccount`/`useSwitchChain` and keeps the deposit's sending account as the app's own selection among the permitted set (`selectAccount`; `switchAccount` re-opens the wallet's EIP-2255 permission picker over the connector's EIP-1193 provider). `getL1Clients` builds viem public/wallet clients over the connector's provider after a wagmi `switchChain`; with no wagmi session it falls back to a bare `window.ethereum` (the demo fixtures install a fake one) with a plain `wallet_switchEthereumChain`, prompting for accounts (`eth_requestAccounts`) since nothing holds permission there — the withdrawal self-finalize exit reaches it with no connect gate of its own. A `from` the wallet no longer permits is refused, never substituted.

**L1 address screening (Predicate).** Every L1 address a user introduces is screened through front-core's `AddressScreener` (§3.3) before it can act: the withdraw form screens the recipient as it settles (debounced `useAddressScreening` once the address parses; Continue requires a `compliant` verdict — blocked shows the policy's reason, a transport error blocks with a retry, and the quick-pick rides the same value-keyed check), `submitSponsoredWithdrawal` re-checks the verdict at the commit point before any record or burn exists (a cache hit for an already-cleared wallet — the relayer is the fresh enforcement), and Add-funds screens the connected depositing EOA, disabling Deposit until it clears. The rationale is relayer parity: oxide enforces the same Predicate policy at sweep/batching time, where a blocked party means a burned-but-never-finalized withdrawal or an unswept deposit — the client check is the surface that says why, and it must run the relayer's `verification_hash` or the two verdicts diverge. Config is resolved in `loadConfig`: screening arms on `VITE_PREDICATE_VERIFICATION_HASH` (the chain then becomes mandatory; env files may carry chain/baseUrl alone and stay inert; a partial set throws), unset means screening off via `passThroughScreener`, which mainnet's `loadConfig` refuses outright. `VITE_PREDICATE_DISABLED=true` is the explicit kill switch for a tier whose vars keep the policy configured (staging via the environment-scoped `WEB_WALLET_PREDICATE_DISABLED`, wired through `deploy-web-wallet.yml` and `deploy-new-version.yml`): it forces screening off ahead of everything else, and mainnet refuses it the same way. `VITE_PREDICATE_API_KEY` is optional: a deployed slot carries no key — the CDN's `/svc` proxy Lambda injects `x-api-key` server-side from SSM (`web-wallet/PREDICATE_API_KEY`), so the key never ships in the public bundle — while a direct dial (dev `.env.local`) still bakes one and `PredicateScreeningService` sends the header only when configured; the relayer stays the enforcement layer either way. `ScreeningProvider` mounts at the asset gate, so every wallet/paylink surface shares one screener and its verdict cache; analytics reports only `screening_blocked` + the flow, never the address. Predicate's API sends no CORS headers, so the browser reaches it same-origin: `baseUrl` defaults to `/svc/predicate`, served by a vite dev/preview proxy (target via `PREDICATE_TARGET`) and, deployed, by the CDN's generic `/svc/*` behavior, whose SSM route table (`web-wallet/PROXY_ROUTES`) allowlists exactly `/v2/attestation` — the app origin never becomes an open proxy. The same behavior serves `/svc/usage/*` (zkmoney-api's `events`/`paylink-events`/`error-reports`), which the deployed build bakes as its `VITE_ZKMONEY_API_URL`. Both predicate paths default to Predicate's production API: it serves every chain (Sepolia included, so network cutover changes only `VITE_PREDICATE_CHAIN` and the policy, never the route), it is where our API keys are issued (each tier 403s the other tier's keys at the gateway), and it is the same base the oxide relayer screens against.

**In-app notifications** (`features/notifications/NotificationsMount.tsx`, `ui/NotificationsPanel.tsx`). The same front-core store and producers as mobile (§3.3): `NotificationsMount` mounts inside `WalletGate`, registers the bridge / transfer-receive / paylink-claimed / reorg producers under `NotificationProducerRegistry`, and runs `createReorgMonitor` while the tab is visible (`visibilitychange` start/stop, boot pass with side effects) — the web wallet previously had no reorg monitor at all. `PaylinkClaimMount` (same gate, not in demo mode) is the creator-side claim sweep that feeds the paylink-claimed producer: front-core's `PaylinkClaimReconciler` with `checkSpentViaPaylinkService` (the shared per-row `isPaylinkClaimed` nullifier sweep mobile's `PaylinkClaimReconcilerMount` uses too; clients supply only the `PaylinkService` and the triggers), run on mount and on every tab-visible transition; it is also what flips a sent link's row to Claimed. The header bell reads `useAppNotifications` (front-core hook over the store) for its unread dot and opens the dropdown panel; closing the panel marks everything read, mobile-style. A row tap marks its entry read and navigates to `/activity` with router state (`openTxHash` for transfer / paylink / reorg targets, `openWithdrawalId` / `openDepositAddress` for bridge ones), which `useActivityEntries` turns into the matching detail modal — no web-side target-resolver layer. Rows show the producer's title + description (the description already carries the amount). In-flight work lives here too, so nothing blocks on it: the bridge producer runs with `liveRows` (§3.3) for deposits and withdrawals, and `features/notifications/txProgress.ts` mints the equivalent row for a send, which has no stored record. A live row spins where a settled one shows its timestamp, and it carries neither a dismiss nor a dismiss-on-tap — its producer retires it. It does not toast either: a toast would land over the passkey sheet, before the user has committed to anything, and the flow pops the panel itself (`openNotificationsPanel`, over the `createExternalState` the bell's open state lives in) once they have. The outcome still toasts — `toastKey` counts a live row and its settled self as different entries, so the same id can toast once it lands. **The hand-off point is `signing-end`** (`provingProgress`, bracketed around the WebAuthn assertion in `platform/auth/webauthnSigning.ts`, mirroring mobile's native sheet): the passkey ceremony is the last beat needing the user, so `ContactPayScreen` and `WithdrawToWalletModal` hold them on `PayWorking` only for the two beats they must be present for — `preparing` until `signing-start`, then `signing` while the sheet is up — and close on `signing-end`, pop the panel, and let the proof finish with no UI attached. Neither renders `PayWorking`'s `proving` / `submitting` beats; those belong to a flow that stays on screen through the proof, which is paylink creation. Both also hand off when the rail resolves without ever signing, so neither can sit on a spinner nothing will clear. Cancel is honoured only during `preparing` (the rail re-checks it at the `proving` stage boundary); past that the passkey sheet's own dismiss is the way out, and it fails the withdrawal pre-mine. The withdraw modal therefore reaches `onDone` — and the tracking sheet the screen opens from it — only when the burn mines before that hand-off; otherwise the notification row is the way back in. A send lands the user in the contact chat, so `sendToContact` writes its `TransactionStorage` row before the proof rather than after the mine and advances it in place — pending with no hash, then the real hash on the `Mining` stage event, then `success` — which is what gives the outgoing bubble its spinner, single tick, and double tick (§3.3) off the same events the notification row reads.

**Cache-first rendering + skeletons.** Every persisted record source renders its last known state before any chain work: `useSipaDeposits` and `useWithdrawals` read through front-core's `useCachedRecords` (§3.3), and `useActivityEntries` folds those hydration flags with the transaction and request stores' first reads into one `hydrated` bit. Home and Activity gate their empty states on it — while false they render `ui/Skeletons.tsx` shimmer rows (and Home swaps the hero balance for a skeleton until `useBalance().balanceKnown` — cached or live — has a value to show) instead of a premature "No activity yet" / "$0.00"; once true, empty means empty. Fresh chain state (the SIPA sync pass, the withdrawal tracker, the asset layer's on-chain fetch) overwrites the stores and re-renders through the same subscriptions. `getSipaDepositGateway()` also kicks store hydration at construction so one-shot readers outside the hook (the contact chat's deposit rows) see cached records via the post-load list-changed emit.

**Build**: the prod build needs two vite plugins (`vite.config.ts`, ported from aztec-kit's
`@aztec-kit/common`). `sqlite-runtime-assets` emits `@aztec/sqlite3mc-wasm`'s `sqlite3.wasm` +
`sqlite3-opfs-async-proxy.js` into `assets/` under their ORIGINAL names — the sqlite3mc loader
resolves both through a runtime `locateFile` the bundler cannot see, so without it the request falls
through to the SPA `index.html`, `WebAssembly.compile` rejects the `text/html` body, the PXE store
never opens and every route sits on the boot splash; only `vite preview` (the e2e) hits it, dev
serves straight from node_modules. `wasm-content-type` is the dev-server twin (vite doesn't set
`application/wasm` for node_modules/@fs paths). In-browser WASM proving is real and
Playwright-covered (`e2e/`): ~26s wall-clock for claim + sync + prove + mine on a 16-thread desktop.
`e2e/migrationDetection.spec.ts` drives REAL same-rollup rolls: fund on deployment A (balance, an unclaimed SIPA, a withdrawal still in flight), run `oxide:sandbox:roll-portal --no-relayers` twice (A → B → C, so the funds sit two deployments back), own the historic + current relayers for the run (spawning A's between the rolls — each roll rewrites `sandbox.historic.json`), then Migrate from the modal and assert the home balance equals the migration SIPA's `Sweep` amount, the withdrawal lands on L1 and reads Complete, and the unclaimed SIPA keeps re-detecting. It consumes the sandbox (fresh `sandbox:up` per run) and sets `actionTimeout` so a missing control fails instead of hanging.

### 3.8.1 Launch campaign (`packages/launch-campaign-web`)

The waitlist front end owns picking and reserving a name (registration-fee.md Campaign); the wallet
(§3.8) owns the deposit + register step, since only it can derive the SIPA — that needs the
wallet's own keys, not the campaign's reservation credential. `src/screens/Register.tsx` is the
whole flow: a name field, then one click that creates the campaign account and reserves the name.

**Campaign account** (`src/registration/campaignAccount.ts`) replaces the earlier Sign in with X
gate: a WebAuthn passkey (`src/registration/passkeyCeremony.ts`, a verbatim copy of the wallet's own
ceremony — no Aztec/PXE dependency, so nothing else about the wallet's account stack has to come
along) whose PRF output derives a master secret and, from that, a secp256k1 "bootstrap" key
(`src/registration/campaignKeys.ts`), reimplementing `@obsidion/sdk`'s `deriveMskFromPrfOutput` and
`@obsidion/front-core`'s `deriveBootstrapKey` byte-for-byte in plain `viem` rather than importing
those packages (the campaign app carries none of the wallet's Aztec/PXE tree). This is deliberately
**not** the wallet's bootstrap key: it is the campaign's own credential, rooted in its own PRF salt
(`CAMPAIGN_MSK_PRF_SALT`, distinct from the wallet's `MSK_PRF_SALT`), so it can never collide with or
substitute for the identity the wallet later derives from its own passkey ceremony at hand-off. The
bootstrap key signs both the reservation request and, separately, a Sign-In-with-Ethereum message
that logs the browser into the campaign's own session (Better Auth's `siwe` plugin) — two different
signature shapes over the same key.

**Reserving a name** (`src/registration/accountServiceClient.ts`) calls the claim server's
`/domain/sign` (§3.5) through the campaign's own `POST /api/registration/reserve` proxy
(`src/api/registration.ts` — account-service listens on 8060, off the SIP ports 5060/5061 that
browsers and undici `fetch` reject as unsafe; this same-origin proxy also avoids CORS). The `userAddress` bound to the claim is the
campaign's own bootstrap EOA, not a predicted OxideAccount: the campaign never deploys or owns the
L1 account a real registration would name, and the Registry's `register()` doesn't require them to
match anyway (only the claim's `nameHash` is checked against the registration record on-chain,
registration-fee.md §Registry) — reserving only needs some valid, honestly-labeled address bound to
the claim. A successful reservation still returns a real signed `NameClaim` (plus a waiver when the
"first 500 free" cap has room); blocked/reserved-by-another/rate-limited refusals map to the UI's
taken/blocked/retry steps via the account-service client's typed classifiers.

**Hand-off** (`src/registration/handoff.ts`) is a plain deep link, `<wallet origin>/claim/<handle>`
— the wallet's existing signup wizard (`OnboardingScreen`, `/claim/:handle`, §3.8), unmodified. The
URL carries a constant `src=campaign` param the wallet stamps as the `entry` cohort on its
onboarding analytics — a label shared by every hand-off, never a per-user or per-link id. The
wallet mints its own passkey and its own claim there; the campaign's reservation only needs to hold
the name for the short window (`ACCOUNT_RESERVATION_LEASE_SECONDS`, §3.5) it takes the user to get
there — there is no shared key material to carry across the link, by design.

**Campaign analytics (`src/lib/metrics.ts`) + error reports (`src/lib/errorReport.ts`).** The waitlist funnel reports through **identifier-free pings** — `campaign_landing_view` (source, page) → `campaign_name_checked` (first verdict per visit) → `campaign_reserve_started` → `campaign_reserved` (fee_waived) → `campaign_queue_viewed` → `campaign_granted_seen` → `campaign_launch_app_clicked`, plus `campaign_reserve_failed` with a closed `code` set (`taken | blocked | passkey_cancelled | retry`) — each a bare count: no id, no cookie (`credentials: "omit"`), closed prop sets, no free text. The `source` prop is the closed acquisition-channel taxonomy (`email | x-post | x-ads | invite | direct`, `lib/traffic-source/constants.ts` — campaign links are minted with `?utm_source=<value>`, exactly): `src/lib/trafficSource.ts` resolves it on landing (fresh utm_source → invite arrival → X referrer → stored cookie → direct), strips `utm_source` from the URL, sets the first-party `lcw_src` cookie for tagged arrivals (the `lcw_invite` pattern), and the sign-up hook stamps it onto `user.signup_source` beside `referred_by_invite_code` — an out-of-vocabulary value counts as direct, so raw referrers and query strings never persist or forward. That is the consent decision, made explicitly rather than assumed: pings that process no personal data need no consent surface (the §3.8 paylink-web landing-beacon precedent), and post-signup pings stay on the same identifier-free footing rather than graduating to a per-user stream, so nothing beyond the campaign ToS is required — the ToS covers the server-side Postgres facts, which are the per-user record. The pings ride the wallet CDN's `/svc/usage` proxy exactly like the paylink beacon (CORS-simple `text/plain` POST, key stamped server-side, response unreadable cross-origin — fire-and-forget by construction), landing in zkmoney-api's `events` table as platform `campaign-web` and forwarding to the shared PostHog project under the same `FORWARDED_EVENTS`/`FORWARDED_PROPS` discipline. Error sheets (reserve, eligibility, queue engagement, push) carry a one-shot Report link into zkmoney-api `/error-reports` with campaign-prefixed contexts (`campaign:reserve | campaign:eligibility | campaign:queue | campaign:push`): consent is the click itself, and the report id (`lcw.rid`, a campaign-local random UUID) joins reports to each other and to nothing else — the pings carry no id it could ever meet, and reports are never forwarded to PostHog (§3.5 invariant). The Postgres **facts forwarder** (`src/api/factsForward.ts`, `pnpm facts:forward`, deployed as the `lcw.facts-forward` db-admin Lambda task) is the server half: it copies the durable milestones — `campaign_signup` (source, referred), `campaign_access_granted` (lane ∈ grant|queue|deposit, stamped by the grant writers in `access.ts`; the wallet's paid path writes nothing back yet), `campaign_reward_awarded` (type), `campaign_eligibility_claimed` (category, awarded), `campaign_invite_visited`/`_converted`, `campaign_push_delivered`/`_clicked` — directly to the shared PostHog project with day-truncated timestamps, closed prop sets, and one constant distinct_id (`campaign`), so facts trend and ratio but never form per-user paths. Postgres stays authoritative: per-stream `(last_ts, last_id)` cursors in `posthog_facts_cursor` advance only after a batch is accepted (re-runs never double-count) and `--reset` rebuilds the PostHog copy from scratch. Unset `POSTHOG_API_KEY` keeps the pipe off. Panels, go/no-go thresholds against the ~20k target, and the share-on-X / seeded-rows data-quality caveats live in `docs/analytics/campaign-dashboards.md`.

### 3.9 Desktop launcher (`packages/web-wallet-desktop`)

An Electron app that runs the web wallet entirely on the user's machine — the escape hatch for when zk.money's hosting is down. Electron acts as a packager and process manager only: it serves the built wallet bundle from a loopback HTTPS server that reproduces the hosted deployment's serving contract (the CDN's — `iac/modules/backend-tier/modules/web-wallet`), and launches the user's real Chrome pinned so the wallet's production origin resolves to that local server. Because the page runs at the real origin, the passkeys users registered on the hosted wallet keep working with no server of ours involved — and real Chrome supplies the iCloud-Keychain / Google-Password-Manager passkey integration Electron's own Chromium lacks.

L1 transactions (funding a deposit) can't use a wallet extension — the dedicated profile has none — so the launcher bridges them: the wallet hands the prepared transaction to the launcher, which opens a helper page in the user's *default* browser (plain-HTTP loopback, where their real MetaMask lives) for approval and reports the hash back; the same channel is the intended path for future self-submitted flows such as rollup-exit refunds.

For outages the app degrades along two lines. Endpoints that are only *views or transport* — the L1 RPC, the Aztec node, and the enclave URL — are user-overridable on a settings page served by the launcher itself. Endpoints that define *trust anchors* — the config-profile and oxide-manifest sources, and every contract address — are deliberately not editable, and stay that way until those documents are signed. The profile has no offline fallback by design: it is fetched on every launch and a document that cannot be fetched or validated is a fatal, retryable boot error, since serving a stale one would boot against addresses the deployment has moved off. The desktop bundle therefore survives a wallet-hosting outage, not a config-CDN one. Onboarding (account-service) is inherently single-origin and simply unavailable during an outage: existing accounts work, new registrations don't.

The bundle executes under the production origin, so packaging, signing, and distribution are security-critical: release macOS builds are signed + notarized when the signing secrets are configured, Windows signing is pending a cloud-signing service, and releases ship a `SHA256SUMS` file. The package is not a pnpm workspace member (own npm lockfile). Build, configuration, the settings/override mechanics, and the tag-triggered installer release workflow are documented in the package's [README](packages/web-wallet-desktop/README.md).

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
  wired into CI.
- **Mobile E2E:** Maestro YAML flows (`packages/mobile/wallet-mobile/maestro/`) for iOS simulator;
  black-box, no source access needed. Not yet wired into CI.
- **PreviewApp:** SwiftUI `#Preview` blocks executed via Xcode (optionally driven from Claude Code
  via `xcrun mcpbridge`).

### 4.2 Test layout

| Package                | Tests live in                                                                                                      | Notes                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`                 | —                                                                                                                  | Library has no runtime; checked transitively + via core-isolation guard.                                                                                                          |
| `contracts`            | `ContractService` unit tests (Vitest); `oidc_key_registry/src/test.nr` TXE suite (`aztec test`)                    | Vitest requires `@obsidion/core` built; TXE tests run in-process, no sandbox.                                                                                                     |
| `sdk`                  | `packages/sdk/test/{alpha_account,paylink,token,email,migration,obsidion-wallet,pending,testnet,token,utils,xmtp}`           | Sandbox + Postgres required. `migration/` covers two distinct flavors: the v4→v5 ROLLUP cutover (frozen snapshot, second PXE, pinned class ids — driven by `run-migration-tests.sh`), and `portalMigration.test.ts`, a same-rollup oxide DEPLOYMENT roll (portal A → portal B) which needs none of that machinery and runs as a plain sandbox spec. |
| `front-core`           | per-class unit tests                                                                                               | Builds sdk first transitively.                                                                                                                                                    |
| `backend/*`            | per-service `vitest.config.ts`; backend-root `test/fpc/` FPC-helper suite (`pnpm test:fpc`, own sequential config); the rest of backend-root `test/` via `pnpm test:unit` (`vitest.unit.config.ts`, excludes `test/fpc/`) | `account-service`, `zkmoney-api`, FPC deploy helpers. `test:unit` needs no sandbox but does need the contract artifacts + built sdk, so CI runs it in the `fpc-helpers` job.                                                                                                                          |
| `proving-progress`     | minimal unit tests                                                                                                 | EventEmitter only.                                                                                                                                                                |
| `mobile/wallet-mobile` | Vitest unit + Maestro YAML                                                                                         | E2E flows: `onboarding.yaml`, `faucet.yaml`, `send-token.yaml`, `browse-all.yaml`.                                                                                                |
| `web-wallet`           | Vitest unit + Playwright e2e                                                                                       | CI `web-wallet` job runs typecheck + Vitest (builds the front-core chain first); Playwright e2e uses its own bundled Chromium (`playwright install`) and needs the sandbox stack. |

The SDK tests are the heaviest suite: each subdir requires a sandbox on `localhost:8080` and
Postgres on the standard port. CI brings these up sequentially in `ci-sandbox.yml`.

### 4.3 GitHub Actions (`.github/workflows/`)

| Workflow                     | Triggers                                                                                                                                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml` | push (main/alpha/next), PR (incl. `ready_for_review`) | **The only required status check.** A `detect` job resolves the PR's (or pushed commit's) changed-file list into domain flags via the GitHub API — the domain table itself lives in `.github/scripts/detect-domains.mjs`, which also runs as a CLI (`git diff --name-only origin/next... | node .github/scripts/detect-domains.mjs`) to check what a diff would trigger before pushing. It conditionally calls each suite below as a `workflow_call` sub-workflow (plus one inline job: `desktop-checks`, the `desktop`-flagged fast pass over `packages/web-wallet-desktop` — `npm ci --workspaces=false` with the Electron binary download skipped, syntax check, and the electron-free smoke test; installer builds stay on release-web-wallet-desktop.yml's tag/dispatch cadence), and a sentinel `gate` job `needs:` all of them with `if: always()`. Branch protection requires `ci / gate` and never an individual job name — GitHub resolves a skipped `needs` as passed, so a docs-only PR reports green with every suite skipped, and no matrix-interpolated job name has to be pinned. `gate` checks `detect`'s own result too: an errored `detect` skips every suite, which would otherwise read as green on a run that tested nothing. `detect` fails open — an edit under `scripts/` or `patches/`, a root manifest/lockfile change, or a diff past the changed-files page budget sets every flag except `mobile`, which keeps a narrower catch-all of its own (`ci-bb-rn.yml` plus the bb-rn helper scripts) because macos-15 minutes are the scarcest runner resource in the repo. `.github/**` is deliberately outside that list: a workflow or CI-script edit lands in nearly every PR of the CI stack and would otherwise book the full suite each time. The cost is that a CI-only PR exercises nothing — a change to a suite's own workflow has to be proven by a PR that also touches that suite's sources, or by `workflow_dispatch`. Documentation — `**/*.md`, `**/*.mdx`, and everything under the top-level `docs/` vault — is dropped before flags are computed, so a docs PR runs nothing but `detect` and `gate`. That exclusion cannot be a `paths-ignore` on the workflow: a filtered-out workflow never reports `ci / gate`, and branch protection then strands the required check at "Expected" and blocks the merge. Push events resolve the full `before...after` compare range rather than the tip commit — `next` permits rebase merges, which push N commits. The suites it calls carry no `pull_request`/`push` trigger of their own; a second trigger there would double every run. |
| `ci-unit.yml` | via `ci.yml` (`app`/`sdk`/`mobile` flags) | Merged `ci-backend.yml` + `ci-core.yml` + `ci-mobile.yml` into one matrix — four suites over a single setup definition instead of three near-identical workflow files, three pnpm-store cache entries, and three sets of setup minutes. `config-client` (the leaf: tests plus a `typecheck:test` gate, which is what holds its `toContractServiceConfig` output structurally aligned with core's hand-written snapshot type) + `config-service-host` + `oidc-jwk-cron` + `zkmoney-api` + `paylink-web` (the landing-page beacon privacy contract, jsdom over `index.html`): matrix. `core-isolation` (former `ci-core.yml`): runs `scripts/verify-core-isolation.mjs` — walks compiled `dist/` and fails if `@obsidion/core` resolves into SDK/contracts or `@aztec/*/dest` runtime code. This is the structural guard on the layering rule. `mobile-wallet (vitest)` (former `ci-mobile.yml`): builds `@obsidion/core`, runs Vitest in `wallet-mobile`. `detect-domains`: `node --test` over `detect-domains.test.mjs`, because a routing rule that stops firing is indistinguishable from a passing suite; it asserts in particular that `packages/front-core/src/oxide/**` sets `backend` (so account-service's manifest-loader parity test runs when front-core is the drifting side) and that `packages/front-core/**` sets `sbx_profile_consumers` (so a breaking export reaches the xmtp-bot typecheck built against it). `xmtp-bot` and `web-bench` are deliberately NOT rows here: both resolve `@obsidion/sdk`, whose `dist/` needs the contract artifacts only ci-sandbox's `build-contracts` job produces, so they live there instead (§ below). Per-suite matrix flags (`needs_oxide`, `needs_foundry`, `build_core`, `build_oxide`, `run_mobile_install`) gate the setup steps each suite actually needs. |
| `ci-drift-guards.yml` | via `ci.yml` (`drift_pay` flag, passed as a `workflow_call` input); daily schedule (the oxide-manifest job only); dispatch | Static drift guards over committed artifacts and constants — no compile in CI. `paylink-drift` + `oxide-manifest-drift`: static drift guard over the paylink pipeline (no compile in CI). PR job runs **Check D** (`ZKJWT_VKEY_HASH` == plain-Poseidon2 hash of the committed zkJWT vk at `circuits/zkJWT/target/vk/vk` — no paylink address or key is baked into bytecode, so the vk pairing is the one repo-internal invariant left to enforce). Scheduled job runs **Check E** (the live oxide entry's publish-stamp == the pinned version's `oxide.expectedEntryTimestamp` — this catches oxide publishing under the same stack since the pin, which a git sha cannot distinguish; a mismatch cannot itself say whether that publish was a content-identical republish or a new deployment, so the fix text tells the operator to compare before re-pinning; the epoch sentinel means no producer has recorded one and reports informationally rather than as drift). It is gated to `schedule`/`workflow_dispatch` alone: a red there means oxide published, which should alert rather than block a PR or red the push gate on `next`. The job runs under the `staging` GitHub environment, because the profile id it follows (`WEB_WALLET_CONFIG_EXPECTED_PROFILE_ID`) is a tier-scoped environment variable — the same one the staging web-wallet deploy bakes — and a repo-level copy would let a prod dispatch read the staging document. Remedy for D drift: `pnpm recompile:paylinks`; for E: compare the live entry against the validated deployment, then record the live timestamp in the staging profile. |
| `ci-bb-rn.yml` | via `ci.yml` (`mobile` flag); `workflow_dispatch` | macos-15. Asserts all 8 crypto fixture categories committed and version-coherent with `@aztec/bb.js`; resolves `BARRETENBERG_VERSION` from `Nargo.toml`, reducing a `-nightly.<date>` tag to its base release because barretenberg is fetched as a GitHub **release asset** and only stable tags publish one (the two carry an identical `barretenberg/` tree; `bbrn-resolve-bb-version.sh` and the mobile `build.sh` fallback both apply it); builds bb-rn.js TS + Rust slice for sim-arm64; boots iPhone simulator dynamically; runs `bbrntester.app`; scrapes `[BBRN_TESTER]` markers via os_log + console-pty; waits up to 25min for `ALL_TESTS_DONE`. This is the **cross-impl crypto parity gate** between TS/WASM and iOS Rust. Two wall-clock optimizations: the finished frameworks (`BBRN.xcframework` + the per-generation `BBRN_v4`/`BBRN_v5` built by `build-generations.sh`) are cached as one unit under an exact-input key (hash of all tracked `native/Rust/**` + `native/Rust-v5/**` sources + the build scripts + barretenberg tag + Xcode version, with **no** `restore-keys`: any input change rebuilds from source, so a stale framework is never served, and the Rust toolchain/cargo-cache/build steps are skipped on a hit); and the simulator boot is kicked off in the background right after Xcode selection so it overlaps the builds (a `bootstatus` gate before install/launch preserves ordering). |
| `ci-postgres.yml` | via `ci.yml` (`backend`/`sdk` flags) | Two jobs. `account-service` (typecheck + store/unit vitest on a throwaway Docker Postgres). `zkmoney-api-views` pins the paylink reporting views' privacy algorithm — the open→claim k=5 floors, the funnel view's `link_opened` exclusion, and the `zkmoney_reporting` grant surface — on its own throwaway Docker Postgres (`test:pg`; the vitest globalSetup applies every migration twice, so replay safety is part of the contract). |
| `ci-launch-campaign.yml` | via `ci.yml` (`launch_campaign` flag: `packages/launch-campaign-web/`) | Typecheck + the package's full Vitest suite (auth flow with X OAuth mocked, eligibility proving, invites, rewards, push). A `postgres:16` service container feeds `TEST_DATABASE_URL`, so `tests/migrations.test.ts` runs the checked-in **Postgres** migrations from a completely fresh database on every CI run (fresh-start SQLite migrations run in-suite regardless) — a broken migration fails here before `pnpm db:migrate` can meet a deployed database. A second job installs the pinned nargo (`1.0.0-beta.20`, the version the artifact was built with and `@noir-lang/noir_js` runs), runs the eligibility circuit's `nargo test`, and recompiles to assert the committed `lib/eligibility/circuit/eligibility.json` matches on the functional fields (`noir_version`/`hash`/`abi`/`bytecode`; `file_map` embeds machine paths), so a `main.nr` change cannot ship a stale artifact. Self-contained: no oxide submodule, no `@obsidion` build chain. |
| `ci-sandbox.yml` | via `ci.yml`, one `sbx_*` flag per consumer job (seven) — so an `xmtp-bot`- or `web-bench`-only change reaches this workflow through `sbx_profile_consumers` alone, and `sbx_fpc` covers `packages/backend`'s unit and FPC suites | `build-contracts` compiles Noir once, caches its own build for skip, and uploads `target/` as a run-scoped artifact; the seven consumers each `needs: build-contracts` and fan out in parallel, downloading that artifact — `build-contracts` → {`contracts-unit`, `sdk-tests` (sandbox; sub-tests: alpha_account, OIDC key registry, token, paylink variants), `fpc-helpers` (the backend `test/fpc/` FPC deploy-helper suite via `pnpm test:fpc`, plus two sandbox-free steps that live here because they need this runner's artifacts + built sdk: the backend `pnpm test:unit` for the ClaimFPC config fingerprint, and the sdk `feePaymentMethod/` suite for the gas inventory — the derivation canary and the declared-limits arithmetic, which no sandbox run can catch since sandbox fees sit ~200,000x under testnet's), `front-core`, `profile-consumers` (the `xmtp-bot` and `web-bench` suites plus their typechecks; here rather than in `ci-unit` because both resolve `@obsidion/sdk`, whose `dist/` needs this workflow's contract artifact, and `ci-unit` has no producer for it — it additionally builds front-core, whose `dist` xmtp-bot imports directly, and pins `foundry: always` because its SDK-chain cache is keyed separately from the Aztec cache the default `on-cache-miss` follows), `web-wallet` (builds the front-core chain, then typechecks + Vitest-tests the browser wallet; no sandbox), `web-wallet-e2e` (brings up the full local stack via the shared `scripts/dev-env/sandbox-up.sh` (`pnpm sandbox:up` from `packages/web-wallet/`; under GitHub Actions the script first frees ~25GB of runner disk by deleting preinstalled toolchains the stack never touches — the builds, sandbox chain data, and per-spec PXE LMDB stores otherwise exhaust the stock image mid-run, failing LMDB commits with `mdb_txn_commit: 5`/ENOSPC) — anvil+P256, `aztec start --local-network`, vendored-oxide compile, oxide/obsidion/ClaimFPC deploys, backend services + mock TEE, run with `--no-ticker` (the block ticker's ~72s/block warps race the chain clock ~9× wall speed and drift it past UTC midnight, tripping the App-Attest FPC day-freshness check of §2.2.2; these specs self-drive any blocks they need) — then runs the Playwright e2e (`onboarding`, `paylink`, `smoke`, `migrationDetection` — the last stubs the oxide manifest via `page.route` so the funded account's real deployment becomes `history[0]`, proving the funds-gated migration modal) against a `vite preview` prod build with Playwright's own bundled Chromium, cached in `~/.cache/ms-playwright`; the suite runs in profile mode against the sandbox profile `sandbox-up.sh` generates and serves on 8083; in-browser proving is **off** via `VITE_PROVER_ENABLED=false` — the sandbox sequencer accepts unproven txs, so the flow runs in seconds, and real WASM proving is exercised locally, not per-PR)}. `sdk-tests` is a 4-shard matrix: the seven vitest invocations keep their exact commands, env, and services (each shard runs its own sandbox), but are distributed across parallel runners balanced by measured duration, so the job's wall time is the slowest group rather than the sum of all seven. The sdk claim-FPC suites (`test/fpc/`: NameClaim sponsorship, OxideToken TEE paylink, and the SIPA self-broadcast suite) run in the `fpc-helpers` job instead — its runner has the same sandbox + sdk build, and it otherwise runs a single suite. The `fpc/` run includes the ClaimFPC Merkle-policy benchmark (`claimFpcBench.test.ts`: per-circuit gates via `profileTx`, metered DA/L2 gas, mined fee, per batch shape); the job publishes its markdown table to the run's step summary and uploads a `claim-fpc-benchmark` artifact only when the run actually rewrote `packages/sdk/benchmark/claim-fpc-merkle/` — the results are committed, so presence alone would let a skipped benchmark republish the committed table as a fresh measurement. `packages/sdk/benchmark/claim-fpc-baseline/` holds the pre-Merkle numbers the current results are diffed against. The `fpc/` run also includes the transfer-flow benchmark (`transferBench.test.ts`: the web wallet's simple L2 send — the ClaimFPC-sponsored TEE-attested transfer in its steady-state `sponsor` and folded first-send `subscribe_with_name_claim` shapes, plus a plain TestToken transfer isolating the asserted-note + `publish_da` cost; because those shapes are staged, the bench simulates and runs the finalizer itself and profiles the FINALIZED payload — capsules, `publish_da` and all — where a naive `profileTx` of the builder's payload would only see the preparatory sim shape). Same publish-if-rewritten mechanics into `packages/sdk/benchmark/transfer-flow/` and a `transfer-flow-benchmark` artifact. In `sdk-tests` and `fpc-helpers` the sandbox launches in the background and readiness is gated after install + SDK build, overlapping its warm-up with work that does not need it. |
| `codex-pr-review.yml`        | PR carrying the `codex-review` label (opened/synchronize/reopened/ready_for_review/edited-base/labeled; skips drafts, fork PRs and Dependabot) | Advisory automated PR review, opt-in per PR via the `codex-review` label and split into two jobs so the model never holds write access: a read-only `review` job (`contents: read` + `pull-requests: read`) checks out the PR merge ref (falling back to the head ref), collects findings already posted by earlier runs (GraphQL review threads filtered to first comments authored by github-actions carrying the severity badge, including resolved threads, merged with the machine-readable `codex-findings-v1` record each published review embeds so summary-only findings are covered too; deduped by path + normalized title, size-capped, and degrading to an empty list on any failure rather than blocking the review), and runs `openai/codex-action` (pinned by SHA, `sandbox: read-only`, `drop-sudo`; `OPENAI_API_KEY` is a repository Actions secret) with a repo-specific prompt covering funds/privacy/fee-sponsoring-abuse priorities, Noir constraint safety, amount arithmetic and the layering import rule, returning findings as strict JSON; the prior findings are embedded in the prompt with an instruction to compare by substance and not re-report the same underlying issue (resolved or not), so re-reviews after new commits only surface genuinely new issues. A separate `publish` job (no OpenAI secret, `pull-requests: write`) parses that JSON, drops any finding whose path + normalized title exactly matches a previously posted finding as a safety net behind the prompt-level dedup, and posts one grouped review with inline comments plus the hidden `codex-findings-v1` record, rendering unparseable or unanchorable findings in the summary body so a malformed response can't read as a clean review; when everything was already reported, the summary says "no new issues" with the prior count rather than claiming a clean review. Per-PR concurrency cancels superseded runs; `allow-bot-users: claude[bot]` lets Claude-authored PRs be reviewed. Advisory only, never a merge gate.                                                                                                                                                                                                                                                                                                                                                                                            |
| `add-oidc-aud-staging.yml` | `workflow_dispatch` (aud input) | Registers an OAuth client id as an aud on the staging OidcKeyRegistry in place — `oidc-jwk-cron`'s `update_aud.ts` under `NETWORK=testnet`, with `ADMIN_SECRET_KEY`/`FPC_PASSWORD`/`ADDRESS_REGISTRY_URL` from SSM plus the optional `common/AZTEC_NODE_API_KEY` for a gateway-fronted node (§3.2), and the `staging` environment as the approval gate. Exists because a registry redeploy strands live paylinks (each bakes the registry address at deposit, §5.2) — mutating the live instance is the only safe way to admit a new app surface's client id. |
| `ci-infra.yml` / `deploy-infra.yml` | `ci-infra`: `pull_request` (`opened`/`synchronize`/`reopened`/`ready_for_review`) on `iac/**` minus `**.md`, scoped to `next`. `deploy-infra`: `push` on `iac/deployment/**` or `iac/modules/**` minus `**.md`, plus `workflow_dispatch` (`staging_app`, `prod_app`, `plan_only`) | Terraform `check`/`plan`/`apply` for one root: the joint `iac/deployment` tier root, run as staging or prod via `-var environment`. The two `iac/accounts/*` roots are applied from a workstation — no plan job, no apply job, no OIDC role assumed on their behalf. They are still validated at review time by `check`, which is credential-free and covers every root; that is why the `iac` flag spans all of `iac/` rather than just the root CI applies, so an accounts-only PR still reports through the required `ci / gate`. A separate `paths`-filtered workflow was rejected for exactly that reason: a filtered-out workflow never reports on PRs that miss its filter, which strands branch protection at "Expected", the same constraint that keeps `paths-ignore` out of `ci.yml`. **`ci-infra.yml` and `deploy-infra.yml` split on the credential boundary, not plan-vs-apply:** `ci-infra.yml` is a `workflow_call` callee of `ci.yml` carrying `check` + `plan`; `deploy-infra.yml` is push/dispatch-only and carries `apply`, so no apply job appears on a PR it could never run in. Neither `ci-infra.yml` job takes an input — reaching the workflow is the gate — and `deploy-infra.yml` has no `detect` job, since its `paths` filter asserts the root changed and a dispatch says so explicitly. `detect-domains.mjs` carries one `iac` flag (all of `iac/`, off an `allIac` catch-all covering the two workflow files and the three `tf-*.sh` scripts; deliberately not the blanket `all`, which is true for a lockfile or `patches/` edit while the plan job assumes an AWS role). Every job invokes `scripts/deployctl infra plan|deploy --target staging|prod`, which passes the tier to `tf-plan.sh` / `tf-apply.sh`; both hard-code `iac/deployment` and derive the partial backend config (`bucket=obsidion-tfstate-<tier>`, `key=iac/envs/<tier>/app/terraform.tfstate`) and `-var environment=<tier>` from that one argument, so the tier is the only variable in the path and no job can act on a root it did not name. `tf-plan.sh` plans, renders the markdown summary into the step summary, and upserts the PR comment behind an `<!-- iac-plan:iac/deployment -->` marker — the marker is what makes a re-plan edit its own comment. `tf-check.sh` is `fmt -check -recursive iac/` then `init -backend=false` + `validate` over all three roots; `-recursive` is load-bearing, since a root's own `fmt -check .` does not descend into `../modules` and the 18 shared modules would be format-checked by nothing. What differs per tier stays where a reviewer reads it: the literal `environment:` and the literal role secret on each apply job. The three roots: `iac/accounts/staging` (DNSSEC signing, `dnssec.tf`, plus the staging tier's two CI OIDC roles in `oidc.tf`); `iac/accounts/prod` (`dns.tf`, the zk.money zone + DNSSEC, and `deploy-role.tf`, the prod admin role); `iac/deployment` (VPC/ALB/RDS/ECS/ECR/WAF/CloudFront/address-registry/secrets/paylink-lambdas/account-service/oidc-jwk-cron — the whole tier, both environments, one state per environment behind an init-injected backend, every per-tier input an inline `environment` ternary in `environment.tf`, with a caller-identity interlock). **`check`** has no AWS credentials, no OIDC and no environment — the only job in `ci-infra.yml` that runs with nothing in the loop. It is prod's only PR-time coverage besides the staging plan (which exercises the same root and resource code prod applies), and the account roots' only CI coverage of any kind. **`plan`** covers the joint root as staging: `github-actions-plan-staging` trusts subject `repo:<repo>:pull_request`, so the job must carry no `environment:` or the assume breaks, and CODEOWNERS approval on `/iac/` is the human gate for merging (plan itself mutates nothing). **Prod never plans on a PR** — it reaches AWS solely via `push`/`workflow_dispatch` behind its environments, and `apply` re-plans before applying. accounts/prod's `pull_request_target` fork path is unreachable while forking is off on the repo (`allow_forking=false`) and org-wide (`members_can_fork_private_repositories=false`); restore it from git history before re-enabling forks. **`apply`** jobs each name their `environment:` literally — `staging` and `production` — and carry per-job `concurrency`, so a staging apply never queues behind a prod one. Staging applies on a merge to `next`; `apply-prod-app` has no `push` condition and additionally verifies the dispatched ref is `main`'s current HEAD via the API before touching AWS, so it cannot become a side door around the `main`-only-fast-forwards-from-a-staging-proven-`next`-commit promotion invariant (§4.2/strategy doc). `PLAN_ONLY` previews without applying, under the same environment gate either way; `tf-apply.sh` renders every plan it produces (change counts, changed-resource table, full plan text) into the step summary, so a plan-only run is reviewable there and an apply records exactly what it shipped. Deliberately outside the `rc*`/`v*` tag model — none of this infra ships with an app release. **The roles — three, split on whether a pull request can assume them.** `github-actions-admin-staging` (staging, `AdministratorAccess` + a no-op `AllowAll` permissions boundary, trust `environment:staging`, 2h max session for the contracts deploy's one-credential-set slot publish) is assumed by every credentialed staging job: `apply-staging-app`, all three of `deploy-backend-staging.yml`'s, `deploy-contracts-staging.yml`, `add-oidc-aud-staging.yml`. `github-actions-admin-prod` (prod, same shape, trust `environment:production`) is assumed by `apply-prod-app` and the prod arms of `deploy-new-version.yml` / `deploy-web-wallet.yml`. `github-actions-plan-staging` (staging, 21 enumerated read statements, trust plain `pull_request` with no environment) is assumed only by the PR plan job. **Only the plan role is least-privilege, because it is the only one a pull request can assume.** What contains the two admin roles is the GitHub environment: `staging`'s deployment branch policy (`next`, `rc-*`, `v*-rc.*`, `release/*`) plus CODEOWNERS on `/iac/`, and `production`'s required reviewers plus its `main`/`v*` branch policy. Prod has no plan role — a human releases every prod token, so a preview runs under the admin role behind the same gate. The plan role is scoped by AWS service family to what `iac/deployment` touches as staging: ARN/prefix-scoped wherever `local.name_prefix` makes that mechanical (ECR/Lambda/DynamoDB/SSM/CloudWatch Logs/EventBridge Scheduler/IAM/S3) and `Resource "*"` only where AWS gives no ARN naming control (EC2, the ELB/RDS/ECS/WAF describe verbs, CloudFront, ACM, API Gateway, application-autoscaling, `ssm:DescribeParameters`, `logs:DescribeLogGroups`, KMS). It carries `s3:PutObject`/`DeleteObject` on the state prefix despite being read-only, because S3-native locking writes a sibling `terraform.tfstate.tflock` that plan cannot acquire otherwise. KMS reads are account-wide: staging is `domain_owner_key_mode = "kms"` (the account-service domain-owner signing key), and key ids are AWS-generated uuids with nothing to prefix-scope against. Its `s3:GetObject` on the staging state is the ceiling on how least-privilege it can be: staging runs `create_secret_parameters = true`, and `modules/lib/service-secret` notes that a refresh reads seeded values back into state. |
| `deploy-web-wallet.yml` | `workflow_dispatch` (target `staging\|prod`) | Dispatch-only build + publish of `packages/web-wallet` to the tier's S3+CloudFront host (`iac/modules/backend-tier/modules/web-wallet`, behind `enable_web_wallet`) — PR previews ship separately (`ci-web-wallet-preview.yml` row below); the wallet ships when an operator asks, here (wallet-only) or via `Deploy new version`'s `web_wallet` (`deployctl all deploy --web`). A credential-free `guard` job refuses a prod dispatch off main's tip before the environment approval (the `production` environment gates prod behind required reviewers; `staging` gates staging), and the job shares the tier-wide `deploy-<tier>` concurrency group so a wallet publish never races an `all deploy --web`. The build runs on the GitHub runner — the host never builds (private `vendor/oxide` submodule, Aztec/Foundry toolchains): oxide submodule → setup-aztec → the shared `contract-artifacts-*` cache or `pnpm build-contracts` + `pnpm codegen` → sdk + front-core builds → `pnpm --filter @obsidion/web-wallet build` with the `VITE_*` target as step env (vite ranks ambient `VITE_*` process env above `.env` files, so step env IS the baked config). `WEB_WALLET_*` vars/secrets are ENVIRONMENT-scoped — `staging` and `production` hold different values under the same names (network, node URL, RP ID, oxide profile pointers); a presence gate fails the run before building when a required one is unset (an empty value bakes an empty string — `loadConfig` coalesces only on undefined), and a post-build grep asserts the node URL, L1 RPC, and (when set) the Predicate verification hash reached the bundle. No Predicate API key and no basic-auth secrets are baked: the key lives in SSM (`web-wallet/PREDICATE_API_KEY`, injected by the CDN's `/svc` proxy Lambda) and the basic-auth credential in the distribution's KeyValueStore; `VITE_ZKMONEY_API_URL` is pinned to the same-origin `/svc/usage` (the desktop release bakes the absolute URL instead). Publication is `.github/scripts/web-wallet-publish.sh`: roll the svc-proxy Lambda code (`update-function-code` — Terraform ships the stub zip), then the ordered S3 upload (hashed assets immutable → the unhashed sqlite pair no-cache → `index.html` LAST, no-cache — a live index must never reference a missing asset, and a missing asset must 404, never SPA-fallback) + a targeted invalidation, discovering its bucket/distribution/function through the `web-wallet/*` facts. |
| `ci-web-wallet-preview.yml` / `deploy-web-wallet-preview.yml` / `cleanup-web-wallet-preview.yml` | `pull_request` (`opened`/`synchronize`/`reopened`/`labeled`) on the wallet-bundle paths, opt-in via the `ui` label; `push` to `next` on dependency paths warms the preview build cache; `workflow_run` on the CI workflow; `pull_request_target` (`closed`/`unlabeled`) | Per-PR wallet previews at `https://wallet-pr-<n>.staging.zk.money`: one shared STAGING-only preview distribution owns the `*.<zone>` wildcard alias + DNS record and host-routes each PR to the canonical wallet bucket's `previews/wallet-pr-<n>/` prefix (`enable_web_wallet_previews`; prod never enables it). The separate distribution shares staging's `/svc` proxy, headers policy, and basic-auth KVS. The `ui` label is an explicit UI-only contract: the build never compiles Noir, restores compiled workspace/oxide outputs from the `next`-warmed source-hash cache, then runs the real PXE against staging's deployed contracts and APIs with browser proving enabled; an incompatibly labelled non-UI PR may break by design. Split on the ci-vercel-pages credential boundary: the CI guard/build jobs declare the secret-free `Preview` environment and build the bundle from PR code holding only `OXIDE_SUBMODULE_PAT` (already granted to same-repo PR builds by `ci.yml`) with its staging-equivalent `WEB_WALLET_PREVIEW_*` variables, including the Predicate policy pair, plus the environment-scoped `WEB_WALLET_ACCOUNT_SERVICE_TEST_MODE` flag that pairs with staging's backend test mode and bypasses origin-bound X sign-in; missing values and `REPLACE_ME_*` placeholders skip before any expensive build work. The deploy workflow runs the default branch's copy over `workflow_run`; its gate reads the host zone from `Preview`, checks out the PR's BASE commit, gates on success/open/same-repo/label/non-stale-head and allows only the repository default branch or `feature/*` as the PR base, then its publish job assumes the staging role, publishes via `web-wallet-publish.sh staging wallet-pr-<n>` (preview mode: prefix upload, no svc-proxy roll, no shared-distribution invalidation, prod refused), and upserts a sticky PR comment with the URL. Preview entrypoints and the unhashed SQLite runtime pair are `no-store`; hashed assets are immutable. Deliberately outside the `deploy-staging` mutex — a preview writes only its own prefix. The RP ID is the preview zone itself (`WEB_WALLET_PREVIEW_HOST_ZONE`, a registrable-domain suffix of every `wallet-pr-<n>.<zone>` host), so one passkey and its account work on every preview via WebAuthn's ordinary suffix rule — no related-origins file, at the cost that any origin under the zone (previews running PR code included) can assert those credentials; the canonical staging wallet keeps its own `wallet.<zone>` RP unless ops points `WEB_WALLET_PASSKEY_RP_ID` at the zone too. Account-service test mode lets each preview onboard without canonical-origin OAuth. Cleanup shares the per-PR concurrency group with publish so close/label removal cancels a racing deploy, then deletes the prefix and invalidates the distribution (`pull_request_target` never runs PR code); failed cleanup runs are caught by the bucket's 14-day `previews/` lifecycle rule. |
| `release-web-wallet-desktop.yml` | `push` on `desktop-v*` tags; `workflow_dispatch` | Desktop-installer release for `packages/web-wallet-desktop` (§3.9). DISABLED until the repo variable `WEB_WALLET_DESKTOP_RELEASE_ENABLED` is set to `true` — every job hangs off a `gate` job that checks it (and the same six-value presence check as deploy-web-wallet). A `bundle` job builds the platform-independent wallet bundle once on Linux, mirroring deploy-web-wallet's toolchain steps (oxide submodule, `~/.aztec` + pnpm + contract-artifact caches with identical keys) and the SAME `WEB_WALLET_*` vars/secrets, via `scripts/build-web.sh` with `SKIP_MONOREPO_BUILD` (install + front-core run as workflow steps for cache reuse); the bundle is shared as a workflow artifact to a 3-OS `installers` matrix (macos/windows/ubuntu) that installs the launcher deps (`npm ci --workspaces=false`), runs `npm run check && npm test` against the committed sandbox config, THEN composes `config/default.json` for the tier — `hostname` from `WEB_WALLET_PASSKEY_RP_ID` (the same var the bundle bakes as the RP ID, so host ≡ rpId by construction) and NO enclave proxy — a tier wallet dials the manifest's own `enclaveUrl` exactly as the hosted slot does, so the launcher carries no TEE host of its own; the settings-page retarget still lands, because with no proxy to rewrite the launcher injects `enclaveUrl` into `__ZKMONEY_ENDPOINTS__` instead (the committed sandbox config keeps its proxy, its mock TEE being CORS-free) — and runs `electron-builder` (`--publish never`; installer version from the tag suffix via `extraMetadata`; dmg/zip + nsis + AppImage with version-less `artifactName`s — `zkmoney-desktop-{mac-arm64,mac-x64,windows-setup,linux-x64}.*` — so GitHub's `releases/latest/download/<asset>` permalinks stay stable across versions; every matrix entry passes its architecture explicitly (`--arm64 --x64` on mac, `--x64` elsewhere) because the `${arch}` half of those names would otherwise be whatever the `*-latest` runner image happens to be, and macOS ships the two arches as separate installers rather than a universal binary that would roughly double the download; signing credentials are validated as sets by a shared `credential_state` helper that permits only all-present or all-absent, never a sentinel variable — if the sentinel were the one omitted, the rest would go unchecked and the run would publish an unsigned installer and report success. The mac cert pair (`DESKTOP_MAC_CSC_LINK`/`DESKTOP_MAC_CSC_KEY_PASSWORD`) signs, the Apple triple (`APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID`) additionally notarizes and is refused without the cert pair, an absent pair builds deterministically unsigned via `CSC_IDENTITY_AUTO_DISCOVERY=false`, and the six `DESKTOP_WIN_AZURE_*` secrets sign via Azure Trusted Signing; any partial set fails the build). On tag pushes a final job generates `SHA256SUMS` and attaches everything — installers, blockmaps, and electron-updater's `latest*.yml` (auto-update prep) — to a DRAFT GitHub release; publishing stays a human act and picks the channel: a full release is prod (the permalinks and, later, default updaters resolve to it), a pre-release is staging (excluded from `latest`; a hyphenated tag like `desktop-v1.2.3-rc1` drafts as pre-release automatically). GitHub releases ARE the distribution channel — there is no publish-to-CDN follow-on. |
| `ci-vercel-pages.yml` | `pull_request` (`opened`/`synchronize`/`reopened`/`ready_for_review`/`labeled`) on the union of both Vercel pages' paths | Typechecks and builds `packages/{desktop-download-web,launch-campaign-web}` from PR code and uploads each `dist/` as a `vercel-page-<project>` artifact for the two deploy workflows to consume over `workflow_run`. Holds **no secrets** and requests only `contents: read` — that is the entire point of the job's existence: it runs `pnpm install` over unreviewed PR code, whose lifecycle scripts are attacker-controlled, so it must have nothing worth stealing (it also checks out with `persist-credentials: false`, keeping even the ambient `GITHUB_TOKEN` out of `.git/config`). Fork PRs DO build here — there is nothing to leak — they are refused later, at deploy. Draft PRs build nothing unless the `vercel-deploy` or `launch-campaign-deploy-dev` label opts them in. Both projects build on any matching path; each deploy workflow's `gate` applies its own narrower path filter, so an unrelated page is built but never deployed. |
| `deploy-desktop-download-web.yml` | `workflow_run` on `CI — Vercel Pages` completion; push to `main`/`next` (paths-filtered: the package, `packages/design-system`, and the two desktop user docs it bundles); `workflow_dispatch` | Prebuilt Vercel deploy of `packages/desktop-download-web` — the public desktop-app download page at `download.zk.money`. Same two-workflow shape as `deploy-launch-campaign.yml` per that file's duplication recipe (`PROJECT_NAME: desktop-download-web`, secret `VERCEL_DESKTOP_DOWNLOAD_WEB_PROJECT_ID`), minus the dev-tools env step (the page is deliberately public and mock-free). One addition: the `gate` job opens with a provisioning preflight, because this project's one-time Vercel setup may postdate the workflow — an unset project-id secret skips PR previews with a notice rather than failing every page PR, while branch and dispatch deploys still fail loudly. The page is fully static — it embeds GitHub's `releases/latest/download/<asset>` permalinks — so releases never require a page redeploy. |
| `deploy-launch-campaign.yml` | `workflow_run` on `CI — Vercel Pages` completion; push to `main` or `next` (paths-filtered: the package plus `packages/design-system`, whose styles the bundle imports relatively); `workflow_dispatch` | Prebuilt Vercel deploy of `packages/launch-campaign-web`: the aztec-kit triad `vercel pull` / `vercel build` / `vercel deploy --prebuilt` (the Vercel project has no connected Git repo, so this workflow is the only deploy path; the deploy step sources the pulled `.vercel/.env.<slot>.local` first because `vercel deploy` recompiles `vercel.ts`, whose guard needs `CAMPAIGN_API_ORIGIN`). Push to `main` hits the production slot, push to `next` the `staging` custom environment (`--target=staging`) — preceded by `deploy-backend-staging`, a code-only AWS deploy of the staging tier's two Lambdas (OIDC-assumes a role whose trust matches only `refs/heads/next`, `update-function-code` from freshly built zips, then the `lcw.db-migrate` invoke task) and aliased to `launch.staging.zk.money` (a Git-less project's custom environment gets no automatic domain assignment, so the alias is the only pointer); every other run previews, with a stable `<project>-pr-<N>-<team>` alias, a GitHub Deployment record, and the alias appended once to the PR description. A PR carrying the `launch-campaign-deploy-dev` label (which also opts a draft in, like `vercel-deploy`) additionally gets each preview deploy aliased to `launch.dev.zk.money`, the dev tier fronting the dev AWS account's campaign API (last labeled PR deployed wins), and runs `deploy-backend-dev` first — the dev twin of the staging backend job, building the PR head's zips under the label's explicit opt-in with a role (`launch-campaign-ci-deploy-dev`, `iac/launch-campaign`'s `oidc.tf`) that can only update and invoke those two functions — with the Vercel job `needs:`-gated on both backend jobs so an aliased front end never fronts a stale API; Terraform never runs in CI, infra changes stay operator-applied. **Previews are keyed on `workflow_run`, not `pull_request`, and that is a security boundary, not a convenience**: a `pull_request` run executes the PR's own copy of the workflow file with repository secrets in scope, and even without editing the file a `pnpm install` lifecycle script can append a directory to `$GITHUB_PATH` and take over every later step — so the token-holding job must never be defined by, nor run, PR code. `workflow_run` always executes the default branch's copy; the bundle arrives as an immutable artifact from `ci-vercel-pages.yml`; the deploy job checks out the PR's BASE commit, never its head; and `vercel.ts` swaps its `buildCommand` — itself executable code — for a no-op when the deploy job sets `LCW_PREBUILT_BUNDLE`, so `vercel build` runs only to turn the trusted config's rewrites and headers into the deployment's route config (compiling `vercel.ts` needs `@vercel/config` in node_modules, so the prebuilt path runs the root `pnpm install` too; a base commit predating the `vercel.json` -> `vercel.ts` switch still gets its `vercel.json` rewritten to the same no-op). The gate additionally refuses a build run whose `head_sha` no longer equals the PR's current head: the artifact is pinned to `run.id`, so a commit landing between that run finishing and the gate starting would deploy the older bundle while recording the newer commit as deployed — and if the newer commit's own build then failed, the stable alias would keep serving code the PR no longer contains under a green deployment. The artifact, the alias, and the GitHub Deployment record therefore always name one commit; whichever build matches the head deploys and a stale run defers to it. Branch and dispatch deploys have no build run and build in-job from already-merged code, which is also the only path that writes `VITE_ENABLE_DEV_TOOLS=true` into the package's `.env.production.local` (a dotenv file rather than step env because `vercel build` forwards no ambient `process.env` — the same constraint deploy-web-wallet documents); a staging deploy additionally appends `VITE_WALLET_URL` and `VITE_PASSKEY_RP_ID` there from the workflow's `STAGING_WALLET_URL` / `STAGING_PASSKEY_RP_ID` knobs — the wallet hand-off target and the passkey rpId shared with the wallet (kept equal to the wallet deploy's `WEB_WALLET_PASSKEY_RP_ID`; as a registrable suffix of both `wallet.staging.zk.money` and `launch.staging.zk.money` it needs no related-origins document) — and grep-asserts both into `.vercel/output/static` after `vercel build`, before anything deploys, because the Vercel dashboard env is deliberately not trusted for values the bundle must carry; PR previews get the flag from the build workflow instead, since a preview is the only slot they can reach (and keep the localhost defaults for the wallet URL and rpId). Deploys use the shared `VERCEL_TOKEN`: per-actor attribution via `VERCEL_TOKEN_<ACTOR>` is gone, because selecting it required passing `toJSON(secrets)` — every repository secret — into the deploy job for a dashboard display name the GitHub Deployment record already carries. |
| `release-prod.yml`           | `workflow_dispatch`                                                                                                                            | Promotes `next` to prod: fast-forwards `main` to `next`'s tip. The push uses a GitHub App token (`DEPLOYER_APP_ID` / `DEPLOYER_APP_PRIVATE_KEY` environment secrets), the only identity permitted to move `main`. Runs under `environment: production`, so required reviewers approve the promotion. The job checks out the dispatched ref (not `main`) and `release-ff-main.sh` operates on origin refs — fetch both tips, assert `origin/main` is an ancestor of `origin/next`, push `next`'s tip to `main` — so a run never depends on `main` already containing the script version `next` expects (the first promotion could otherwise never bootstrap: a `main` checkout predating the workflow has no script to run). Cuts no tag and deploys nothing — the prod deploy is a separate `deploy-new-version.yml` dispatch (target: prod) from the promoted `main`. FF-only by design: a diverged `main` fails the run (with the divergent commits in the log) — healing is a manual reset by a `main`-ruleset bypasser.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `release-staging.yml`        | `workflow_dispatch`                                                                                                                            | Cuts the staging release candidate: takes a bare `X.Y.Z` version, tags the tip of `next` as `rc-X.Y.Z` and pushes it with the same GitHub App token. Runs under `environment: staging`. The pushed tag fires `deploy-backend-staging.yml` (`rc-[0-9]*` push trigger).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Draft PRs run no CI: every `pull_request`-triggered job guards on `github.event_name != 'pull_request' || !github.event.pull_request.draft`, and the `pull_request` triggers include `ready_for_review` so marking a PR ready starts the run. For the app CI suites that guard now sits on `ci.yml`'s `detect` job, so one skip cascades to every sub-workflow while `gate` still reports. `push` triggers are restricted to `main`/`alpha`/`next`, so feature branches only get CI through the PR event. Repo convention (CLAUDE.md): PRs are always opened as drafts.

Workflow YAML orchestrates; logic lives in versioned scripts under `.github/scripts/`, called as `run:` steps: `setup-pnpm.sh`, `init-oxide-submodule.sh`, `install-aztec.sh`, `add-aztec-to-path.sh`, `install-foundry.sh`, `wait-for-sandbox.sh`, `wait-for-anvil.sh` (also asserts the P256 precompile at 0x100), `assert-no-drift.sh`, `ci-gate-check.sh`, `ecs-roll.sh` (one copy for both backend deploys), `db-migrate.sh`, and the Terraform trio `tf-check.sh` / `tf-plan.sh` / `tf-apply.sh` (the latter two reached through `scripts/deployctl infra`). A service that declares a `migrations` entry in `packages/backend/images.json` has them applied by `db-migrate.sh` as a one-off Fargate task on the revision `ecs-roll.sh` just registered, between that register and the `update-service` — so the schema is in place before the first new task boots, and a failed migration fails the deploy with the service still on its previous revision rather than leaving a tier running code whose schema was never applied (staging ran for days on both: `/domain/sign` 503ing `name policy store unavailable` with account-service's `014`/`015` unapplied, and every `link_opened` funnel event dropped on a `23514` with zkmoney-api's stage CHECK still at `003`). account-service and zkmoney-api both declare one; each runner resolves `DATABASE_URL` from SSM exactly as its `app.ts` does, and holds one dedicated client at `statement_timeout = 0`, because request-shaped bounds do not belong on DDL that scans live tables. FARGATE, never the cluster's FARGATE_SPOT weighting — an interrupted task can leave a migration half applied.

`scripts/deployctl` gained an end-to-end action: `all deploy --target staging|prod` runs every gate up front — `publish-manifest.sh preflight` (the env each enabled layer's publish will demand), `contracts-deploy.sh --preflight` (facts, slot, the `/deploy/*` SSM material, and the oxide manifest's `accountFactory` — proving the contract deploy CAN start), and `validate-secrets.sh` — then infra apply → contracts deploy → backend build + roll under one identity and one source commit, so a missing input costs nothing instead of stranding a half-deployed tier; it re-enters its own single-layer subcommands for infra and contracts (the backend stage calls `backend-build.sh`/`backend-roll.sh` directly, keeping the whole run inside one validated invocation). The infra and contracts stages COMPOSE their slices of the config-service profile (`packages/backend/config-service/profiles/<target>-$MANIFEST_AZTEC_VERSION.json` — filename = profile id, e.g. `staging-v5.json`) into the local file via `.github/scripts/publish-manifest.sh <layer> <target> <sha>`, and one `finalize` after the backend roll is the SINGLE store write per deploy — a failed layer can never leave a torn document in the store, and a re-run recomposes every slice from live state. The base document is read from S3 directly (the store, never the CDN cache, so there is no read-after-invalidate race): a local file already carrying this sha continues in place, else the S3 object, else a fresh skeleton — reachable only while the store is empty or disabled, so history is never overwritten from scratch, and finalize additionally unions the store's `versions` back in (this run's entries winning per key) so a concurrent publish survives. A matching `gitSha` updates its entry in place; a new sha minor-bumps past the HIGHEST existing version (not past `current`, which would collide unpromoted entries); every input (facts-bus URLs, `NODE_URL`/`L1_RPC_URL` with SSM fallback, `PAYLINK_DOMAIN`, `OXIDE_*`) is required — nothing carries forward. The profile's `current` pointer NEVER moves as a deploy side effect: promotion is `all deploy --promote` (PROMOTE=true on the finalize), a deliberate act, and it refuses an entry missing any layer's slice — a version half-published via `--skip-*` is unpromotable, not just unpromoted. A run that ticks no slice layer (neither infra nor contracts — a backend- or wallet-only roll) skips finalize altogether, so the store is untouched. The contracts/vkeys slice itself is written by the deploy that produced it. `deployContracts`'s output hook, handed `$MANIFEST_SLICE_PATH` and `$DEPLOY_SOURCE_COMMIT` (an optional pair — `deployctl` allocates a `mktemp -d` run directory under `.deploy-state/<network>/` and exports both, so no earlier or concurrent run's envelope can be merged; without them the deploy is chain-only, which is what the direct `pnpm run:deploy:*` commands are; the sandbox launchers pass a stable envelope path so warm relaunches regenerate the profile from the prior run's envelope), emits `{contracts, vkeys}` from what it just deployed: address + class id per deployed instance, class id alone for `paylinkDirect`/`paylinkEmail`/`obsidionAccountAlpha`, ClaimFPC `meta` (configHash + policyManifest), and `ZKJWT_VKEY_HASH`. `packages/backend/src/manifestSlice.ts` owns the shape and the artifact each entry's class id comes from, so the published provenance names the artifact the deploy actually ran with. `oxideToken` and the `accountFactory` are absent by construction — they are oxide's, and oxide-owned values are reached through the manifest pointer at read time, never copied. `publish-manifest.sh contracts` gates the envelope's shape (a contracts-less or vkey-less one is refused rather than composed), asserts its `network`, `slot`, `gitSha`, `oxide.manifestUrl` and `oxide.stack` against its own inputs, and takes the version's `expectedEntryTimestamp` — and `expectedGitSha`, when the entry names a full commit (oxide's local builds publish a placeholder, which is dropped rather than pinned) — from the entry the deploy actually read — observed rather than configured, so the pin can only describe the read that bound ClaimFPC's config. `contracts-deploy.sh` pins `OXIDE_VERSION` to `$OXIDE_STACK` when set, so that read resolves the stack the profile records rather than a baked default. The `OxideAccountFactory` is oxide's on every network and the deploy takes it from the manifest tuple (`oxideTuple.accountFactory`) alone; ClaimFPC binds the factory *and* its clone `implementation` immutably at `configure`, so every check runs before the bind. `.github/scripts/check-manifest-factory.sh` is the early gate — one read-only manifest fetch mirroring the tuple loader's `shared ?? versions[<pin>].current` selection, refusing an absent/zero/malformed `accountFactory` before anything mutates — run by `deploy-gates.sh` in CI before terraform and by `contracts-deploy.sh --preflight` for deployctl, keyed on the target's network rather than env presence — an unseeded `OXIDE_MANIFEST_URL` on a remote-manifest tier fails the gate loudly instead of skipping it (sandbox generates its manifest locally at deploy time and is the one network that skips). Mainnet's manifest ships a zero placeholder until oxide's ERC-4337 stack lands there (their PRs #526/#550/#551), so a mainnet deploy is a clean early refusal until they ship the field. `packages/backend/src/accountFactory.ts` then validates the gated value on-chain inside the deploy, before ClaimFPC's config is built: live `getChainId()` fence, code at the factory and at its `implementation()`, and the factory's `predictAccountAddress` agreeing with the off-chain ERC-1167 derivation every client computes. That validation catches operational mistakes — a dead, mistyped, or wrong-chain address — not a malicious manifest: a self-consistent rogue factory passes it by construction, so factory integrity rests on oxide's publish channel, the same trust every other manifest-sourced address (registry, token, portal) already carries. A configured ClaimFPC whose bound `factory_address` differs from the manifest — oxide moved the factory — FAILS the deploy with both addresses named and the remediation: a coordinated roll, i.e. a fresh ClaimFPC salt from oxide, an FPCFunderDAI redeploy, and a new ClaimFPC instance (which changes the address oxide's skim pool deposits to). There is no adoption input and no tiebreaker. The tuple loader the hook shares with the ClaimFPC deploy lives in `packages/backend/src/oxideEnv.ts`, extracted sdk-free from `claimFpcConfig.ts` (which re-exports it), and returns the manifest URL and stack key alongside the tuple. Deploy-time secrets follow one shape (`iac/secrets/README.md`): `iac/secrets/manifest.json` defines every secret/variable per tier, and the values live ONLY in SSM (`/obsidion/<tier>/…`, uniformly SecureString — the legacy shells were SecureString, so no parameter's type ever flips). `iac/scripts/seed-secrets.sh <env> [--rotate <path>]` prompts-or-generates them straight into SSM and SKIPS any parameter already holding a real value — overwriting a live value is `--rotate`, one named key per run, so a routine seeding structurally cannot rotate anything (rotating `common/ADMIN_SECRET_KEY` would orphan the deployed contracts' admin account, unrecoverably). The deploy pipeline never writes SSM — the pre-profile oxide address pins are gone; account-service resolves the Registry (and optional RegistrationController) from its profile document's oxide pointer at boot. `*/DATABASE_URL` (rds-bootstrap) and prod's KMS domainOwner stay outside the manifest. `validate-secrets.sh` reads the same manifest as the pre-roll gate in the staging backend deploy workflow and in `all deploy` (`deploy-backend-prod.yml` is retired — prod rolls only through `Deploy new version` / `deployctl`, so the v4-pinned tag-triggered path is gone). `deploy-new-version.yml` is the dispatch-only one-button tier deploy that builds the toolchain and runs `deployctl all deploy --promote` under the tier's environment gate; a credential-free guard job refuses prod off main's tip (the same rule as `apply-prod-app` — the production environment's branch policy also admits `v*` refs, so the policy alone is not the invariant), an `assert-no-drift.sh` step fails a poisoned artifact cache before the approval instead of tripping deployctl's clean-worktree check twenty minutes in, and all four deploy workflows share one `deploy-<tier>` concurrency group so two workflows can never roll a tier at once. The web wallet is `all deploy`'s opt-in fourth stage: `--web` publishes a pre-built `packages/web-wallet/dist` via `.github/scripts/web-wallet-publish.sh` after the backend roll (asserted present in the gate phase; `deploy-new-version.yml`'s `web_wallet` input builds the bundle in-workflow and passes the flag), and `deployctl web deploy` is the wallet-only equivalent — opt-in deliberately: no merge- or PR-triggered wallet publishes. Finalize uploads to the tier's config-service bucket (publicly served at `https://cdn.<zone>/profiles/<profileId>.json`) and invalidates the profile path; `enable_config_service` is on in both tiers, so the facts carry the real bucket/distribution pair and the store write is the publish — a tier with the module disabled would publish the NONE sentinel facts and fall back to a compose-and-warn local write, deliberately ephemeral in CI.
Repeated *step sequences* are composite actions under `.github/actions/`, not reusable workflows — `workflow_call` shares whole jobs, so it cannot factor setup steps out of a job that also does other work. `setup-pnpm` (pnpm + store cache + install) and `setup-aztec` (version-keyed `~/.aztec` cache, Foundry, install on miss, PATH) each replace a contiguous run of steps, which is what keeps them drop-in: `ci-sandbox.yml`'s jobs interleave their setup with an early background sandbox launch so the ~45s warm-up overlaps install and build, and a single all-in-one action would reorder `pnpm install` ahead of that launch and spend the overlap. `setup-aztec`'s `foundry:` input exists because most jobs need Foundry only for the Aztec installer, while `web-wallet-e2e` needs `anvil` at test time and so must install it even on a cache hit.

### 4.4 Cross-impl parity

The only parity gate currently shipping is `ci-bb-rn.yml`, which checks that crypto primitives
produce identical bytes across:

1. `@aztec/bb.js` (WASM, TS),
2. native Rust on bb-rn.js,
3. the iPhone simulator (linked against the same Rust slice + Barretenberg C++).

Fixtures live in `packages/mobile/bb-rn-tester/fixtures/`, are version-stamped with `@aztec/bb.js`,
and the workflow refuses to run if the stamp drifts from the consumer's package.json.

### 4.5 Quality gates summary

- Type checks at every `pnpm build` (`tsc -b` / `tsc --noEmit`).
- `ci / gate` (`ci.yml`) — the single required status check every gate below reports through.
- Core isolation gate (`ci-unit.yml`, `core-isolation` suite).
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
eu-west-2, `*.staging.zk.money`; DNSSEC signing, the tier's three CI OIDC roles and the staging
desktop-CDN publish role live in the sibling `iac/accounts/staging` root — §4.3) is production-shape on testnet: an ECS/Fargate cluster behind an
ALB, a per-service CloudFront distribution in front of each public service (the ALB security group
only accepts ingress from the shared CloudFront origin-facing prefix list — but that list is common
to every CloudFront distribution, so the prod tier additionally injects a shared-secret
`x-origin-verify` header at each distribution that the ALB listener rule requires, so only our own
distribution is routed and any other direct hit falls through to the listener's 404), a
CloudFront-scoped WAF, a shared RDS Postgres (per-service DB + LOGIN role, bootstrapped from a
bastion via `iac/scripts/rds-bootstrap.sh`), per-service SSM SecureString bundles loaded into
`process.env` at boot (`packages/backend/src/secrets`; account-service's operator keys ride in its
bundle as raw secrets). In staging the `service-secret` module creates `REPLACE` shells the operator
overwrites; the **prod** tier runs it with `create_parameters = false`, so Terraform creates and
reads nothing — the seeder + `rds-bootstrap.sh` own every prod parameter out-of-band and no secret
value ever enters prod tfstate (the services read them at runtime by path, so access is identical
either way). A shared per-tier ECR repo completes the tier. Each service is built into a
`<service>-<sha>` image from `packages/backend/Dockerfile.service` and rolled by
`.github/workflows/deploy-backend-staging.yml` (GitHub OIDC, no static creds; ECR is immutable). Staging's contract
compile and image builds run on gantry self-hosted ephemeral spot runners (`gantry-aztec-8cpu` with the Aztec
toolchain and Foundry baked into the AMI, `gantry-x64-8cpu` per image — 8 vCPU / 100 GB gp3, so the hosted runners'
~14 GB root-filesystem constraint and its disk-juggling steps don't apply; install steps keep hosted fallbacks, and
the cache export uses zstd). `deploy-new-version.yml` places its jobs the same way: the Noir compile on
`gantry-aztec-8cpu` (Aztec toolchain + pinned Foundry baked under the runner's HOME), each image build on its own
`gantry-x64-8cpu` (a service image carries three copies of the workspace `node_modules` — buildkit's cache alone
overruns a hosted runner's ~14 GB root filesystem partway through the second image), and the credentialed
orchestration jobs (prepare, contracts, finalize) on `ubuntu-latest`. Two setup steps are
runner-portable on purpose: a tool-cache node from `actions/setup-node` leads PATH before any `corepack enable`
(which cannot symlink into the AMI's root-owned system-node prefix), and setup-aztec's `~/.aztec` cache is restored
on hosted runners only — the archive's symlinks resolve under the saving runner's `/home/runner`, so a self-hosted
restore dangles the toolchain; self-hosted boxes fall through to the installer's baked-version no-op instead. Both tiers own a mutable buildx cache repository
(`create_buildcache_repo` in `iac/deployment/environment.tf`); a tier without one would publish the `NONE`
buildcache fact and `backend-build.sh` would build from scratch.
The `web-wallet` module (`iac/modules/backend-tier/modules/web-wallet`, behind `enable_web_wallet`) hosts the built web wallet: private S3 behind CloudFront, a viewer-request CloudFront Function doing HTTP basic auth (credential in a KeyValueStore, written out-of-band — never in tfstate) plus the SPA rewrite for extension-less non-`/assets/` paths only (a missing asset must 404 — `index.html` served as `sqlite3.wasm` hangs the PXE boot), COOP/COEP + security headers via a response-headers policy (deliberately no CSP), and a generic `/svc/*` proxy Lambda whose SSM route table (`web-wallet/PROXY_ROUTES`) fronts Predicate (key injected server-side) and zkmoney-api same-origin. The alias (`wallet.<zone>`) is the passkey RP ID — permanent once users onboard. Bring-up + publish procedure: `docs/deploy-runbook.md` Part 3.
Live services: `oidc-jwk-cron` (scheduled worker, no HTTP surface), `paylink` (DynamoDB + two Lambdas + API
Gateway), `address-registry` (S3 + CloudFront), `config-service` (S3 + CloudFront, `iac/modules/backend-tier/modules/config-service` — profile documents, publish grant on the deploy role in `accounts/staging/oidc.tf`), `account-service` (§3.5), and `zkmoney-api` (§3.5). `ens-gateway`,
`bridge-relayer`, and `fees` have been decommissioned (packages and staging deployment both
removed). Full bring-up + operational steps live in `iac/docs/staging-deploy-runbook.md`. **Mobile**
release, by contrast, has no automation — no `eas.json`, no Fastlane, no documented TestFlight
pipeline; the iOS build/upload stays manual (§5.4).

### 5.2 Contract deployment

`packages/backend/scripts/deploy.ts` is the deployer CLI; `packages/backend/src/deploy.ts` builds a declarative `DeploymentSpec` and hands it to the framework at `@aztec/aztec/deploy` (part of the pinned Aztec SDK). Driven by `pnpm run:deploy:testnet` (and the `run:deploy:sandbox` / `run:deploy:mainnet` equivalents). Mainnet has no default Aztec node URL (no live mainnet node exists), so a mainnet run refuses to start without an explicit `--nodeUrl`. The mainnet deploy procedure — this deployer and the web-wallet host bring-up/publish — is `docs/deploy-runbook.md`. Obsidion deploys no L1 account contracts: the `OxideAccountFactory` is oxide's on every network, read from their manifest, and the only L1 contract the account-service operator script still deploys is the dev-only self-mode `OxidePaymaster`.

How it works: the spec declares the admin account, every contract (sponsorFPC, oidcKeyRegistry, claimFpc), fee-juice fund steps for the FPC floats, and seeding actions (OIDC auds/JWKs, ClaimFPC `configure`, PublicChecks class + instance publish). The framework resolves every address deterministically from (class id, deployer, salt, initializer args), inventories the chain, and executes only what is missing — a re-run is a no-op, an artifact or config change moves that contract's address and redeploys exactly it, and there is no force flag and no contract scoping. The deploy salt derives from the registry slot (`--version`), so a new slot is a fresh address space. Two exceptions keep their own derivation: the admin account (salt 0 — one identity per environment across slots) and ClaimFPC (a per-network salt from oxide's manifest + universal deploy, because oxide's skim pool deposits to the address before our config exists). The universal deploy rides `patches/@aztec__aztec.patch`: the framework's `resolveContract` only builds deployer-bound deploy methods, so the patch honors a per-step `universal` flag (the deployer still sends and pays; the address preimage omits it) — drop the patch once the framework carries the flag upstream. The deploy asserts the resolved ClaimFPC address equals the pinned counterfactual before recording it.

**PasswordFPC is not in the graph, and pays for it.** The deploy admin is a governance key (OIDC operator + guardian) and must never hold spendable fee juice, so on testnet+ the payer is a PasswordFPC — and a payer cannot be one of the things it pays for. The framework resolves the whole fee session before it executes any layer, so an in-graph payer would not exist yet when the session is built. `bootstrapPasswordFpc` (backend, `src/fpc/`) therefore runs BEFORE `runDeployment` and before `fees` is built: it derives the FPC's counterfactual from the artifact, `slotSalt(version)` and the `constructor_and_pay` arguments (universal deploy, so the address does not depend on who sends), bridges the float to that address, and sends one batch — `FeeJuice.claim`, `constructor_and_pay`, then the class and instance publications. The order is the setup-phase boundary: sequencers admit only allow-listed public calls while setup is open, the claim is on that list and the publications are not, so the claim leads and the publications are deferred out of the deploy request to land after `constructor_and_pay` closes setup. `constructor_and_pay` names the FPC fee payer of the very transaction deploying it, so the juice claimed a call earlier funds the reserve that transaction spends from — four calls on a fresh chain, one under the entrypoint ceiling. The framework then pays every subsequent step through it, via the patch's `payment-method` fee policy (which reads no balance, plans no bridge, and registers the FPC in the run's ephemeral PXE — nothing else would). The same entry point covers crash-resume. Refilling a LIVE FPC is deliberately not here — nobody runs a deploy in order to top one up, so a dry reserve is reported and the deploy refuses rather than silently bridging. PasswordFPC carries a `refuel` entrypoint for that (same shape as ClaimFPC's: top-of-stack, `claim_and_end_setup` so the claimed juice pays for its own claim, which is what works at a balance of zero), but the caller is an operator tool, not this deploy. The bridge itself is `L1FeeJuicePortalManager.bridgeTokensPublic`, the same helper the framework's own `fund:*` steps use: it mints the claim secret internally and returns it only once the deposit has mined, so the window between broadcasting and recording is unprotected — a crash there strands `bridgeAmount`, once per crashed or hard-cancelled attempt, with no L1-log recovery. `<stateDir>/passwordFpcBootstrap.json` (keyed by the FPC's counterfactual address, round-tripped through S3 by CI) holds a MARKER `{chain, startedAt}` written before the L1 send, replaced by a CLAIM RECORD `{chain, claimAmount, claimSecret, messageLeafIndex, messageHash}` once it mines: a retry that finds a marker refuses rather than bridging a second deposit nobody holds the secret for, and the operator clears it after checking the funder's L1 history. `chain` is `{l1ChainId, l1GenesisHash, rollupAddress, portal}` — chain id alone is not identity, since every local chain is 31337 and a deterministic redeploy reuses addresses — and a record made against another incarnation refuses the run by name. Every record, this FPC's or another address's, is reconciled against the fee-juice message nullifier on each run: spent ones are dropped (so a crash after the batch mined on a superseded slot cannot deadlock later slots), a live one for another address or for an instance that is already whole refuses rather than being discarded, since a whole instance proves some batch claimed some deposit, not this one. An incomplete instance that already holds juice — call ① is non-revertible, so a later revert leaves exactly that — refuses too: bridging again would double-fund it, and completing it without a claim needs the operator tool. The store validates the whole file before any L1 transaction and fails CLOSED on anything it does not recognise, including a file from an earlier build, which is migrated by hand rather than deleted; writes fsync and rename into place so a crash never leaves a torn file. A readiness timeout on a resumed claim leaves the record alone — a lagging node and a discarded chain look identical from `isL1ToL2MessageReady`, and clearing on that inference would delete a live deposit's only secret. Its address reaches the manifest envelope from the bootstrap result rather than `ctx.contract`, so the envelope shape is unchanged. Sandbox keeps `{ kind: 'sponsored' }` — the canonical SponsoredFPC is free there and bootstrapping would add exactly the deploy-time cost this removes.

- No contract scoping and no force flag: the run always walks the whole step graph and the on-chain
  inventory decides what actually deploys. Re-runs of a live slot are no-ops; changing an artifact
  or a config moves that contract's deterministic address and redeploys just it.
- `--dryRun` — print the resolved deploy params and exit, deploying and persisting nothing
  (building the spec still reads oxide's manifest and validates its factory over L1 RPC).
- `MANIFEST_SLICE_PATH` + `DEPLOY_SOURCE_COMMIT` — a pair, set by the deployment pipeline; they make
  the run emit its contracts envelope, the profile pipeline's input. Without them the run is
  chain-only, which is what the direct `run:deploy:*` commands are.
- Paylink recompilation is its own command: `pnpm recompile:paylinks` (offline, no on-chain txs).

Env: `ADMIN_SECRET_KEY`, `GOOGLE_CLIENT_ID`, `L1_RPC_URL_TESTNET`, plus `FPC_PASSWORD` /
`CLAIM_FPC_PASSWORD` and the `L1_PRIVATE_KEY` funder on testnet/mainnet. Per-network
defaults (node URL, L1 RPC, `L1_CHAIN_ID`) resolve from the active `NETWORK`; the mainnet arm reads
`NODE_URL_MAINNET` / `L1_RPC_URL_MAINNET` (chain 1) and refuses to fall back to a testnet default
(§5.7).

`GOOGLE_CLIENT_ID` (and its `_SANDBOX` / `_TESTNET` / `_MAINNET` overrides) is comma-separated, and every id becomes its own aud entry on the OidcKeyRegistry. Google issues one OAuth client per application type and the client id is the `aud` of the id_tokens it mints, so mobile (iOS client) and the web wallet (Web client) present different auds for the same user — an allowlist holding only one of them fails every claim from the other surface. A native client id also cannot be reused in a browser: Google's authorize endpoint refuses it outright, so sharing one id across both surfaces is not an option. The list is seeded by the deploy's add-only `oidc:aud:*` steps on every run — a missing aud is added, a present one skipped, the live registry otherwise untouched — so a new surface lands with the next deploy; adding one without deploying goes through the operator-only `add_aud` — `oidc-jwk-cron`'s `update_aud` script, dispatchable on staging via the `Add OIDC aud (staging)` workflow (§4.3). Redeploying instead is safe only while no live email links matter: each paylink bakes the registry address at deposit, and the JWK cron follows the address doc, so links bound to a replaced registry rot on the next key rotation.

### 5.3 The deployment record and the config profile

The deploy's record is the manifest-slice envelope it emits (§5.2's deployctl narrative,
`packages/backend/src/manifestSlice.ts`): per-contract address + class id computed from the
artifacts the run actually deployed with, ClaimFPC's `configHash` + `policyManifest`, and the
zkJWT vkey hash, keyed by the deployment slot and the source commit.
The profile publisher composes it into the served document; the sandbox generator builds the
local document from the same envelope. There is no separate address file: deploy idempotence is
chain state plus the bridge-claim resume file, and a re-run recomputes everything from what is
live. Determinism is the drift check — a contract's address commits to its class id, so a changed
artifact or config moves the address and the inventory redeploys it, while a live instance at the
derived address can only carry the artifact that derived it. Backend services resolve contracts
by network + name from the profile document their env pair names.

**Where a `ContractService` gets its addresses is one required, explicit `source` option** with
exactly two values (a JS caller omitting it hits a runtime guard naming both).
`source: "local-ledger"` answers from storage alone — the deploy scripts and the sandbox test
harnesses own their addresses and write them in; a miss is `undefined`, with nothing to refetch.
`source: "profile"` answers from a `ContractServiceConfig` snapshot the composition root
supplies at construction. The snapshot is immutable for the life of the instance — a wallet fetches
its profile at every boot and caches it nowhere, so replacing addresses in place would only race the
next boot, and nothing anywhere reconciles against a previous one (below). Artifact resolution pairs an address with its
artifact by threading rather than by re-reading: a caller that resolved an address hands it to the
fetch, and an anchored fetch resolves the INSTANCE's artifact — the PXE probe at that address
outranks the bundled artifact, because a redeployed class reaches the bundle before it reaches the
chain; the bundle answers on a PXE miss, which our own register paths keep equivalent to "instance
unknown" by always writing class and instance together. An explicit overrideArtifact substitution
outranks every source — the override check sits inside the one fetch every path funnels through —
and an anchored fetch bypasses the shared artifact cache in both directions, which holds only
name-derived artifacts. In profile mode the snapshot
is the only address writer, so `setContractAddress` throws, and the remaining accessors read that
one snapshot: metadata comes from its per-contract `meta`, and the L1 read carries only the
tuple-overlaid oxide addresses (a profile states no L1 addresses of its own).
The oxide overlay is an independent knob — the deploy callers pass `oxideEnvProfile: null` explicitly
rather than inheriting it from their source — and in profile mode the effective address map is the
snapshot **unioned** with the overlay, because a profile deliberately leaves oxide-owned contracts to
the manifest: name lookup and reverse artifact lookup both read that one map, so the two views
cannot disagree about `oxideToken`. With no tuple resolved, `oxideToken` reads as absent, not
stale — except on mainnet, where a name lookup that resolves
nothing throws a typed manifest error instead: mainnet has no state where the token address is
legitimately unknowable, and the generic "no address" failures downstream fire far from the cause.
This mirrors the L1 fail-closed guard, and its scope is exactly the name lookup: a config snapshot
that carries an explicit oxideToken row is honored over the guard, reverse lookup stays soft
everywhere, and other networks keep the soft path so non-token flows survive an outage.

**Cross-boot address changes in profile mode.** Nothing detects one, and nothing needs to. A profile boot persists nothing — no address map, no artifact-hash stamp, no oxide tuple — and refetches the profile every time, so an address that moves between boots is simply the new address, with no stale local state to reconcile against. A token address that moves is the one case that means more than a redeploy: it signals an intra-rollup portal migration, which the migration flow owns end to end, not a cache to invalidate here.

The top-level version key doubles as the per-generation selector: a generation that reads this file
resolves the slot named by its own compiled-in `CONTRACT_SERVICE_VERSION`, so coexisting generations
MUST use distinct versions — the v4 snapshot stays at `0.0.2` while `0.0.3` is the v5 slot — keeping
their differently-class-ID'd addresses from colliding in the shared file. Reading it is now the
frozen v4 exit runtime's alone: the v5 stack takes its addresses from the config profile, and
`0.0.3` survives only as the deploy slot the envelope and the profile generator agree on. `l1Addresses` is versioned the
same way — `registry[version].l1Addresses[network]` — so each generation's oxide L1 stack (portal,
token) records into its own slot; a legacy top-level `l1Addresses` block persists from
pre-versioning files.

`l1Addresses.<network>.paymaster` is the dev-only self-mode `OxidePaymaster` (production
sponsorship is Pimlico-hosted); the operator's deploy script
(`packages/backend/account-service/scripts/deploy-and-fund.local.ts`, per `docs/deploy-runbook.md`)
deploys and funds exactly that contract and prints the address as a paste-ready handoff block
rather than writing the file. The `OxideAccountFactory` every onboarding op's `initCode` deploys
through is oxide's on every network, read from their manifest tuple — no obsidion record carries
it (a frozen registry file's legacy `l1Addresses.factory` slot holds the retired CREATE2 stealth
factory; no live path reads it).

Every address map carries a **mainnet** key, present-and-blank until cutover; its values come from
the mainnet L2 deployment (§5.7). Reading an
empty/zero mainnet slot fails closed rather than being taken as a resolved address — a mainnet
`ContractService` refuses tuple-less empty/zero `token`/`portal`, and onboarding refuses an
absent/zero manifest `accountFactory` (`resolveOxideAccountFactory`). `initFPC()` requires `sponsorFPC` on testnet/sandbox but tolerates its absence
on mainnet, whose initial launch skips the ungated (drainable) `sponsorFPC`. No FPC serves mobile
there — `obsidionFPC` is not deployed (§2.2.2) — and deploys pay through the self-bootstrapped
`passwordFPC` (§5.2), never from admin-held fee juice. For the same reason the
client signing-key recovery flow (`recoverSigningKey`) is disabled on the initial mainnet launch:
its recovery tx pays through `sponsorFPC`'s `fee_entrypoint_private`, which is not deployed there.

**The config-service successor.** Two packages implement the config registry the wallets and services boot from, split on who needs what: `packages/config-client` (`@obsidion/config-client`) is the leaf carrying the schema, the fetch/resolve client, and `toContractServiceConfig` — everything a *consumer* needs, depending on `@obsidion/core` and zod alone, so a backend service or composition root can take it without pulling the publish toolchain. `packages/backend/config-service` (`@obsidion/config-service-host`) keeps the profile documents and the serve/validate/publish CLIs, and imports the leaf like any other consumer. Together they are a served, versioned `.env` for the zkmoney backend and the mobile/web wallets. A value is admitted only if it is *profile-anchored* (differentiates by network and/or by version); constants, secrets, operational tuning, and test-mode gates stay baked. Class ids are served and enforced under document authority: a consumer verifies the document's identity — the `profileId` it was built against and the `network` it runs on — and the served document is then the authority for its content, since whoever can write the store already controls the addresses and node URLs a wallet would take from it on every tier, so enforcing the served class adds no authority they lack. What a wallet consumes from the document is explicit: contract addresses, the paylink class ids it enforces, the version's `nodeUrl`, the web wallet's `l1RpcUrl`/`accountServiceUrl`/`xmtpEnv`, and the oxide pointer. `expectedGitSha` stays advisory against the LIVE manifest either way — a client warns when it has moved off the pin, and never adopts. On mainnet the pin itself is not advisory: the schema's document check requires every version of a mainnet document to carry one — the 40-zero sha remaining the not-yet-recorded sentinel, so a placeholder document parses while a boot against it fails closed at the manifest gate — and mobile additionally requires the version's whole oxide pointer to equal the operator's baked mainnet pair, so a served document can never be both the manifest it names and the independent side of its own same-sha check. The document is likewise bound to the runtime that will execute it — a profile whose `shared.rollupVersion` is not the one this build was compiled against is refused rather than adopted, because an appended version moves every client at once while the toolchain, PXE store and protocol client are baked. That binding is active on sandbox and testnet and deliberately absent on **mainnet**, because `GENERATIONS` is testnet-shaped: its canonical entry names a testnet rollup, so comparing a mainnet version against it would reject correct documents. Both roots therefore skip the check there rather than check the wrong number, and network-scoped generations — the same data the frozen-v4 mainnet exit needs — are a prerequisite for activating a production profile. The unit is one document per **profile** (`profiles/<profileId>.json`, filename = opaque profile id — `staging-v5`, `prod-v5`, and an ephemeral stack's hash-named profile coexist in one bucket and resolve identically); the profile id names the deployment tier and the rollup generation it runs on, while `network` names the chain. Inside the document: `network` is a closed enum (`sandbox|testnet|mainnet`) pinned to `shared.l1ChainId`, so a preview env is a new profile on an existing network and can never side-step mainnet fail-closed logic; a required `current` field names the live version, so a cutover is an appended entry plus a moved pointer rather than an edit to an existing one, and the `versions` map is append-only by operator policy — the publisher does not compare a candidate against the previously published document, so a pinned consumer relies on the policy holding — even though the document as a whole is not; `current` must name a version the document carries, which is what stops the pointer contradicting its own map; naming the live version rather than inferring it is also what makes rollback and prepublication expressible — a bad version is left in place and pointed away from instead of deleted or out-numbered, and a version can exist before it goes live — while a consumer that must not move underneath itself still passes an explicit version instead; each **version** is a self-contained snapshot of one deployment, carrying everything that can move between deployments — the obsidion `gitSha` it was cut from, `nodeUrl`, `l1RpcUrl`, `accountServiceUrl`, `zkmoneyApiUrl`, `paylinkDomain`, an optional `vkeys` map carrying hashes rather than full verifying keys — reported, never bound, because `PaylinkEmail` takes `vkey_hash` as a parameter and stores it in the escrow note, so a deposit commits to the depositor's own bundled hash and the skew that breaks a claim is between two clients rather than between a client and the chain; the served hash is the only way a client learns what the fleet compiled, and one that bound it instead of its own would let a bad document mint notes nobody can claim, so consumers compare and warn and never adopt, and a version with no meaningful circuit omits the block rather than serving a zero hash that reports skew against every reader — a `contracts` map, and an `oxide` **pointer** (`{manifestUrl, stack, expectedGitSha?, expectedEntryTimestamp}` — the last the required publish-stamp of the manifest entry the deployment was pinned against, the entry identity a git sha cannot be since oxide redeploys one commit with entirely different addresses; stamps are unique per publish and entries immutable, so any change moves it, a content-identical republish moves it too, and telling the two apart on a mismatch is the operator's comparison; read by CI's drift guard, by the sandbox host — which refuses to serve a manifest published since the sandbox profile pinned it, closing the window where an oxide redeploy after profile generation would serve a coherent-looking pair from two different stacks — and advisorily by every consumer's profile fetch, a fire-and-forget comparison that warns in the consumer's own log and by construction never fails, delays, or alters a boot, with the epoch instant as the defined not-yet-recorded sentinel) — so reading an older version reports what it actually shipped with instead of borrowing whatever the current one uses, and `shared` keeps only what no deployment in the document can change (`l1ChainId`, `rollupVersion` — the rollup the whole document is scoped to — and `xmtpEnv`). The entry shape is versioned per entry: each version carries its own required `schemaVersion`, because the append-only map will eventually hold entries of different shapes and a reader must be able to tell per entry whether it speaks one — an entry marked with a schema a build does not know parses opaquely (no shape rule fires on what cannot be read) and fails only when something resolves it, with a typed `UNSUPPORTED_VERSION_SCHEMA` the consumer can render as "app update required", so a consumer pinned to an entry it does speak keeps booting after `current` moves past it. The envelope deliberately carries no marker of its own: additive envelope growth is absorbed by the wire path's unknown-key pruning, and an envelope a build cannot parse is fatal with or without one — a marker there would version an error message, not a behavior. Migrating onto a new rollup is therefore a new document (`staging-v6.json`), never a new version inside this one, which makes the one pointer a consumer ever re-aims coincide with the one event that warrants a deliberate redeploy. Version ids are `x.y.z`, our own deployment identifier restarting per document rather than an aztec version, and they share the spelling of the `CONTRACT_SERVICE_VERSION` they succeed so a device that stored one keeps reading the same value once the address registry is gone; leading zeros are refused because `0.0.3` and `0.0.03` would be two keys a reader cannot tell apart, and beyond that ids need only be unique, since `current` and not ordering picks the live one. Each version also carries a `deployedAt`, a reference point for ordering deployments and anchoring an incident timeline rather than an audit record — versions backfilled from the address registry are approximate by construction, because a registry slot was written per contract and its contracts share no single instant. The repo commits one document per live generation — `staging-v4.json` and `staging-v5.json`; no prod document is committed — the prod profile is composed by the first mainnet deploy, once oxide's manifest carries the values it pins. The frozen generation keeps a profile home of its own rather than riding as a second version inside the current one; the freshness guard's `STAGING_PROFILE_ID` names which of them it checks (§4.3). Oxide-owned values are never copied, keeping oxide's env-registry manifest the single authority; the version name deliberately collides with the oxide manifest's own `versions` map, whose keys `oxide.stack` indexes. The `contracts` map holds both layers: on L2 `{address?, classId, meta?}` (`classId` required while `address` is not, so a class with no single deployed instance is representable — and for the per-instance names themselves, `paylinkDirect`/`paylinkEmail`/`obsidionAccountAlpha`, the document check rejects an address outright: every link derives its own escrow and every user their own account from the class, so there is no instance a fleet-wide address could truthfully name), on L1 `{address}` alone (no class to verify; the live L1 surface is oxide's or the bundler's — the `OxideAccountFactory` included — and reached through the manifest pointer, so no committed profile carries an L1 entry, though the shape remains for a future obsidion-owned L1 contract), the 20-vs-32-byte address width telling them apart. Key sets differ per version by design — a version predating a contract omits it. Empty strings validate nowhere (absent = key absent — the rule the current registry's 13-of-14 `""`-slotted entries motivated), the version's address map replaces the `contractServiceVersion` indirection, and https is required on every network but `sandbox` — keyed on the closed `network` enum rather than a self-declared tier, so a document cannot opt itself out. The zod schema (the leaf's `src/schema.ts`) is the single normative shape; the host's `src/serve.ts` serves the same documents locally for dev/sandbox (port 8083, boot-time validation, per-request re-validation, plus the `/oxide/sandbox.json` sandbox-manifest route) while staging/prod serve them as static objects behind S3 + CloudFront (`iac/modules/backend-tier/modules/config-service`, instantiated env-parameterized by the backend-tier module — staging-enabled via `enable_config_service` — with the publish grant on the deploy role in `accounts/staging/oidc.tf`); clients cannot tell which they are talking to, which is what deletes the sandbox resolution branches at cutover. The host's `src/publish.ts` stamps `publishedAt`/`gitSha`, re-validates, uploads with `max-age=60, must-revalidate`, and invalidates exactly the profile path (`.github/workflows/publish-config-profiles.yml`, dispatch-only — a cutover, appending a version and moving `current` onto it, is a deliberate operator action). The leaf's `src/client.ts` (`fetchConfigProfile` + `resolveVersion`) shrinks a build's baked config to `{profileUrl, version?}` and makes every failure typed and fatal — including 404, so a torn-down ephemeral profile fails loudly instead of degrading to silently-stale cached config. One carve-out: `fetchConfigProfile` prunes keys zod reports as unrecognized — top-level, `shared`, per-version and `oxide` additions — and re-parses, because a published field addition must not brick binaries that cannot update on demand; a field added inside a contract entry parses through the L1/L2 union and stays fatal (entries extend through `meta`), every substantive violation stays fatal, direct `parseConfigProfile` stays strict for the authoring gates, and jwk-cron shares the wire tolerance deliberately. The unknown per-entry `schemaVersion` is the other deliberate tolerance — opaque at parse, typed-fatal at resolution, per above. What stops a build booting the wrong document is the identity pair its consumer checks — the `profileId` it was built against and the `network` it runs on — rather than a tier the document declares about itself. `toContractServiceConfig` maps a resolved version onto the `ContractServiceConfig` snapshot `@obsidion/core/types` declares — the version's L2 entries become the snapshot's contracts map. That mapping is the leaf's alone: `@obsidion/contracts` never imports it, so the contracts layer takes a plain snapshot and never learns the profile vocabulary. The two vocabularies spell every contract the same way, so what remains in that one file is the version's `oxide.stack` → the overlay's `version`, and the drop of profile keys the wallet has no `ContractName` for; it stays the single place a future divergence would land.

**Consumption cutover.** The profile document is the only boot source. Both wallets require the profile env pair and refuse to start without it (§3.4, §3.8); `oidc-jwk-cron` is profile-fed end to end (`CONFIG_PROFILE_URL` + `CONFIG_EXPECTED_PROFILE_ID`, §3.5) and so are its one-shot operator scripts, which resolve through the cron's own `resolveProfileBoot` so a script cannot act on a different tier than the cron it operates on; `account-service` is profile-only on every tier — the `enable_account_service_profile` flag no longer selects a boot mode, it only determines whether a tier's infrastructure supplies the mandatory `CONFIG_PROFILE_URL`, so with the flag off on prod a newly built image refuses to boot there until the prod store/publish chain lands (the release tag deploys every service, so the first routine prod release after this ships needs the interim withhold-and-dispatch procedure); the `xmtp-bot` CLI requires its profile URL, with endpoint overrides (RPC, node) still layered over the document while identity values (the oxide pointer, the chain id) come from it alone; `web-bench` is uniquely allowed a default URL because it is sandbox-only — guarded by a pre-PXE assertion that the document's `network` really is `sandbox`, since that default is a real URL and a pasted staging one would otherwise resolve. The deploy tooling is the one non-profile consumer: it runs `ContractService`'s `local-ledger` source, the second of its two — the run records its own deployments, never over HTTP. Production activation is an infrastructure sequencing question, not a code gate: prod's config-service store and publish path do not exist yet and `enable_account_service_profile` is off there; the prod profile document is composed and published when that chain lands. The trust model once it does is the document-authority model above — mobile requires a mainnet version's oxide pointer to equal its baked pair; account-service and the web wallet trust the identity-checked document, with the mainnet same-sha manifest gate enforced fatally — and the network-scoped `GENERATIONS` restructure the mainnet version-binding check needs has not happened. The hosted addresses.staging.zk.money bucket and its iac module persist solely for released field builds and the frozen v4 exit (`GENERATIONS[v4].services.addressRegistry`), until that support horizon closes — nothing in this tree serves or writes it — its addresses/* objects are frozen. Dropping `ADDRESS_REGISTRY_URL` from the cron's task definition is a separate iac change rather than part of the consumer work: iac auto-applies on merge while backend images ship from an RC tag or a manual dispatch, so removing the variable in the same PR could strip it from a running task definition — the variable is unread and harmless meanwhile. `account-service` is profile-fed on every tier (§3.5) — it holds no L2 contract addresses and never constructs a `ContractService`, so it takes the chain id `shared` pins from the document, then follows that version's oxide pointer for the L1 `Registry` and `RegistrationController`. The L1 RPC endpoint is the one value where the env still wins and the document is only the fallback: a keyed endpoint is a credential, which is why it is an SSM SecureString, and a profile is served publicly so its `l1RpcUrl` can only ever be a public node. Letting the document win there would move a funded operator off its paid provider on the first profile-mode boot without saying so. `Registry` and `RegistrationController` come from the manifest on every tier — the controller optional, since a manifest deployed pre-controller carries none (or oxide's zero placeholder); an absent one is read from the registry's `registrationController()` as a stopgap while oxide's manifest omits the field, and only when that too is zero or unreadable does the service issue no terms; the factory, paymaster, entryPoint and ENS domain stay out of the resolution entirely because nothing in the claim server consumes them. Both chain ids are compared as `bigint` because the profile carries a number and oxide's manifest a decimal string. On mainnet the service trusts the identity-checked document like every tier — the accepted model: it holds no baked manifest pair of its own, and what still refuses there is the pre-existing set — wrong identity, the profile/manifest chainId cross-check, and the profile's `expectedGitSha` enforced fatally against the live manifest. Resolution happens once at boot and is never refreshed — every consumer copies these values at construction, so an oxide roll or a version cutover strands onboarding until the service restarts; the accepted trade is that the boot event (`account-service.config.resolved`, carrying the resolved values plus profile/manifest provenance — with the L1 RPC reduced to host + digest, since the endpoint it names is a credential, plus an `l1RpcSource: env|profile` discriminator, because a blanked keyed override silently falls back to the profile's public node and the log has to say which side won) makes that a one-line diagnosis rather than a multi-day one. `profiles/staging-v5.json` is composed by the deploy pipeline from the envelope each deploy emits.

### 5.4 Mobile release

- **Expo app config:** `packages/mobile/wallet-mobile/app.json`. Bundle ID `xyz.obsidion.mobile`. No
  `eas.json` present.
- **CRS files:** `bn254.local` and `grumpkin.local` (~71MB) are downloaded via `pnpm build:crs`
  (which calls `scripts/download-crs.sh`, itself driven by a Rust binary). They must be added to the
  Xcode project under Build Phases → Copy Bundle Resources for the app to find them at runtime.
- **Build outputs:** native Rust slices and the JSI modules produce XCFrameworks consumed via
  CocoaPods.
- **Release defenses:** the app crashes loudly at config load (`wallet-mobile/src/config.ts`) when
  `IS_TEST_ACCOUNT=true` in a release configuration; likewise it refuses a release build whose
  selected oxide manifest resolves to `dev.json` or local `sandbox.json` unless the local-smoke
  escape hatch `EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true` is set, and asserts every
  non-enclave outbound URL is HTTPS. The manifest is chosen by `EXPO_PUBLIC_OXIDE_ENV` (§3.4,
  `staging` default); `EXPO_PUBLIC_OXIDE_ENV=dev|local|sandbox` and the escape hatch are
  bundle-time-inlined env vars that must NEVER be set in an EAS/release profile.
- **Node auth:** `EXPO_PUBLIC_NODE_API_KEY_{SANDBOX,TESTNET,MAINNET}` sits beside the per-network
  `EXPO_PUBLIC_NODE_URL_*` (per-network literals because Metro inlines only static member access).
  `config.ts` resolves the active network's key into `NODE_API_KEY` and `app/_layout.tsx` hands it
  to `ObsidionCoreProvider`'s `networkConfig`, from which NetworkStorage publishes it (§3.3). It is
  baked into the shipped binary, so the gateway key must be origin-restricted or disposable.

### 5.5 Version pinning and bumps

The Aztec SDK version is the centralized pinned value: every package references it, and `Nargo.toml`
for every Noir contract pins the same tag.

**That value is dictated by `vendor/oxide`, not chosen independently.** We track whatever Aztec tag the oxide pin carries — currently `v5.2.0`. This is a lockstep constraint, not a preference: both layers reject a near-miss, so the two sides cross together or not at all.

- **Noir.** Crate identity is derived from the git tag string, not from content. Our contracts import `oxide_lib` and `oxide_token_contract`, so if our `Nargo.toml` tag differs from oxide's by even a suffix, the compiler sees two distinct `aztec` crates and rejects every crossing value — `Expected type AztecAddress, found type AztecAddress`.
- **TypeScript.** `AztecAddress`, `Fr`, and `Capsule` carry a private `_branding` field, so two copies of `@aztec/stdlib` in the pnpm graph are nominally incompatible. Our code hands capsules and addresses to `@oxide/oxide-client`, so a version skew there fails at the boundary (`teeOperation.ts`) — and would be an `instanceof` hazard at runtime even if it compiled.

Both failure modes were observed while oxide sat on `v5.2.0-nightly.20260814` and this tree tried to pin released `v5.2.0` — the `noir-projects/` trees of those two tags are byte-identical and it still failed on both counts. So an Aztec bump is never a local edit: it is a `vendor/oxide` bump that happens to carry one, and any Aztec version in the tree that disagrees with the pin's is a bug, not a rounding difference.

Crossing from that nightly to stable `v5.2.0` moved no contract: their `noir-projects/` diff was tag-only, so every class id, the zkJWT vk, and the ClaimFPC address pins came back byte-identical. A version-only Aztec bump is expected to leave every snapshot untouched; one that moves a class id means something other than the version changed with it.

**What the nargo `1.0.0-beta.25` toolchain cost.** Three consequences outlive the bump itself:

- **`string_search` is vendored** (`packages/contracts/contracts/libs/string_search/`, Apache-2.0). The nargo `1.0.0-beta.25` that ships with the `v5.2.0` toolchain removed `as_slice()` on fixed-size arrays, which the released `noir_string_search` `v0.3.3` still calls, so `zkJWT` could not compile against it. Upstream fixed it on `main` but has cut no release since, and nargo git dependencies accept only a `tag` — not a `rev` — so there was nothing taggable to point at. The copy sits at `deef7410`; retire it for a normal git dependency once upstream tags a release containing `6fcc547`. Its sources feed the zkJWT verifying key, so editing them moves `ZKJWT_VKEY_HASH`, `ZKJWT_VK_BASE64` (Check D), and `PaylinkEmail`'s class id — which the staging profile records and the wallet asserts against the served config.
- **Artifact globals gained a level.** An `#[abi(...)]` global is now `{ name, value: { fields } }` rather than `{ fields }`. Readers must go through `.value` — this is shipped code, not just tests: `claimFpcGas.ts` reads ClaimFPC's declared gas this way, and a stale accessor throws the "rebuild the contracts" error rather than degrading quietly.
- **A circuit failure is only a WARNING.** `build_contracts.sh` continues past a failed non-SSoT circuit compile, so a broken circuit surfaces far downstream as a missing artifact (`zkJWT.json` → the web-wallet typecheck) rather than at the build. A local `src/artifacts/target/` can also hold a passing artifact from an earlier toolchain and mask the failure entirely; the honest check is a clean `aztec-nargo compile` in the circuit directory, or CI, which starts empty.

`pnpm bump` (in root `package.json`):

```
pnpm update-versions && pnpm install && pnpm build-contracts
```

- `pnpm update-versions` runs `scripts/update_versions.sh --oldVersion vX --newVersion vY`, which
  sed-rewrites:
  - every `Nargo.toml` `tag = 'aztec-packages-vX'` → vY,
  - every `package.json` `"@aztec/*": "X"` → vY,
  - skipping `packages/mobile/*` (mobile is bumped separately because of the forks), `vendor/`
    (the submodule carries its own pin and moves by gitlink), and `.claude/` (live git worktrees,
    which the unscoped `find .` would otherwise rewrite on unrelated branches).
- `pnpm install` re-locks.
- `pnpm build-contracts` recompiles all Noir + regenerates artifacts + re-runs codegen so TS
  bindings match.

The two seds differ in strictness: the `package.json` one matches a quoted `"vX"` exactly, but the
`Nargo.toml` one is an unanchored substring replace. With a suffixed tag in play, `--oldVersion
v5.2.0` would rewrite the `v5.2.0` inside `v5.2.0-nightly.20260814` and corrupt every tag. Pass the
full current tag as `--oldVersion`, and when only the npm pins need to move, edit the `package.json`
files without re-running the Nargo pass.

`AZTEC_VERSION` is also pinned as an env var in every CI workflow that installs the Aztec CLI —
`ci-sandbox.yml`, `ci-postgres.yml`, `ci-drift-guards.yml`, `ci-reorg-e2e.yml`,
`deploy-backend-staging.yml`, `deploy-web-wallet.yml`,
`release-web-wallet-desktop.yml`, `add-oidc-aud-staging.yml`, `deploy-new-version.yml` — and all
must move together with the pins above, since the drift guards diff committed artifacts against a
fresh compile.

**`vendor/oxide` pin.** The oxide submodule (`vendor/oxide`, remote `aztec-labs-eng/oxide`) is
pinned to an explicit commit, not a moving branch: the vendored Noir/Solidity contract sources must
match the **deployed** bytecode for class-ID / verification-key parity, so the pin tracks the
**deploy lineage** (`arv/deployments`) rather than `main` (which carries contract-changing work a
given deployment lacks — pinning there breaks parity). The exact commit lives in the gitlink and is
the source of truth; because the live deployment is a moving pointer, the pin is re-verified and
re-bumped per deployment roll. When several deployments are live from **interface-identical** cuts
(identical contract sources → identical class-IDs/VKs), one pin — sitting on the newest such cut —
satisfies parity for all of them at once, and each deployment's `expectedGitSha` still tracks its
own cut independently (§2.6); e.g. the pin may advance to a mainnet-prod cut while the `staging`
profile stays on its (interface-identical) ancestor. Bumping is order-sensitive: checkout the new
commit, recursively update nested submodules, **stage the `vendor/oxide` gitlink before any
`pnpm install`** (else the root `prepare` hook's `git submodule update` reverts it), then run the
FULL `pnpm build-contracts` rather than only the changed vendored contracts — our own Noir imports
`oxide_lib` (claim_fpc takes `compute_recipient_commitment` from it), so a
pin that merely renames a symbol breaks our compile while every vendored artifact still builds.
For any consumed L1 contract that changed, run `node scripts/build-oxide-tee.mjs` so
`@oxide/l1-contracts/dest` and the SDK/backend test harness are refreshed from the vendored sources;
that script compiles a fixed package set with tsc, so a pin adding a vendored source tsc rejects
fails the build — `EXTRA_EXCLUDES` is where such a file is dropped (currently `oxide-client`'s
`@oxide/noir-contracts.js` dependents and `tee-enclave`'s `src/testing/` worker entrypoints, which
import with explicit `.ts` extensions for Node's native type stripping). A tsc failure now clears the
package's `dest/` before rethrowing, because tsc emits what it could and the script's mtime staleness
check would otherwise treat a half-built package as current and skip it on the next run — reporting
success over a broken build.
re-diff the SDK's checked-in `oxide-client` copy against the pin (`l2_operations.ts` — its header lists the deliberate divergences; the collector needs no copy since oxide #555 carries its accounting-shape filter, so `packages/sdk/src/oxide/index.ts` re-exports `@oxide/oxide-client/token_operations_collector.js` directly), and re-mirror any `Pool`
process-entrypoint calldata-shape change into `withdrawalFinalization.ts`'s multi-era
`POOL_WITHDRAWAL_ABI` — a hidden ABI surface the finalization reader owns, where an unmirrored
new-era shape silently drops the L1-tx link on post-cutover finalizations. The profile documents' per-version
`oxide.expectedGitSha` (`profiles/staging-v5.json` and its tier equivalents) — the full 40-char deploy
sha of the pinned cut
— moves on a **separate** step from the artifact pin: a contract-side reconcile bumps `vendor/oxide`
while the profile sha stays on the live deployment, and the cutover edit advances the sha once
oxide publishes the new cut's manifest. A boot-time WARN fires when the live tuple's `gitSha` drifts
from either (§2.6), so between the reconcile and the cutover the not-yet-live cut warns by design,
and any other stale pin surfaces as a loud (non-blocking) signal rather than a silent overlay/pin
desync.

**Source ownership.** Oxide and Aztec remain the canonical owners of the implementation logic behind `@oxide/*` and `@aztec/*`; this tree is a consumer of their public subpaths, not an alternate owner of their internals. A missing consumable API is treated as an upstream design defect, not a local problem to route around — this team controls or can modify both dependencies, so the fix is a structural or platform-neutral seam landed upstream, then consumed here after a repin (exactly the pattern the collector/broadcaster dedup follows below: the copies were deleted once the seam existed upstream, and `packages/sdk/src/oxide/index.ts` re-exports the vendored modules directly). Downstream code should read as adapters and wallet-specific behavior layered over that upstream surface, not a parallel copy of its implementation. The mobile JSI forks (§3.4's fork table) and the divergences documented in the changelog below (e.g. the kept `paymentMethod` field) are explicit, individually-justified exceptions to this rule — they are not precedent for a new copy, and the expectation is to keep reducing their number over time as upstream gains the seams that make them unnecessary, not to hold them up as examples.

The current pin is `93c9b7a9` — the tip of oxide `v5`, the merge of the intent-payload cap fix (oxide #627) on top of the artifact-free broadcaster split (oxide #556). It supersedes the pre-merge stack tip `4a0cba10`, which is not an ancestor of `v5`; the deployed staging cut is
`e2a2d064`, which predates the intent rework: the intent-shape contracts are not yet deployed, so
the class-id sentinels' on-chain leg (`VERIFY_ONCHAIN_CLASS_ID=1`) cannot pass against staging until
oxide cuts a deploy from the merged stack, and the local-build sentinel is the only live leg. `GENERATIONS[v5].expectedGitSha` tracks the deployed cut, so the boot-time
drift WARN stays quiet. Only the v5 sha tracks that deployment: the v4 sha (the v4 `GENERATIONS`
entry) tracks its own deployment and stays put.

This pin's lineage carried the Aztec `v5.2.0` bump (§5.5) alongside the usual contract drift. Two
oxide API changes crossed into our tree with it: oxide moved the refund second-authorization factor
from the master tagging key to the master fallback key (`SpendMetadata.masterTaggingSecretKey` →
`masterFallbackSecretKey`), and the client's L1/L2 context now takes a `ChainDataSource` (`node` →
`chain`) so a static snapshot can stand in for a live node. `OxideAccount` additionally gained
ERC-1271 (`isValidSignature`, delegating to the UserOp path's `_rawSignatureValidation`): additive to
the ABI we consume, but it changes the implementation bytecode, and accounts are ERC-1167 clones —
already-deployed accounts are unaffected, while a counterfactual address computed against the prior
implementation and not yet deployed resolves elsewhere.

That roll was a **per-version upgrade, not a full redeploy** — the opposite shape from its
predecessor, and the distinction is what sizes the cutover. Only `versions.v5.current` moved
(`portal`, `pool`, `l2Token`, `l2SipaBroadcaster`, both subsidy managers, `operationExecutor`, and
`pcr0` for the new enclave image). The entire `shared` L1 block is byte-identical:
`accountRegistry`, `accountFactory` and `sipaFactory` all survive, so no tag was freed, every
already-issued SIPA is still one the Pool's bound registry deployed (deposit addresses keep working
under the new registry-gating), and `domain_claims` needs no reset — its identity digests key on the factory-predicted address
and its stored signatures on the registry's EIP-712 domain, neither of which moved. `rollupVersion`
held too, so obsidion's own L2 contracts in the registry's `0.0.3` slot are untouched. What DOES
follow the roll: `GENERATIONS[v5].portalAddress`, the two sentinels' `LIVE_*` addresses, an update
of the registry `0.0.3` slot's `oxideToken` (it tracks `l2Token`), and a ClaimFPC redeploy — its
immutable config binds the token and the broadcaster, and both moved.

The preceding pin (`78028604`) was the full-redeploy shape: it moved the whole `shared` L1 stack as
well, making `accountRegistry`, `accountFactory` and `sipaFactory` new contracts with empty storage —
which is how a registry reset frees every previously-claimed tag.

That split is the shape of every cutover. Anything read live from the manifest needs no edit at all
(§3.2.1); what does are the values that TRACK the deployment rather than read it —
`GENERATIONS[v5].portalAddress` (the migration/exit path's portal; re-pin only after checking the
candidate's `POOL()` / `UNDERLYING()` against the manifest, per the note on that field),
and `GENERATIONS[v5].expectedGitSha`. The one on-chain consequence is ClaimFPC, whose immutable config binds the token, the
broadcaster and the registry's EIP-712 domain — its deploy detects that itself (§2.4.2).

Relative to `9a7b265`, this pin brings **swap-on-withdraw**, the upstreamed collector and broadcaster (consumed from the vendor build rather than copied), and the **registry/resolver/factory split** that reshapes the SIPA and registration surfaces:

- **Swap-on-withdraw (oxide #510 + #540)**: the L1 `SwapEscrow`/`SwapEscrowFactory` feature (CREATE2 escrows a relayer executes a swap route through, hardened against the pre-funding grief), its `@oxide/l1-contracts` TS helpers and generated ABIs, and oxide-client's `swap_on_withdraw.ts` plus `submit`'s `teeUnsignedInteractions` seam. Additive in wallet-consumed packages; nothing in-tree calls it yet — #1270 is the consumer and picks it up when it rebases onto this pin.
- **Namespaced accounting effects (oxide #619/#622)**: every effect `effects.nr` emits now serializes as `[ACCOUNTING_EFFECT_IDENTIFIER, typ, ...payload]`. The identifier namespaces the accounting effects on the shared `emit_offchain_effect` channel, so the collector keeps what carries it and skips everything else — replacing the `(typ, serialized length)` shape filter the wallet's deleted copy (and the closed oxide #555) used. Every payload offset shifts by one and each shape's length grows by one (DepositEffect 6 → 7 fields). The reader is renamed and is now **synchronous**: `collectTokenEffects` → `collectAccountingEffects`, `CollectedTokenEffects` → `CollectedAccountingEffects`. `packages/sdk/src/oxide/index.ts` re-exports the upstream module and both TEE-operation builders call it unchanged otherwise (upstream `buildTokenOperation` takes the structural `AnchoredNodeReads` — a `Pick` of `AztecNode` — so the services' `node` argument satisfies it, and `PortalAssertions` accepts their `{ deposits }` literal). The wallet keeps only the DepositEffect field-order pin (`packages/sdk/scripts/tokenOperationsCollector.test.ts`), which `buildTeeOperation` hydrates into a `SpentDeposit`; discrimination and filtering are upstream's own suite.
- **Intent-payload cap (oxide #627)**: the restructured registration `intentData` is 384 bytes, +96 over the record it replaced, which pushed the worst-case registration payload — operator-signed terms, so every signature is present — to 1248 bytes against a 1240-byte cap, making `broadcast_sipa` reject every registration intent. `SIPA_INTENT_PAYLOAD_FIELDS` is raised 40 → 44 (1364 bytes). A terms-less registration is 1152 bytes and always fit, which is why only the signed-terms path exposed it. Landed upstream rather than worked around here, per the no-local-patch rule; upstream now carries a capacity guard over the worst-case shape.
- **Registry / resolver / factory split**: `SIPAFactory` becomes a permanent standalone contract — the CREATE2 deployer every SIPA address commits to, and the owner of both intent implementations — so `deploySIPAContract`/`predictSIPA`/`depositSIPAImplementation` move off the registry (`encodeDeploySIPAContract` → `encodeDeploySIPA`). CCIP resolution moves to a swappable `Resolver` module the registry points at through `latestResolver`, so `resolve`/`resolveWithProof` target the manifest's new `sipaResolver`. `AccountRegistry.Resolver` becomes `ResolverOperator` (`depositPool` → `oxidePortal`) and loses its `getResolvers()` enumeration — discovery is the `ResolverOperatorUpdated` log history, deduped and read back (`fetchSipaResolverOperators`); `resolverSignup` + the granular `updateResolver*` calls collapse into one whole-struct `updateResolverOperator` upsert keyed by `msg.sender`. `User` gains `resolverOperator` (what the wallet used to record as `resolver`) and its `resolver` is now registry-stamped. The registration intent restructures to `abi.encode(bytes recordData, uint256 beneficiaryId, bytes32 recipientCommitment)` and consent moves onto `recordData` alone; `RegistrationController` gains the consent check and the 4337 account deploy, and is blessed via `updateRegistrationController`. Wallet-side this reshapes `@obsidion/core`'s registration types, front-core's `encodeRegistrationData`/`consentDigest`/`computeSIPAAddress`, sdk's intent + sweep + discovery builders, and the sandbox deploy script. `sipaResolver` is optional in the deploy script's adopt-shared set for the same reason `registrationController` is: a v4 band's manifest predates the split and carries neither. One capability is lost outright — `AccountRegistry.registerUser` now admits only the RegistrationController, so the self-service `userSignup` the xmtp-bot's `register-sandbox` batched into a userOp no longer exists; that command keeps only its XMTP-binding half and fails closed on an unregistered tag, pointing at the registration-by-deposit flow.
- **Artifact-free broadcaster (oxide #556)**: `broadcastL1Operation` and `fetchSipaNotes` move to `@oxide/oxide-client/broadcaster_calls.js`, typed over the structural `L1OperationBroadcaster` slice exported from `@oxide/oxide-lib/l1_operation_calldata.js`; `broadcaster.ts` keeps the artifact-bound `registerSipaBroadcaster` plus a compile-time assertion that the generated bindings satisfy the structural types, so codegen drift surfaces upstream as a type error instead of in artifact-less clients. The mobile v4-exit broadcast (`broadcastExitOperation.ts`, the migration machine's `withdrawing` phase) drops its hand-rolled `methods[tier.method]` dispatch and calls `broadcastL1Operation` over the wallet's own codegen'd `SIPABroadcasterContract`; the `broadcast_l1_operation_16k` payload-shape guard survives as a direct `encodeL1OperationCalldata` probe. `EXTRA_EXCLUDES` is unchanged — `broadcaster.ts` and the barrel stay excluded, while `broadcaster_calls.ts` and `swap_on_withdraw.ts` build clean into `dest/`.

The only `.nr` moves are `oxide_lib/constants.nr` and `oxide_token_contract/effects.nr` (the accounting identifier); the SIPABroadcaster source is untouched, and its sentinel reproduces its pinned id from a fresh compile at this pin. **Both class ids move.** The OxideToken id (`0x1880067b…` → `0x2afdcb5d…`) follows the effect layout, which is part of the contract; the SIPABroadcaster id (`0x25a1f775…` → `0x1b30d12f…`) follows `SIPA_INTENT_PAYLOAD_FIELDS`, which is the length of `broadcast_sipa`'s `intent_payload` array. Both sentinels are re-pinned to fresh local builds. Those ids gate the cutover: a wallet at this pin parses effects with the identifier prefix and broadcasts into a 44-field array, while the deployed staging contracts do neither — so this pin is only shippable once oxide cuts a deploy carrying both. Both sentinels' on-chain leg stays unrunnable until then. No vendored `package.json` changes, so the lockfile stays put.

Relative to `78028604`, the previous pin brought a **floorless withdrawal rail**, a registry-gated deposit
admission check, the capsule-length TEE signature fix, and a rewritten resolver circuit — all
reconciled in-tree:

- **Floorless `processWithdrawals` (oxide #431)**: `Pool.processWithdrawals` loses its
  `RewardFloors` argument and its strict sibling — skip-on-failure is now the only behavior, so
  `processWithdrawalsAllowingSkip` is gone and the surviving 3-arg entrypoint returns the per-entry
  `ProcessResult[]`. `RewardContext` itself is unchanged. Mirrored as the newest era in
  `withdrawalFinalization.ts`'s `POOL_WITHDRAWAL_ABI`, which now carries four eras; the reader keys
  on `args[0]`/`args[2]`, identical in all of them. `MigrationService.emitExitL1Operation` does NOT
  follow the pin — the frozen generation's pool speaks the floors-era selector permanently, so it
  encodes against a file-local ABI rather than the vendored `PoolAbi` (which tracks the current cut).
  The relayer's `--withdrawal-min-batch-reward` flag went with the floors; nothing in-tree passed it.
- **Registry-gated deposits (oxide #427)**: the `Pool` admits deposits only from SIPAs the
  `AccountRegistry` deployed, which is why `state.ts` publishes `shared.accountRegistry` as the
  Pool's sole issuer binding. A hand-rolled SIPA can no longer deposit.
- **AccountRegistry key rename (oxide #432)**: "stealth" is gone from the registry's key names —
  `User.stealthPublicKey` / `Resolver.stealthPublicKey` -> `publicKey`,
  `updateUserStealthPublicKey` -> `updateUserPublicKey`, and the two `*StealthPublicKeyChange` events
  -> `*PublicKeyChange`. It is the same secp256k1 SIPA point; only the field name moved. Callers
  updated at the vendored-type boundary (`oxideRegistration.ts`, `registryUserResolver.ts`,
  `sipaResolverDiscovery.ts`, the sandbox deploy + xmtp-bot register paths). Our own domain types keep
  `sipaStealthPublicKey`, which stays the clearer name for a value that is NOT the Aztec
  `masterTaggingPublicKey`.
- **Capsule-length TEE signature (oxide #409)**: `TeeSignedData` signs `BoundedVec`s rather than
  fixed-width arrays, so the enclave commits to each component's LENGTH and not just its slots — a
  truncated capsule can no longer verify and freeze notes.
- **secp256k1 constants gained a `K1_` prefix**: `oxide_lib::constants`' `{N,P}_{HI,LO}` ->
  `K1_{N,P}_{HI,LO}`, same values. Inert for obsidion: no obsidion Noir imports these constants
  (claim_fpc's only `oxide_lib` import is `compute_recipient_commitment`).
- **Backward spent-deposit pruning (oxide #426)**: `prune_spent` iterates the deposit
  `CapsuleArray` backward. `for_each` reads the length once and does not tolerate `remove` from
  inside the callback; forward removal made trailing reads run past the shortened array and wedged
  SIPA claims.
- **Resolver circuit rewrite (oxide #391, #404)**: the circuit is simplified and its `pinned/`
  vk + `PinnedResolverVerifier.sol` regenerated together.
  `scripts/build-oxide-resolver-circuit.sh --force` re-derives the verifier from the pinned vk and
  confirms they still agree — the gate that catches a vk/verifier desync before it reverts every
  on-chain resolve.
- **Fleet hardening (oxide #422, #436, #437)**: the TEE fleet is productionized, self-destroys after
  a 1M-signature budget, and enforces a per-IP ingress byte limit. Router-side; the wallet's
  `FleetSigner` path is unchanged.
- **oxide drops its sponsored FPC (oxide #434)**: every oxide L2 tx now pays from its sender's
  bridged fee juice, and upstream removed `L2SubmitContext.paymentMethod` along with the v4 migration
  harness. The SDK's vendored `l2_operations.ts` KEEPS that field — obsidion txs pay through its own
  FPCs (§2.2), and `buildTeeOperation` threads it into both the sim and the send. This is now a
  deliberate fork divergence rather than a verbatim copy.

Relative to `aff68f33`, the pin before it brought an enclave **fleet** (oxide #406) and a lazy-deposit
vocabulary rename, on top of the delegated token operations via authwits (oxide #330) — the
`#[authorize_once("from", "authwit_nonce")]` gates on `transfer`/`withdraw` that make a
ClaimFPC-sponsored exit authenticable (§2.4.2) — a `Pool`-internal USDC/USDT-to-portal-token deposit
swap, and a token-internal randomness-index change; the contract- and client-facing surface, all
reconciled in-tree:

- **Enclave fleet (oxide #406)**: a single enclave behind one URL becomes a fleet of equal peers
  behind a router. `RemoteTeeSigner` is replaced by `FleetSigner` (pins one enclave, verified
  against the portal's registration binding, and seals every request to it; re-pins and retries when
  the router reports that enclave is gone) over an immutable `PinnedEnclave` handle, with the wire
  layer split into `enclave_transport.js`. `loadTeeSigner` forwards the new split timeouts — an
  attestation-fetch budget and a much larger sealed-operation budget — instead of the single knob it
  used to cap at 20s, which existed only because upstream had one; a worst-case
  `signTokenOperation` is tens of seconds of enclave CPU and now gets its own ceiling. A fleet with
  no routable enclave fails immediately rather than retrying, since capacity returns only when a
  replacement host boots and registers.
- **Lazy-deposit rename (oxide #385)**: "claim" is gone from the deposit-spending vocabulary
  everywhere — `OxideToken.store_unclaimed_deposit` -> `store_deposit`,
  `enumerate_spendable_notes` -> `enumerate_owned_notes` (which now also enumerates locally
  nullified notes, so a post-freeze soundness bug cannot hide a note from refund), the
  `CLAIM_EFFECT_TYPE` offchain discriminator -> `DEPOSIT_EFFECT_TYPE` (same value 4, same 6-field
  layout), and on the client `DepositClaim` -> `SpentDeposit`, `ClaimantMetadata(Resolver)` ->
  `DepositSpendMetadata(Resolver)`, `CollectedTokenEffects.claims` -> `.deposits`. The two contract
  renames move the `OxideToken` class id; the SDK's vendored collector fork tracks the upstream
  names verbatim, as it is meant to.
- **Frozen-refund witness rename**: the refund finalization inputs name the pinned freeze tip
  directly (`frozenTip` / `frozenTipMembershipWitness`, and `frozenTip` / `frozenTipSiblingPath` on
  the proof side) rather than calling it an anchor block. `getRefundableFrozenNotes` additionally
  takes the `AztecNode` and judges candidates against the freeze archive itself — archive membership
  plus pre-freeze spentness — instead of only filtering what L1 already refunded.

- **OxideToken**: ERC-20-style method names (`transfer`, `balance_of`), `withdraw`/`transfer` take
  an `authwit_nonce`, and `store_deposit` takes the bare `shared_secret_salt` field.
  Artifacts rebuilt; the shipped open policy commits no per-selector entries, so the renames ride
  the artifact rebuild alone (a per-call policy would name them in `buildClaimFpcPerCallEntries`).
- **Deposit-message privacy (oxide #312)**: the L1-visible deposit binding is a poseidon
  `recipientCommitment` (salt ‖ recipient, `SECRET_HASH` separator) and the message nullifier is
  keyed on the recipient's app-siloed nullifier hiding key — `SpentDeposit` carries the recipient's
  address preimage + `nhk_m`, threaded through `buildTeeOperation`/`buildSponsoredTeeOperation` as a
  `DepositSpendMetadataResolver` (defaulted from the `ObsidionAccount`). front-core's pure-JS mirrors
  (`computeStealthRecipientHash`, `computeSIPAAddress`) track the new derivations and circuit
  fixture.
- **SIPA**: `SIPANote` carries `{shared_secret_salt, resweepable, intent_hash_hi, intent_hash_lo}` —
  the `intentHash` (`keccak256(intentData)`) rides as two big-endian u128 limbs (a full bytes32
  recombined as `(hi << 128) | lo`, never round-tripped through one `Fr`, which would truncate a
  keccak that exceeds the field) — and the SIPA CREATE2 commits to six immutable args
  (`[intentHash, recoveryAddress, rollupVersion, depositPool, depositFeeStore, resweepable]`) of a
  clone whose `implementation` IS the intent type (`DepositSIPA` / `RegistrationSIPA`). The one generic
  `broadcast_sipa` delivers this note to the recipient so the payer's own wallet rediscovers a deposit
  through the normal discovery path; the note carries no implementation word (impl-by-context).
- **AccountRegistry** (renamed from Registry): the NameClaim EIP-712 domain name is
  `"Oxide AccountRegistry"` — mirrored in `claimFpcConfig.ts` and the sdk fixture; a stale name
  silently rejects every claim signature.
- **Withdrawal unification (oxide #325)**: `Pool.processWithdrawals*` carries a 6-field
  `RewardContext` (no `checkpointNumber`) — one of the four eras mirrored in
  `withdrawalFinalization.ts`'s `POOL_WITHDRAWAL_ABI`; withdrawal-publishing logs are
  siloed-tagged, so `fetchPublishedWithdrawals` takes the `l2Portal`.
- **Split subsidy managers**: deposit and withdrawal subsidies draw from distinct manager contracts;
  the sandbox deploy publishes both (`current.depositSubsidyManager` +
  `current.withdrawalSubsidyManager`) and the local relayer runner passes each to its flag.
- **Env-registry schema v3**: the relayer rejects any manifest that isn't `schemaVersion: "3"`
  (`shared.accountRegistry`, `current.depositSubsidyManager`), so `deploySandboxOxide.ts` publishes
  v3; the wallet's `extractOxideEnvTuple` and the adopt/sync readers accept v2 or v3 (§3.2.1).

Because the cut changes Noir sources, the `OxideToken` class id moved with it — at `f5ddda36`,
whose `transfer` carries a `meta` passthrough sized to the private-event capacity
(`TRANSFER_META_LEN`, mirrored by `TestToken` so both tokens keep one selector) and whose `Transfer`
event is delivered unconstrained. That is an ABI break: every `transfer` caller passes `meta`, and
our own Noir callers (`paylink_note`, `deposit`) send zeros. `SIPABroadcaster`'s
did NOT: its source and its `oxide_lib` dependency are untouched, so only its
deployed instance moves. Sandbox redeploys from the pin, and the class-id sentinels
(`oxideTokenClassId.test.ts`, `sipaBroadcasterClassId.test.ts`) pin the LOCAL build and cross-check
it against whichever live instance runs that bytecode — both `LIVE_*` addresses track the staging
deployment and move with each roll even when the class id does not. The `OxideAccountFactory`
address is manifest-`shared` — it rolls with the deployment, not with the
vendored account sources, so a contract bump migrates no existing account. (Mainnet's manifest
ships a zero placeholder until oxide's ERC-4337 stack lands there; every consumer refuses it —
§5.2.) The one finalization semantic an offline reconcile cannot
cover is `OxidePortal`'s `epoch < freezeEpoch` withdrawal-eligibility gate, confirmed only at the
withdrawal live smoke (§3.3).

### 5.6 Local end-to-end

`packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh` brings up the backend services
pointed at testnet for in-emulator development (production SIPA sweeping + withdrawal finalization
is oxide-hosted, so no relayer runs there). Sandbox bring-up is one command (mobile L2 sends,
paylinks and withdrawals do not work there — §2.2.2):
`scripts/dev-up.sh --network sandbox [--target device|simulator]` (root shortcuts: `pnpm launch:ios`
for device, `pnpm launch:ios-simulator` for simulator, `pnpm launch:ios-simulators` for two
simulators (append `--simulators <n>` for more — the last flag wins); `pnpm sandbox:down` → the
shared `scripts/dev-env/sandbox-down.sh` is the matching teardown — kills every process incl. a
wedged never-bound aztec node, LISTENERS only so a connected browser tab isn't reaped with the
stack; it keeps per-sandbox state and Docker postgres by default (both bring-up paths self-heal a
dead chain under a surviving manifest), `--wipe` drops postgres volumes + the generated
per-deployment state for a cold start, and `--wipe-app` also uninstalls the simulator app) applies
the sandbox `.env` profile (network + oxide-env selectors, local service URLs,
`EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true`, `EXPO_PUBLIC_USE_SPONSOR_FPC=true`; a non-sandbox
profile is first backed up to `.env.bak`) plus the device IP, spawns a P-256-capable L1
(`anvil --odyssey --host 127.0.0.1 --port 8545 --chain-id 31337` — the account-service gasless
preflight needs the EIP-7951 precompile, and the loopback bind is load-bearing: the aztec CLI
wrapper spawns its own plain `anvil --silent` for `start --local-network` regardless of
`--l1-rpc-urls`, which dies on EADDRINUSE against a loopback bind but can shadow a wildcard bind on
127.0.0.1 for every localhost client, silently landing the whole stack on a chain without the
precompile; an existing `:8545` listener is reused so a preserved chain keeps working, and
`--target device` adds a `socat` LAN forward so a physical device reaches the loopback-bound L1),
launches `aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545` **detached with logs to a
file** (a Terminal-window-hosted node gets App Nap/QoS-throttled on macOS and reliably wedges at
world-state init without ever binding 8080 — detached it boots in ~30s; the spawned window only
tails the log), runs the sandbox backend launcher with the mock enclave by default (`--no-enclave`
to opt out, `--force-deploy` passed through), and only starts Metro + the iOS build once the backend
is ready (the generated profile at `localhost:8083/profiles/sandbox.json` and the manifest at
`localhost:8083/oxide/sandbox.json` both answering — the profile is generated only after the
deploys, so first runs take minutes). Metro is spawned
with `EXPO_NO_METRO_LAZY=1` (PXE init `import()`s the `@aztec/protocol-contracts` artifacts, and
with lazy bundling Metro serves those as split bundles whose dev-mode registration dies with
"Expected HMRClient.setup() call at startup"; folding them into the main bundle avoids it) and the
iOS build starts only after Metro actually serves on 8081 — `pnpm start` typechecks before binding,
and `expo run:ios` would otherwise start a second Metro that collides with the window's on
EADDRINUSE. `--simulators <n>` (n ≥ 2; implies the simulator target) builds once against the first
target sim and fans the installed bundle out to the rest — booted iPhone simulators first, newest
available models booted to fill — launching each extra sim into the same Metro via the dev-client
deep link, so n isolated wallet users are up for multi-user testing (e.g. p2p transfers). The
sandbox backend launcher (`scripts/dev-env/start-servers-sandbox.sh`, shared with the web wallet)
verifies the committed `resolver_circuit` pin on every run (idempotent on the vendor sha) and is
itself self-deploying. It deploys the oxide stack first if `sandbox.json` doesn't exist yet, is
stale (predates resolver-service/oxide-relayer/mock-tee support, detected by a missing or zero
`shared.nitroValidator`), points at a dead deployment (the manifest's pinned-version `portal` has no
code on `localhost:8545` — a restarted chain wipes contracts while `sandbox.json` survives), or
`--force-deploy`; the oxide sandbox deploy writes `sandbox.json`, generated `.env.sandbox` files,
and a manifest-matching local `Registry` resolver record used by mobile before account-service
registration. On the same triggers — or a deploy envelope whose slot doesn't match this checkout's
`CONTRACT_SERVICE_VERSION` or that carries no deployed `sponsorFPC` — it then bootstraps the
Obsidion contract set with a single `run:deploy -n sandbox` (version slot from `CONTRACT_VERSION`,
default `CONTRACT_SERVICE_VERSION`): one run covers the whole graph — FPCs, sponsorFPC fee-juice
funding, OIDC seeding, ClaimFPC config, PublicChecks — and is idempotent against the chain, so
re-runs self-heal a partial bootstrap. Only after any deploys
does it generate the sandbox profile and start config-service (serving the profile and the local
oxide manifest, awaited on both routes before any manifest consumer), then account-service,
resolver-service and oxide-relayer (deposits mode), sourcing generated `.env.sandbox` files when
present — account-service's profile triple is additionally passed explicitly at its launch, like
`PORT`, so a warm sandbox's pre-migration env file cannot strand the profile-only boot. Both vendored runners carry a hard dependency the local stack must satisfy: the resolver's rate limit is fleet-wide by construction and it refuses to start in any mode but `watcher` without a shared store, so the backend compose file runs an unpersisted Redis beside the Postgres account-service uses, and the relayer's manifest parse hard-requires `current.fpcFunder` — zero on sandbox, where the portal is deployed with no funder and a zero cut — with no absent-means-zero default of the kind the subsidy managers get. `--with-enclave` additionally starts and registers the mock TEE/enclave (§3.5)
and flips the relayer to `deposits,withdrawals`. The app wires its TEE signer for sandbox the same
way as testnet/mainnet — from the manifest's `portal`/`enclaveUrl` tuple, with an injected
`transformEnclaveUrl` hook rewriting `localhost` to the device's LAN IP on a physical device —
rather than skipping TEE-signed operations on sandbox entirely.

`scripts/nuke-and-rebuild.sh` is the documented escape hatch when the build chain (core → contracts
→ vendored oxide L1 artifacts → sdk → backend) drifts out of sync.

### 5.7 Mainnet migration

Mainnet is a recognized network everywhere the code branches on environment, but no shipped build
turns it on. The goal is that bring-up is **publish a manifest, fill in values, flip a flag** — not
a code scramble at cutover. The operational master — every value slot, its owner, where it's set,
and what a dry run can and can't prove — is
[`docs/mainnet-migration-checklist.md`](docs/mainnet-migration-checklist.md); the per-service
`.env.mainnet.example` templates are its executable form (present-and-blank, no secrets). This
section is the design behind that checklist.

**Three-network model.** `Network` is `{ testnet, sandbox, mainnet }`. Runtime config is selected by
the **active network**, not by an `isProd`/`type===TESTNET` proxy: `isProd` means
`network !== SANDBOX`, so testnet and mainnet share the production prover and the production
tx-timeout, and sandbox alone gets the dev-fast path. The _only_ per-network runtime axis is
`l1ChainId` — `MAINNET → 1`, `TESTNET → Sepolia`, `SANDBOX → local` — selected by a three-way on
`network.type`. Collapsing any of these into a two-way (the old `isProd === TESTNET` shape) silently
runs mainnet on the sandbox chain id with the prover off, so they move together.

**Gated off in testnet builds (parity).** A shipped testnet build carries all mainnet code paths but
never activates them: the mobile `getDefaultNetworks` adds the mainnet entry only when the
build-baked `EXPO_PUBLIC_ENABLE_MAINNET=true`, and every mainnet arm (node/L1-RPC table, oxide
profile, registry rows) defaults empty/inert. A fresh testnet install's persisted `NetworkStorage`
config is byte-for-byte what it was before mainnet existed.

**Where values live.** Four classes, by how you change them: **build-baked** mobile `EXPO_PUBLIC_*`
reads (need a new App-Store-reviewed binary — `NETWORK`, `ENABLE_MAINNET`, node/L1-RPC, the Design-B
oxide pointers, backend URLs); **backend runtime env** (`NETWORK=mainnet`, `NODE_URL_MAINNET`,
`L1_RPC_URL_MAINNET`, `L1_CHAIN_ID=1`, the account-service domainOwner KMS ARN + Pimlico API
key/policy id); **runtime-fetched** (the oxide manifest content — `token`/`portal`/`oxideToken`
are read from the manifest at runtime, never copied); and **cutover blockers no
tool writes** —
`adminAccount` / `oidcKeyRegistry`, which come from the mainnet L2 deployment (the initial launch
skips the ungated `sponsorFPC` and the JWK-cron `passwordFPC`; `initFPC()` tolerates a missing
`sponsorFPC` on mainnet, and `obsidionFPC` is not deployed at all), plus the manifest
`accountFactory` — oxide's on every network, zero on mainnet until their ERC-4337 stack lands
there, so a blocker only oxide clears (sponsorship + bundling are Pimlico-hosted on mainnet).
The hard-required build-baked pointers are covered by a Release non-empty assertion at config load
so a forgotten var fails the build rather than shipping misconfigured.

**Oxide profile.** Mainnet does not bundle a manifest URL; it is env-supplied
(`EXPO_PUBLIC_OXIDE_*_MAINNET` on mobile, `VITE_OXIDE_*` on web — web additionally REQUIRES the
expectedGitSha on mainnet, since the fatal same-sha gate needs a sha to compare). The launch is
**v5-only** (decided 2026-08-19; the earlier v4-same-sha plan is retired): the mainnet profile pins
oxide's v5 mainnet cut, whose gitSha and manifest values are filled at cutover. Mainnet's ClaimFPC
deliberately reuses the staging `CLAIM_FPC_PASSWORD`, but keeps its own deploy salt: the address
preimage carries no chain id, so a shared salt would make every staging redeploy move mainnet's
counterfactual too. Each network therefore has its own salt and its own address. On mainnet `extractOxideEnvTuple` enforces the prod schema —
every required address present and **non-zero**, with `entryPoint`/`ensDomain` hardcoded app-side
and the factory demanded non-zero off the manifest tuple by its consumers (§3.2.1) — and a fatal
same-sha `gitSha`, so a wrong or
partial manifest fails closed rather than degrading to empty registry rows with real funds.

**What prep does not give you.** Token decimals are flat-18 on every network already (§3.2.1); the
account-service onboarding gate needs the L1 P256/EIP-7951 precompile live on mainnet; mainnet
withdrawal finalization is **oxide-hosted** (there is no wallet-operated mainnet relayer — only a
cutover check that oxide's is live + funded). A testnet-pointed "shadow" build validates config-boot
/ oxide-profile / tag-resolution but is hardwired to chain 1, so its L2 send is best-effort and the
L1 legs and live-token behavior are proven only at the staged-mainnet smoke — the checklist carries
that residue with each item's validation. The mobile fee path is proven nowhere until the
replacement FPC lands (§2.2.2).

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

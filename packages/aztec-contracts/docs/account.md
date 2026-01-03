## ObsidionAccount (internal documentation)

This document describes how the Obsidion account abstraction works across:

- Noir contracts under `contracts/account/`
- TypeScript account/wallet integration under `src/obsidion/`

This is written for **Aztec core devs** and is intentionally technical.

For the full working outline (including extra diagrams/tables), see `docs/ob.plan.md`.

---

## 1) High-level goals

- **Modular authentication**: validation logic lives in authenticator modules (any signature / auth
  scheme).
- **Great onboarding + privacy**: lazy mode allows transacting without public deployment until
  needed.
- **Cheap private authwit**: `verify_private_authwit` avoids re-doing signature verification by
  checking a committed private note (`intents_hashes`).
- **Recovery**: supports recovery modules (currently MPK+JWT).

---

## 2) Architecture map

### Noir

- `contracts/account/src/main.nr`: `ObsidionAccount` contract entrypoints + storage +
  `verify_private_authwit`.
- `contracts/account/src/account_actions.nr`: authorization flow (outer hash, intent hashes, capsule
  parsing).
- `contracts/account/src/app_payload.nr`: `AppPayload` layout + call execution helpers.
- `contracts/account/src/recovery_payload.nr`: recovery sequencing.

### TypeScript

- `src/obsidion/ObsidionAccountEntrypoint.ts`: tx request builder (entrypoint selection, capsule,
  payloadHash).
- `src/obsidion/ObsidionAccount.ts`: account API (`switchAuthenticator`, setup tx construction).
- `src/obsidion/ObsidionAccountContractManager.ts`: instance/address derivation, classId plumbing.
- `src/obsidion/authenticators/ObsidionAuthenticatorBase.ts`: auth witness layout indices and base
  witness creation.
- `src/obsidion/authenticators/ValidationMode.ts`: lazy vs non-lazy configuration and pubkey index
  semantics.

---

## 3) Key concepts

- **Authenticator module**: a contract that implements validation (`validate(...)` /
  `validate_lazy(...)`).
- **Auth witness**: client-provided witness (via oracle) used by the account/module to validate.
- **AppPayload**: call bundle + `tx_nonce` (for cancellation).
- **Authwit intent**:
  - `inner_hash`: consumer-defined intent/action hash.
  - `intent_hash`: `H(msg_sender, chain_id, version, inner_hash)` (siloing).
- **Capsule**: untrusted client-provided data channel; used here for intent hashes.
- **Hashed IDs**: hashed mapping keys (authenticator IDs, signing pubkey IDs) to avoid address-keyed
  public mappings and enable rotation.

---

## 4) Modular architecture + modular authentication

This is the core architectural decision: **the account is a small “policy router”** and we push
feature logic into modules rather than hard-coding everything into one monolithic account contract.

This is inspired by the modular smart-account direction in ERC-6900 / ERC-7579. We do **not** claim
ecosystem-standard compatibility; the point is to capture the engineering advantages of modularity
inside the Obsidion/Aztec stack.

### Why modular architecture?

Compared to “put all validation / recovery / session keys / limits in the account contract”, modular
architecture buys us:

1. **Interoperability (module reuse)**: write a module once and run it on many accounts. Without a
   shared module interface, every account implementation becomes its own platform and modules must
   be custom-ported per wallet.
2. **Faster feature shipping + customization**: add/remove/upgrade a feature as a module rather than
   redeploying a whole account design. This makes it easier to tailor accounts per persona (trader
   vs gamer vs treasury) and iterate quickly.
3. **Upgradeability with fewer footguns**: keep a small, heavily-audited core stable and upgrade
   only the module that needs changing (e.g. passkeys, session keys, limits). This reduces
   audit/upgrade scope, though it shifts importance to module install/permission governance.
4. **Pragmatic side effect: contract size + readability**: a monolithic “do everything” account
   tends to hit size/readability limits; modularization keeps the account core understandable.

### What “module” means in Obsidion today (and next)

Right now we effectively have two module categories, with a third planned:

| module type            | today?  | responsibility                                                             | typical interface surface                                                                     |
| ---------------------- | ------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| authenticator          | yes     | validate `outer_hash` for tx authorization                                 | `validate(...)`, `validate_lazy(...)`, plus key lifecycle (e.g. `install/uninstall`)          |
| recovery               | yes     | recovery flows (MPK+JWT), implemented as an authenticator-style module     | `propose_recovery`, `execute_recovery`, `is_recovery_executable`, plus enable/install actions |
| delegation / execution | planned | allow a third party to execute a pre-authorized “program” for this account | likely “authorize + execute” and revocation/nullification APIs                                |

### Contract-side delegation model (authenticator modules)

- **Non-lazy**: account checks authenticator enabled (`enabled_authenticators`) then calls
  `Authenticator.validate(outer_hash)`.
- **Lazy**: account validates witness-derived address correctness + calls
  `Authenticator.validate_lazy(outer_hash)`.

### Where the “module is enabled” check happens (and why)

- In **non-lazy** mode, the account enforces `enabled_authenticators[authenticator_id] == true` as a
  private note read inside `is_valid_impl(...)`.
- In **lazy** mode, we intentionally avoid depending on that enabled-set for validation (no-deploy
  goal). Instead, lazy correctness comes from witness-level address derivation and module-side
  checks.

### Why enabled is private but disabled is public

On the account contract (`main.nr`), the control-plane state is split:

| state                     | type                                               | purpose                                             |
| ------------------------- | -------------------------------------------------- | --------------------------------------------------- |
| `enabled_authenticators`  | private immutable note keyed by `authenticator_id` | allowlist of installed/enabled authenticators       |
| `disabled_authenticators` | public mutable bool keyed by `authenticator_id`    | revocation/disable gate (enforced in non-lazy path) |

This is a deliberate tradeoff:

- **Enable** can stay private (privacy preserving).
- **Disable** must be immediate and globally visible to prevent misuse, and should avoid
  delayed-state inclusion-horizon issues (see section 13).

### Authenticator IDs (hashed mapping keys)

The account uses an ID key rather than indexing public state directly by `account_address`:

- `authenticator_id = H([account, authenticator], AUTHENTICATOR_ID_DOMAIN_SEPARATOR)`

This gives:

- **Privacy obfuscation (not secrecy)**: avoids “address-as-primary-key” public indexes.
- **Cheaper mapping access**: one computed key → one mapping slot (avoid nested mapping patterns).
- **Rotation/versioning**: identities include the module/key index so you can rotate without
  changing the account interface.

The full “why hashed IDs” rationale (including the nested-mapping cost angle and rotation mechanics)
is in section 13.

### Control-plane APIs

- `enable_authenticator` (private; only self)
- `disable_authenticator` (public; only self)
- `reenable_authenticator` (public; only self)
- utility reads: `is_authenticator_enabled`, `is_authenticator_disabled`, `is_authenticator_valid`

**Operational note**: even though `disable_authenticator` is a public function, it can only be
called by the account itself (`msg_sender == self.address`). In practice, you call it from an
account-signed tx (i.e., it’s “public execution” but still self-authenticated).

---

## 5) Aztec phases (setup vs app) and why we have `execute_after_setup`

### What phases mean in practice

- **Setup phase**: fee payer selection + setup work. Some operations are restricted until setup
  ends.
- **App phase**: main execution.

After `context.end_setup()`:

- Calling `end_setup()` again will fail.
- Writes performed after setup ends are revertible with app logic (important for authwit
  commitment).

**Operational requirement**: private logs and note-tagging require `set_sender_for_tags`. The
account calls `set_sender(self.address)` at the start of each entrypoint; otherwise you can hit the
runtime assertion:

- “Sender for tags is not set when emitting a private log. Set it by calling
  `set_sender_for_tags(...)`”

### Why `execute_after_setup(...)` exists

`execute_after_setup(...)` (in `main.nr`) runs **after setup ends**, and is the central place we:

- enforce **pubkey not nullified** (`assert_pubkey_not_nullified`)
- enforce **authenticator not disabled** (non-lazy mode only)
- commit **`intents_hash`** (only when tx uses authwits), so a later `verify_private_authwit` can
  validate

It is also where we intentionally place checks/writes that must happen after setup ends:

- it's banned to manipulate public state during setup in Aztec.
- pubkey nullification checks can rely on module-side public mutable state safely here
- `intents_hashes` commitment becomes revertible with app logic (prevents dangling authorization)

### Fee payment method semantics

The fee method decides whether we must treat `call[0]` as a setup call. This is decided in
`set_as_fee_payer(...)` (in `account_actions.nr`).

| fee_payment_method    | Must treat `call[0]` as setup? | Who ends setup?                                           | Notes                                              |
| --------------------- | -----------------------------: | --------------------------------------------------------- | -------------------------------------------------- |
| PREEXISTING_FEE_JUICE |                             no | account (`context.end_setup()` inside `set_as_fee_payer`) | “all calls” path usually safe                      |
| FEE_JUICE_WITH_CLAIM  |                            yes | setup call                                                | setup call expected at `call[0]`                   |
| EXTERNAL              |                            yes | setup call                                                | **`call[0]` must be fee payment call** or tx fails |

### Cancellation (`cancellable`) and tx nullifiers

Both `AppPayload` and `RecoveryPayload` carry `tx_nonce`. If `cancellable = true`, the account
computes:

- `tx_nullifier = H([tx_nonce], GENERATOR_INDEX__TX_NULLIFIER)`

and emits it via `context.push_nullifier(tx_nullifier)`. This enables “cancel by reusing the same
nonce” semantics.

### Diagram: phase-aware call ordering

```mermaid
sequenceDiagram
participant User
participant EntrypointTS as EntrypointTS
participant Account as ObsidionAccount
participant SetupCall0 as SetupCall0
participant AfterSetup as execute_after_setup
participant AppCalls as AppCalls1toN

User->>EntrypointTS: buildTxRequest(calls,fee,intents?)
EntrypointTS->>Account: call entrypoint*(...)
alt after_setup=true
  Account->>SetupCall0: execute call[0]
  Account->>AfterSetup: pubkey_not_nullified + auth checks + commit intents_hash
  Account->>AppCalls: execute calls[1..N]
else after_setup=false
  Account->>AppCalls: execute calls[0..N]
  Account->>AfterSetup: pubkey_not_nullified + auth checks + commit intents_hash
end
```

---

## 6) Why we have 4 entrypoints (circuit cost rationale)

In zk circuits, large `if/else` chains are expensive because the circuit must account for all
potential branches. So we split the 2×2 matrix into separate entrypoints:

- lazy vs non-lazy validation
- with intents vs without intents

| Entrypoint                    | Lazy? | With intents? | Primary job                                                 |
| ----------------------------- | ----: | ------------: | ----------------------------------------------------------- |
| `entrypoint`                  |    no |            no | standard execution (non-lazy validation)                    |
| `entrypoint_lazy`             |   yes |            no | lazy witness validation + execute                           |
| `entrypoint_with_intent`      |    no |           yes | outer-hash signature + commit intents_hash post-setup       |
| `entrypoint_with_intent_lazy` |   yes |           yes | lazy outer-hash validation + commit intents_hash post-setup |

### Benchmark (gate counts)

We have a quick real-world comparison in `docs/benchmark.md` (measured from e2e tests using
`EcdsaK256Module`).

| method                                        | gate count |
| --------------------------------------------- | ---------: |
| `ObsidionAccount:entrypoint_lazy`             |    102,609 |
| `ObsidionAccount:entrypoint_with_intent_lazy` |    108,319 |
| `ObsidionAccount:entrypoint`                  |    109,110 |
| `ObsidionAccount:entrypoint_with_intent`      |    114,826 |

Observations:

- “With intent” variants cost ~\(5.7k\) more gates than their “no intent” sibling in this benchmark.
- Module validation cost is comparable across modes:
  - `EcdsaK256Module:validate_lazy`: 51,235 gates
  - `EcdsaK256Module:validate`: 50,203 gates

### Additional rationale: ABI split and constraint minimization

Beyond the general “avoid big if/else” argument, splitting entrypoints also helps because:

- The **ABI differs** for “with intent” vs “without intent” (`intent_hashes` is an extra argument).
- Each entrypoint can keep a smaller, more direct constraint set (e.g. lazy witness validation only
  exists in the lazy variants).

### Diagram: TS entrypoint selection

```mermaid
flowchart TD
  start[createTxExecutionRequest] --> hasIntents{authWitnesses.length>0}
  start --> isLazy{validationMode.isLazy}
  hasIntents -->|no| noIntents[noIntents]
  hasIntents -->|yes| withIntents[withIntents]
  isLazy -->|no| nonLazy[nonLazy]
  isLazy -->|yes| lazy[lazy]

  noIntents --> nonLazy --> ep1[entrypoint]
  noIntents --> lazy --> ep2[entrypoint_lazy]
  withIntents --> nonLazy --> ep3[entrypoint_with_intent]
  withIntents --> lazy --> ep4[entrypoint_with_intent_lazy]
```

---

## 7) Lazy mode (onboarding + privacy)

### Primary goals

1. **Onboarding UX**: transact without sending a deployment transaction.
2. **Privacy**: keep the account contract private until it must become public (enable authenticator
   / install key / recovery).

### Benchmark note (circuit cost)

See `docs/benchmark.md` for one concrete measurement. In that benchmark:

- `entrypoint_lazy` is ~\(6.5k\) gates cheaper than `entrypoint` (102,609 vs 109,110).
- The module validation itself is roughly the same order of cost (`validate_lazy` 51,235 vs
  `validate` 50,203).

This is not a universal truth (depends on the exact tx), but it’s a useful sanity check when
reasoning about “lazy vs non-lazy” overheads.

### Transition triggers (non-lazy setup required)

- new authenticator module
- new signing key (install needed)
- recovery installation / recovery-driven switch

### Deployment matrix (must deploy?)

| Case | new authenticator? | new signing key? | lazy or non-lazy | must be deployed? |
| ---: | -----------------: | ---------------: | ---------------: | ----------------: |
|    1 |                yes |              yes |         non-lazy |               yes |
|    2 |                yes |               no |         non-lazy |               yes |
|    3 |                 no |              yes |         non-lazy |               yes |
|    4 |                 no |               no |             lazy |                no |

### Salt and mode selection

`switchAuthenticator` selects lazy vs non-lazy by comparing the account’s “original salt” vs the
candidate authenticator’s salt. Background (salt / recovery / backup design) is tracked in the prior
notes:
[Obsidion Mobile Wallet Keys Recovery / Salt backup](https://www.notion.so/zkpassport/Obsidion-Mobile-Wallet-Keys-Recovery-Salt-backup-2c546c13215480768a93f63ac831560c?source=copy_link).

### What “lazy validation” actually proves (witness-level)

Lazy mode is not “no validation”; it’s “validation without relying on account-side installed state”.
The witness carries enough to prove that the account address is correctly derived from:

- authenticator module address
- signing pubkeys (for lazy mode only)
- the account’s **original** contract class id

In Noir (`contracts/libs/authwit/src/lib.nr`), `ObsidionAuthWitness.is_valid(...)` enforces:

- `pubkey_index == LAZY_VALIDATION_PUBKEY_INDEX` (index 0 reserved)
- `salt = compute_ecdsa_salt(authmod_address, signing_pubkeys)`
- `verify_computed_address_from_witness(this_address, salt, class_id)`

In TypeScript (`src/obsidion/authenticators/ObsidionAuthenticatorBase.ts`), this is mirrored by:

- populating pubkeys and classId only when `validationMode.isLazy === true`
- always writing `pubkey_index` from `ValidationMode` (`0` in lazy, `>= 1` in non-lazy)

### Why we pin to the _original_ class id in lazy mode

When `switchAuthenticator` decides a candidate is lazy-compatible, it sets:

- `ValidationMode.lazy(originalClassId)`

This is intentional: it makes lazy mode robust to contract upgrades, because the witness/address
verification binds to the original class identity rather than the current upgraded class id.

### What lazy mode still checks (intentionally)

Even in lazy mode, we still enforce “lazy mode can be disabled” via module-side public mutable
state:

- `execute_after_setup` always calls `Authenticator.assert_pubkey_not_nullified(signing_pubkey_id)`

So nullifying the lazy key slot (typically index `0`) disables lazy operation.

---

## 8) Cheap private authwit via `intents_hashes`

### Single-signature binding

#### Design goal: reduce user signatures

The primary UX goal of this scheme is **“sign once per tx even when authwits are involved.”**

Before this design, a user typically had to sign:

- **1×** the main transaction payload hash, **plus**
- **N×** authwit intent hashes (one per authorized action, e.g. token approvals)

With Obsidion’s `outer_hash` (called `combined_payloads_and_intents_hash` in `account_actions.nr`),
we reduce that to:

- **1×** signature over `outer_hash = H(app_payload.hash(), intent_hashes[0..3])`

This also has a useful side effect: the single signature now **cryptographically binds** “which
authwits were authorized” to “which app calls are being executed”.

For authwit-enabled txs, we sign a single `outer_hash` binding:

- `app_payload.hash()`
- up to 4 `intent_hash` values (unused slots are `0`)

### Capsule and commitment

The TS entrypoint writes a capsule with a fixed layout:

| index | value                          |
| ----: | ------------------------------ |
|     0 | `app_payload.hash()`           |
|  1..4 | `intent_hash_0..intent_hash_3` |

Then, during execution, the account commits:

- `intents_hash = H(intent_hashes[0..3])` into `storage.intents_hashes` **after setup ends**
  (`execute_after_setup`)

#### Why the commitment is in `execute_after_setup` (revertibility)

The key “dangling authorization” hazard is:

1. setup ends and writes an authorization record
2. app logic later reverts

By committing `intents_hash` after setup ends, the commitment is reverted if app logic reverts, and
we avoid leaving behind an authorization record that could be reused.

### `verify_private_authwit(inner_hash)` behavior

When a consuming contract needs authorization, it static-calls:

1. Compute `intent_hash = H(msg_sender, chain_id, version, inner_hash)`
2. Load capsule, check `intent_hash` appears in capsule[1..4]
3. Recompute `intents_hash` from capsule[1..4]
4. Require `storage.intents_hashes[intents_hash]` exists (private immutable note)

#### Why the intent hash is siloed by `msg_sender`

The consumer contract address is part of `intent_hash` (via `msg_sender`), so an authwit intended
for contract A cannot be reused by contract B. This is the core “only the intended consumer can
consume this authorization” property.

### Why this is cheap (vs reference account patterns)

In many “reference account” patterns, `verify_private_authwit` repeats expensive cryptography (e.g.
ECDSA verification) inside the view function. In our design, `verify_private_authwit` is mostly:

- fixed-size membership check in a 4-element list
- one private-note existence check

### Scope restriction (intentional)

`verify_private_authwit` is intended to be usable **only within the same tx context**. We do not
support “portable private approvals” usable by third parties after-the-fact (delegation/automation),
because that can leak privacy.

Concretely, `verify_private_authwit` ends with a private note read:

- `storage.intents_hashes.at(intents_hash).get_note()`

If the caller’s PXE cannot see that note, the call fails. We treat that as a feature, not a bug: it
prevents third-party, out-of-context “private approvals” that are usually delegation/automation.

### Diagram: authwit flow

```mermaid
sequenceDiagram
participant User
participant Account as ObsidionAccount
participant Consumer as ConsumingContract
participant Capsule as CapsuleData

User->>Account: entrypoint_with_intent*(appPayload,intents)
note over Account: validate outer_hash via authenticator
Account->>Account: execute_after_setup(commit intents_hash)
Consumer->>Account: verify_private_authwit(inner_hash)
Account->>Capsule: load [app_hash,intent0..3]
Account->>Account: compute intent_hash(msg_sender,chain_id,version,inner_hash)
Account->>Account: assert intent_hash in capsule[1..4]
Account->>Account: recompute intents_hash(capsule[1..4])
Account->>Account: require intents_hash note exists
Account-->>Consumer: IS_VALID_SELECTOR
```

---

## 9) Operational notes: “disable lazy mode” and why account-level disable doesn’t gate lazy

### Why `disabled_authenticators` cannot block lazy validation

In lazy mode we avoid relying on account-side “enabled/disabled” state for validation (this is part
of the no-deploy / privacy-first goal). So `disabled_authenticators` is not used to gate lazy
validation directly.

This is also explicitly called out in `contracts/account/src/main.nr` next to
`disable_authenticator`: lazy-mode cannot be blocked by this flag; “disable lazy” is done by
nullifying the lazy pubkey on the module (next section).

### How to disable lazy mode (today)

Disable lazy mode by **nullifying the lazy pubkey index** on the authenticator module (typically
index `0`), e.g. `uninstall(0)` on the module. The account enforces
`assert_pubkey_not_nullified(...)` in `execute_after_setup`, making subsequent txs fail if the
active pubkey is nullified.

---

## 10) Why pubkey nullification checks happen in the account (not in module validate)

Authenticator modules avoid relying on public mutable state reads in setup (phase constraints).
Instead, the account runs `assert_pubkey_not_nullified` in `execute_after_setup` after setup ends,
before app-phase calls.

Concrete example: `EcdsaK256Module.validate(...)` contains a commented-out note that the
nullification assert is “not possible to call during setup phase”, so we centralize it in the
account.

```mermaid
sequenceDiagram
participant Account as ObsidionAccount
participant AuthMod as AuthenticatorModule
participant PublicState as PublicMutableNullifierState

Account->>AuthMod: validate*(outer_hash)
note over AuthMod: verifies signature / witness\n(avoids public-state reads in setup)
Account->>AuthMod: assert_pubkey_not_nullified(id)\n"execute_after_setup"
AuthMod->>PublicState: read nullified flag
```

---

## 11) ABI / layout coupling (Noir ↔ TS)

This account relies on multiple cross-language layout contracts:

- **Entrypoint ABIs**: TS encodes arguments matching Noir entrypoint signatures.
  - TS: `src/obsidion/ObsidionAccountEntrypoint.ts` (`getEntrypointAbi*`)
  - Noir: `contracts/account/src/main.nr` entrypoint functions
- **Payload structs**: changes to Noir `AppPayload` / `RecoveryPayload` require TS updates.
  - Noir: `contracts/account/src/app_payload.nr`, `recovery_payload.nr`
  - TS: `EncodedAppEntrypointCalls`, `encodeArguments(...)`
- **Auth witness layout**: witness indices must match between TS and Noir parsers.
  - TS: `src/obsidion/authenticators/ObsidionAuthenticatorBase.ts`
  - Noir: `contracts/libs/authwit/src/lib.nr` and module witness parsers
- **Capsule layout**: TS must write the capsule format the account expects (section 8).

### Practical versioning rule

If you change any of the following, you must update and re-verify the TS encoding logic:

- entrypoint parameter order/types (`ObsidionAccountEntrypoint.getEntrypointAbi*`)
- `AppPayload` or `RecoveryPayload` field layout
- witness indices used by authenticators
- capsule layout (`CAPSULE_SLOT` / array shape)

---

## 12) Recovery (MPK + JWT)

The account supports recovery via recovery modules installed/enabled as authenticators. Today’s
implementation is MPK+JWT recovery with entrypoints:

    - `entrypoint_propose_recovery`
    - `entrypoint_execute_recovery`

See `test/recovery/recovery.test.ts` for the spec-by-example flow (install → propose → execute).

### Recovery sequencing (payload-level)

Recovery uses `RecoveryPayload` (similar structure to `AppPayload`) and follows the same “optional
setup call at index 0” pattern:

- If fee mode requires a setup call, it runs at `function_calls[0]`, then the recovery logic begins
  at index 1.
- Otherwise recovery logic begins at index 0.

At a high level:

- **propose**: calls `MpkJwtRecoveryModule.propose_recovery(recovery_index)`
- **execute**: checks `is_recovery_executable(recovery_index)` then:
  - `enable_authenticator` on the account (for the new module)
  - `install(pubkey_x, pubkey_y, pubkey_index)` on the new authenticator module

### Diagram: recovery lifecycle

```mermaid
flowchart TD
  install[InstallRecoveryNoteAndEnableModule] --> propose[ProposeRecovery]
  propose --> wait[WaitDelayWindow]
  wait --> execute[ExecuteRecovery]
  execute --> enableNewAuth[EnableNewAuthenticatorOrKey]
```

### Why recovery is integrated as an authenticator

Recovery is treated as a modular authenticator flow: the account verifies the recovery module is
installed/enabled, then delegates to it. This matches the overall modular architecture:

- Recovery modules are “just another authenticator” from the account’s perspective.
- The account keeps a private allowlist of enabled authenticators (`enabled_authenticators`).

### Why recovery implies non-lazy setup in practice

Installing/using recovery typically forces at least one of:

- enabling a new module on the account (non-lazy)
- installing a pubkey at an index `>= 1` on the target authenticator (non-lazy; index 0 is reserved)

So recovery is a natural “privacy boundary crossing”: it often forces the account to become publicly
deployed once you actually use it.

### Implementation notes (current shape)

The recovery entrypoints share the same “setup/app” mechanics as normal entrypoints:

- `lib_encrypoint_recovery`:
  - calls `set_sender_for_tags(...)` via `set_sender(...)`
  - calls `set_as_fee_payer(...)` to determine if `function_calls[0]` is setup
  - emits the cancellation nullifier if `cancellable = true`
  - loads the recovery module address from the auth witness and asserts it is enabled

Then `RecoveryPayload.execute_recovery` performs:

1. `is_recovery_executable(recovery_index)` on the recovery module
2. `enable_authenticator(authenticator_address)` on the account
3. `install(pubkey_x, pubkey_y, pubkey_index)` on the new authenticator module

---

## 13) State model (why hashed IDs, and why we dropped DelayedPublicMutable for now)

### Why we use hashed IDs as mapping keys

We intentionally model control-plane state using **single-level mappings keyed by an ID** (a hash)
rather than nested mappings keyed directly by account/module addresses. This is driven by three
practical needs: **privacy obfuscation**, **cheaper access**, and **rotation**.

#### 1) Privacy (obfuscation, not secrecy)

If a public mutable mapping is keyed directly by `account_address` (or a `(module, account)` pair),
it becomes an obvious onchain index for activity for both:

- account-side control-plane state (e.g. “disabled authenticators”)
- module-side control-plane state (e.g. “this pubkey index is nullified”)

Instead, we compute an **ID** via hashing, e.g.:

- **Authenticator ID**: `get_authenticator_id(account, authenticator)` (account-side)
- **Signing pubkey ID**: `get_signing_pubkey_id(authmod, account, pubkey_index)` (module-side) and
  `ObsidionAuthWitness.get_signing_pubkey_id(account)`

Important nuance: this is **not perfect concealment** because the hash inputs are not secret. It is
best thought of as **obfuscation / de-indexing**: it avoids “address-as-primary-key” public patterns
even though an observer can still brute-force IDs for known inputs.

#### 2) Cheaper reads/writes (avoid nested mappings)

Nested mappings are typically more expensive than “compute one key → one mapping lookup”. Concretely
(conceptually):

- nested: `map[account][module_or_index]` forces you to derive/lookup the outer slot, then
  derive/lookup the inner slot (more hashing/derivation + more storage plumbing)
- single-level: `map[id]` does one “compute ID → read/write one slot”

Because these are control-plane checks we do every tx (e.g. nullification checks), the constant
factor matters.

#### 3) Rotation support (auth modules + keys)

We need authenticators and signing keys to be **rotatable**, while keeping “enabled / installed”
signals in private immutable notes (privacy). The trick is that the public control-plane state is
keyed by an **ID that includes an index/address**, so “new version” naturally means “new ID”.

Examples:

- **Authenticator rotation**: `authenticator_id = H([account, authenticator_address], ...)` means
  switching modules produces a new ID without changing the account ABI.
- **Key rotation / multiple keys**:
  `signing_pubkey_id = H([authmod_address, account_address, pubkey_index], ...)` makes each key slot
  addressable and revocable independently (including the reserved lazy slot at index `0`).

This aligns with TS witness/mode selection:

| mode     | `ValidationMode.pubkeyIndex` | meaning                      |
| -------- | ---------------------------: | ---------------------------- |
| lazy     |                          `0` | reserved lazy index          |
| non-lazy |                       `>= 1` | installed keys on the module |

### Why we stopped using `DelayedPublicMutable`

`DelayedPublicMutable` introduces **delay-based inclusion constraints** for private reads. On a slow
chain (low throughput / slow inclusion), this can be problematic:

- if delay is **short** (minutes), tx inclusion latency can exceed the safe horizon → tx
  invalidations
- if delay is **long**, UX suffers (waiting for authenticator/key/recovery setup changes to take
  effect)

So we moved relevant control-plane state to **immediate `PublicMutable`** (e.g.
`disabled_authenticators`, and module-side nullified key flags).

### Future direction: delayed private mutable

If/when Aztec introduces a delayed-private-mutable primitive (private analogue of delayed public
mutable), it may be worth revisiting:

- stronger “account can stay private longer (or forever)” properties
- but similar inclusion-horizon tradeoffs (depends on how it’s implemented)

Decision table:

| State primitive                | Privacy | UX latency | Risk on slow chain | Good for                                        |
| ------------------------------ | ------- | ---------- | ------------------ | ----------------------------------------------- |
| PublicMutable                  | lower   | best       | low                | immediate control-plane flags                   |
| DelayedPublicMutable           | lower   | depends    | high               | contention-free reads when chain is fast/stable |
| DelayedPrivateMutable (future) | higher  | depends    | depends            | preserve privacy while keeping delay semantics  |

---

## 14) Spec-by-example (tests are the executable documentation)

This repo already encodes most invariants and edge cases as e2e tests; treat them as the “ground
truth” spec.

### Lazy mode

- `test/account/lazy.test.ts`
  - happy-path transactions in lazy mode
  - tampered witness failure cases (invalid pubkey index, invalid address, invalid signature)

### Non-lazy mode

- `test/account/non-lazy.test.ts`
  - switching authenticators and/or signing keys permutations
  - enable/install/deploy combinations
  - uninstall/disable flows and gotchas
  - capsule tampering tests (intent hash mismatch)
  - “public key is nullified” / “authenticator is disabled” assertion coverage

### Recovery

- `test/recovery/recovery.test.ts`
  - install recovery note / setup payload
  - propose recovery (JWT + MPK preimage)
  - execute recovery (enable + install new auth/key)

---

## 15) Gotchas / invariants checklist

### Setup/app phase

- `set_sender_for_tags(...)` must be called at the start of entrypoints (private log tagging
  requirement).
- Never call `context.end_setup()` twice (app phase calls must not attempt to end setup again).
- If fee mode is **EXTERNAL**, `call[0]` must be the fee setup call.

### Call flags

- `hide_msg_sender = true` is only valid for **public calls**. Private calls assert this is false
  (see `AppPayload._execute_call`).

### Authwits

- `INTENT_HASHES_LEN = 4` (unused slots must be `0`).
- Capsule is untrusted, but `verify_private_authwit` is gated by the committed private note.
- `verify_private_authwit` is intentionally **not** a portable approval mechanism across txs.

### Key management / nullification

- Lazy pubkey index is `0`; non-lazy installed keys must use indices `>= 1`.
- Disabling lazy mode is done via **nullifying** the lazy pubkey index on the module (e.g.
  `uninstall(0)`).
- The nullification check key is a hashed ID:
  - `signing_pubkey_id = H([authmod_address, account_address, pubkey_index], SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR)`
  - computed from the auth witness (`ObsidionAuthWitness.get_signing_pubkey_id`) and checked via
    `Authenticator.assert_pubkey_not_nullified(signing_pubkey_id)` in `execute_after_setup`.

### “Two salts” (do not confuse)

| name            | where                     | purpose                                         |
| --------------- | ------------------------- | ----------------------------------------------- |
| deployment salt | account derivation        | determines account address/instance identity    |
| tx request salt | `TxExecutionRequest.salt` | per-request randomness, unrelated to deployment |

### TypeScript pitfall: field equality

`switchAuthenticator` currently compares salts via `Number(candidateSalt) === Number(originalSalt)`.
This is not safe for field-sized values in JS (precision). Treat salt comparisons as field
comparisons, not JS number comparisons.

---

## 16) Transaction construction (TypeScript) — end-to-end data flow

This section is the “how a tx gets built” spec for engineers touching the wallet/entrypoint stack.
The authoritative implementation is `src/obsidion/ObsidionAccountEntrypoint.ts`.

### 16.1 Inputs and outputs

- **Inputs**:
  - `ExecutionPayload exec`: `{ calls, authWitnesses, capsules, extraHashedArgs, ... }`
  - `GasSettings gasSettings`
  - `DefaultAccountEntrypointOptions options`:
    `{ txNonce, cancellable, feePaymentMethodOptions, ... }`
- **Output**:
  - `TxExecutionRequest`:
    `{ firstCallArgsHash, origin, functionSelector, txContext, argsOfCalls, authWitnesses, capsules, salt }`

### 16.2 Core construction steps (what we do and why)

1. **Determine validation mode** via authenticator:

   - `validationMode = authenticator.getValidationMode()`
   - `isLazy = validationMode.isLazy`

2. **Encode application calls**:

   - `EncodedAppEntrypointCalls.create(calls, txNonce)` produces the Noir-compatible `AppPayload`
     encoding.
   - `appEncodedCallsHash = appEncodedCalls.hash()` is the signature payload base.

3. **Select entrypoint type**:

   - `isEntrypointWithIntent = authWitnesses.length > 0`
   - `entrypointType = getEntrypointType(isEntrypointWithIntent, isLazy)`

4. **If tx has intents (private authwits)**:

   - Normalize intent hashes to fixed length 4:
     - `intentHashes = authWitnesses.map(w => w.requestHash)` padded with `Fr.ZERO` up to 4.
   - Build entrypoint args hash using ABI `(appPayload, feeMethod, intentHashes, cancellable)`.
   - **Write capsule**:
     - `capsule = [appEncodedCallsHash, ...intentHashes]`
     - this matches the Noir contract’s capsule reader (`compute_intents_hash_from_inner_hash`).
   - Compute **payloadHash** (signature challenge):
     - `payloadHash = poseidon2([appEncodedCallsHash, ...intentHashes], COMBINED_PAYLOAD)`

5. **If tx has no intents**:

   - Build entrypoint args hash using ABI `(appPayload, feeMethod, cancellable)`.
   - `payloadHash = appEncodedCallsHash`.

6. **Build the combined payload auth witness**

   - `combinedPayloadAuthWitness = authenticator.createAuthWit(payloadHash)`
   - The final tx’s `authWitnesses` are:
     - `[..., userProvidedAuthWitnessesForIntents, combinedPayloadAuthWitness]`

7. **Assemble `TxExecutionRequest`**
   - `origin = account.address`
   - `firstCallArgsHash = entrypointHashedArgs.hash`
   - `argsOfCalls = [...appEncodedCalls.hashedArguments, entrypointHashedArgs, ...extraHashedArgs]`
   - `txContext = (chainId, version, gasSettings)`
   - `salt = Fr.random()` (request salt; not deployment salt)

### 16.3 Diagram: tx build pipeline (TS)

```mermaid
sequenceDiagram
participant App as AppOrSDK
participant Account as ObsidionAccount
participant EntrypointTS as ObsidionAccountEntrypoint
participant Auth as Authenticator
participant PXE as PXE

App->>Account: send(exec, options)
Account->>EntrypointTS: createTxExecutionRequest(exec, gasSettings, options)
EntrypointTS->>EntrypointTS: encode AppPayload (calls, txNonce)
EntrypointTS->>EntrypointTS: decide entrypointType (isLazy, hasIntents)
alt hasIntents
  EntrypointTS->>EntrypointTS: pad intentHashes to len=4
  EntrypointTS->>EntrypointTS: push capsule [appHash,intent0..3]
  EntrypointTS->>EntrypointTS: payloadHash = H(appHash,intent0..3)
else noIntents
  EntrypointTS->>EntrypointTS: payloadHash = appHash
end
EntrypointTS->>Auth: createAuthWit(payloadHash)
EntrypointTS->>PXE: submit TxExecutionRequest (includes authWitnesses + capsules)
```

### 16.4 Important invariants (construction-time)

| invariant                                                    | why it matters                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------- |
| `INTENT_HASHES_LEN = 4` padding is deterministic (`0`)       | Noir expects fixed-size array; mismatch breaks verification |
| capsule[0] is `app_hash` and capsule[1..4] are intent hashes | account contract reads indices 1..4 as intents              |
| combined payload witness is appended after intent witnesses  | `authWitnesses.length > 0` is used as “has intents” signal  |

### 16.5 Fee method options: TS `feePaymentMethodOptions` vs Noir `fee_payment_method`

In TS, the encoded entrypoint arg is `feePaymentMethodOptions` from
`DefaultAccountEntrypointOptions`. In Noir, the entrypoint parameter is `fee_payment_method: u8` and
is interpreted by `set_as_fee_payer(...)` using Aztec’s `AccountFeePaymentMethodOptions`.

Practical implication: **the numeric encoding must stay aligned** between TS and Noir. If Aztec’s
fee payment options change upstream, this is a coupling point (see section 11).

---

## 17) Auth witness layout (TypeScript ↔ Noir) — indices and semantics

This section is the “wire format” spec for auth witnesses produced by Obsidion authenticators.

### 17.1 Base witness layout (indices 0..66)

Auth witnesses are a field array. For Obsidion authenticators, we standardize the base portion:

| index | name            | description                  | set in lazy? | set in non-lazy? |
| ----: | --------------- | ---------------------------- | -----------: | ---------------: |
|     0 | authmod_address | authenticator module address |          yes |              yes |
| 1..64 | pubkeys bytes   | signing pubkey bytes (64)    |          yes |       no (zeros) |
|    65 | class_id        | account class id (original)  |          yes |        no (zero) |
|    66 | pubkey_index    | which key slot is active     |    yes (`0`) |      yes (`>=1`) |

The TS source of truth is `src/obsidion/authenticators/ObsidionAuthenticatorBase.ts`.

### 17.2 Signature region (indices 67+)

The signature bytes are authenticator-specific. For ECDSA K256 (`EcdsaKAuthenticator`):

- signature occupies 64 bytes at indices `67..130` (`r || s`).

### 17.3 ValidationMode (why pubkey index exists)

`ValidationMode` (`src/obsidion/authenticators/ValidationMode.ts`) encodes:

- lazy: `pubkeyIndex = 0`, `classId = originalClassId`, pubkeys present in witness
- non-lazy: `pubkeyIndex = queriedIndex (>=1)`, `classId = 0`, pubkeys omitted (read from module
  storage)

---

## 18) Authenticator switching and setup transactions (TypeScript)

This section explains the engineering decisions behind `ObsidionAccount.switchAuthenticator(...)`.

### 18.1 Lazy vs non-lazy decision rule (salt-based)

We treat “original salt” as the account’s anchored identity. Given a candidate authenticator:

- if `candidateSalt == originalSalt`: **lazy mode** (no setup tx)
- else: **non-lazy mode** (may require setup tx)

This is implemented in `src/obsidion/ObsidionAccount.ts`.

### 18.2 What setup means (non-lazy)

Non-lazy mode may require:

- deploying the account instance (if not yet published)
- enabling the authenticator on the account (`enable_authenticator`)
- installing the pubkey on the authenticator module (`install(x,y,index)`)

### 18.3 Diagram: switchAuthenticator control flow

```mermaid
flowchart TD
  start[switchAuthenticator(newAuth)] --> saltCmp{candidateSalt == originalSalt}
  saltCmp -->|yes| lazy[Set ValidationMode.lazy(originalClassId)]
  lazy --> done[No setup tx; update entrypoint/authenticator]

  saltCmp -->|no| nonLazy[Query chain state + module state]
  nonLazy --> needsEnable{needsEnableAuthenticator?}
  nonLazy --> needsInstall{needsInstallPubkey?}
  needsEnable --> setupTx[Create setup payload]
  needsInstall --> setupTx
  setupTx --> send[Send setup tx with fee]
  send --> done
```

### 18.4 Why setup tx is separate (not injected into every tx)

`ObsidionAccountEntrypoint` explicitly does **not** inject deploy/enable/install calls into every
tx; setup is executed as a separate transaction from `switchAuthenticator`.

This reduces accidental coupling between “regular tx execution” and “account control-plane
upgrades”.

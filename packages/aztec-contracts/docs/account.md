## ObsidionAccount (internal documentation)

This document describes how the Obsidion account abstraction works across:

- Noir contracts under `contracts/account/`
- TypeScript account/wallet integration under `src/obsidion/`

This is written for **Aztec core devs** and is intentionally technical.

---

## 1) High-level goals

- **Modular authentication**: validation logic lives in authenticator modules (any signature / auth
  scheme).
- **Privacy by default**: all control-plane state is private. No public deployment required, even
  when adding new authenticators or signing keys.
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

---

## 3) Key concepts

- **Authenticator module**: a contract that implements validation (`validate(...)` /
  `install_and_validate(...)`).
- **Auth witness**: client-provided witness (via oracle) used by the account/module to validate.
- **AppPayload**: call bundle + `tx_nonce` (for cancellation).
- **Authwit intent**:
  - `inner_hash`: consumer-defined intent/action hash.
  - `intent_hash`: `H(msg_sender, chain_id, version, inner_hash)` (siloing).
- **Capsule**: untrusted client-provided data channel; used here for intent hashes.
- **Setup entrypoint**: first transaction for new accounts that initializes the account, enables
  authenticator, and installs the first pubkey.

---

## 4) Modular architecture + modular authentication

This is the core architectural decision: **the account is a small "policy router"** and we push
feature logic into modules rather than hard-coding everything into one monolithic account contract.

This is inspired by the modular smart-account direction in ERC-6900 / ERC-7579. We do **not** claim
ecosystem-standard compatibility; the point is to capture the engineering advantages of modularity
inside the Obsidion/Aztec stack.

### Why modular architecture?

Compared to "put all validation / recovery / session keys / limits in the account contract", modular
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
4. **Pragmatic side effect: contract size + readability**: a monolithic "do everything" account
   tends to hit size/readability limits; modularization keeps the account core understandable.

### What "module" means in Obsidion today (and next)

Right now we effectively have two module categories, with a third planned:

| module type            | today?  | responsibility                                                             | typical interface surface                                                                     |
| ---------------------- | ------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| authenticator          | yes     | validate `outer_hash` for tx authorization                                 | `validate(...)`, `install_and_validate(...)`, plus key lifecycle (e.g. `install`)             |
| recovery               | yes     | recovery flows (MPK+JWT), implemented as an authenticator-style module     | `propose_recovery`, `execute_recovery`, `is_recovery_executable`, plus enable/install actions |
| delegation / execution | planned | allow a third party to execute a pre-authorized "program" for this account | likely "authorize + execute" and revocation/nullification APIs                                |

### Contract-side delegation model (authenticator modules)

The account checks authenticator enabled (`enabled_authenticators` private note) then calls
`Authenticator.validate(outer_hash)`.

For setup entrypoints, the account first enables the authenticator and installs the pubkey, then
calls `Authenticator.install_and_validate(pubkey_x, pubkey_y, outer_hash)`.

### Private-only state model

All control-plane state is private:

| state                    | type                                           | purpose                                       |
| ------------------------ | ---------------------------------------------- | --------------------------------------------- |
| `enabled_authenticators` | `Map<Field, SinglePrivateImmutable<BoolNote>>` | allowlist of installed/enabled authenticators |
| `is_initialized`         | `SinglePrivateImmutable<BoolNote>`             | tracks if account setup has been completed    |
| `intents_hashes`         | `Map<Field, SinglePrivateImmutable<BoolNote>>` | committed authwit intents for verification    |

This design means **no public deployment is ever required**, even when adding new authenticators or
signing keys. The account contract remains private.

### Control-plane APIs

- `enable_authenticator` (private; only self) - enable additional authenticators after setup
- utility reads: `get_authenticator_status`, `get_is_initialized`

**Note**: Disabling authenticators is NOT supported. See
[Section 5: Security Model](#5-security-model-why-disable-is-not-supported).

---

## 5) Security model: why disable is not supported

### The "Devil's Proof" problem

Aztec's private execution cannot securely prove the non-existence of a nullifier. This creates a
fundamental limitation for "disable" features:

1. **Enable is provable**: We can prove a note EXISTS by reading it with `get_note()`. The note
   content and existence is verified in the circuit.
2. **Disable is NOT provable**: We cannot prove a nullifier EXISTS (which would mean the note is
   disabled) because the check is unconstrained.

For `enabled_authenticators`, we want to verify: "Is this authenticator ENABLED?"

The state model would be:

- Enable: Create note with `boolean = true`
- Disable: Nullify that note (emit its nullifier)
- "Enabled" = Note exists AND Nullifier DOESN'T exist

To prove "authenticator is ENABLED", we need:

1. Note exists → ✅ CAN prove (`get_note()`)
2. Nullifier DOESN'T exist → ❌ CANNOT prove (non-membership impossible in private)

A malicious/compromised PXE can simply lie about the nullifier check result. Since nullifier
existence checks are unconstrained oracles, there's no cryptographic proof.

### What we support

```
Obsidion accounts support:
✅ Multiple authenticators and signing keys
✅ Adding new authenticators at any time
❌ Disabling/revoking authenticators (not supported)
```

### Attack surface by key compromise

| Attacker Has             | What They Can Do                                           | Severity    |
| ------------------------ | ---------------------------------------------------------- | ----------- |
| Signing key only         | Sign messages, but can't construct proofs (no note access) | 🟢 Low      |
| Signing key + ivsk       | Sign + find notes, construct proofs, but can't nullify     | 🟡 Medium   |
| Signing key + ivsk + nsk | Full control over account                                  | 🔴 Critical |

**Key insight**: Without `nsk` (nullifier secret key), an attacker cannot spend funds or perform any
action requiring nullification. If a user suspects compromise, they must migrate to a new account.

### User education requirements

Users MUST understand:

1. **Never share ivsk or app-siloed ivsk for account/module contracts** - Treat account ivsk with
   the same care as a seed phrase.
2. **Full account migration on incident** - If signing key or authenticator is compromised, create
   new account → transfer all assets → abandon old account.

For detailed analysis, see `docs/private-state-security-analysis.md`.

---

## 6) Setup entrypoints: first transaction flow

### How setup works

New accounts use **setup entrypoints** for their first transaction. The setup entrypoint:

1. Marks the account as initialized (creates `is_initialized` note)
2. Enables the authenticator (creates `enabled_authenticators` note)
3. Installs the pubkey AND validates signature in one call (`install_and_validate`)
4. Executes the app payload as normal

This approach is:

- **Private**: No public deployment required
- **Efficient**: `install_and_validate` saves one kernel call (~107k gates) vs separate install +
  validate
- **Simple**: No salt backup needed, no lazy mode complexity

### Entrypoint selection

```mermaid
flowchart TD
  start[createTxExecutionRequest] --> isInit{isInitialized?}
  isInit -->|no| setup[isSetup = true]
  isInit -->|yes| normal[isSetup = false]

  setup --> hasIntents1{authWitnesses.length > 0}
  hasIntents1 -->|no| ep1[entrypoint_setup]
  hasIntents1 -->|yes| ep2[entrypoint_setup_with_intent]

  normal --> hasIntents2{authWitnesses.length > 0}
  hasIntents2 -->|no| ep3[entrypoint]
  hasIntents2 -->|yes| ep4[entrypoint_with_intent]
```

### Why this replaced lazy mode

Lazy mode was originally designed for privacy - to avoid publicly deploying the account contract.
The key insight was that with the "nullifiable private immutable" pattern:

- Enable/disable authenticators = create/nullify private notes
- Install/uninstall pubkeys = create/nullify private notes
- **No public states/methods needed at all**

This eliminated the need for public deployment, making lazy mode unnecessary. Setup entrypoints
provide a cleaner, simpler model.

### Initialization status

The account tracks initialization via `is_initialized` (a `SinglePrivateImmutable<BoolNote>`):

- Setup entrypoints assert not initialized, then create the note
- Normal entrypoints implicitly require initialization (via `enabled_authenticators` check)
- The note is created atomically with authenticator enable and pubkey install

### Salt is constant

After removing lazy mode, salt is no longer derived from authenticator + pubkeys. All accounts use a
constant salt (`Fr(1n)`), meaning:

- No salt backup required
- Address is determined solely by secret key, which is only known to user.

---

## 7) Aztec phases (setup vs app) and why we have `execute_after_setup`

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

- "Sender for tags is not set when emitting a private log. Set it by calling
  `set_sender_for_tags(...)`"

### Why `execute_after_setup(...)` exists

`execute_after_setup(...)` (in `main.nr`) runs **after setup ends**, and is the central place we:

- commit **`intents_hash`** (only when tx uses authwits), so a later `verify_private_authwit` can
  validate

It is also where we intentionally place checks/writes that must happen after setup ends:

- `intents_hashes` commitment becomes revertible with app logic (prevents dangling authorization)

### Fee payment method semantics

The fee method decides whether we must treat `call[0]` as a setup call. This is decided in
`set_as_fee_payer(...)` (in `account_actions.nr`).

| fee_payment_method    | Must treat `call[0]` as setup? | Who ends setup?                                           | Notes                                              |
| --------------------- | -----------------------------: | --------------------------------------------------------- | -------------------------------------------------- |
| PREEXISTING_FEE_JUICE |                             no | account (`context.end_setup()` inside `set_as_fee_payer`) | "all calls" path usually safe                      |
| FEE_JUICE_WITH_CLAIM  |                            yes | setup call                                                | setup call expected at `call[0]`                   |
| EXTERNAL              |                            yes | setup call                                                | **`call[0]` must be fee payment call** or tx fails |

### Cancellation (`cancellable`) and tx nullifiers

Both `AppPayload` and `RecoveryPayload` carry `tx_nonce`. If `cancellable = true`, the account
computes:

- `tx_nullifier = H([tx_nonce], GENERATOR_INDEX__TX_NULLIFIER)`

and emits it via `context.push_nullifier(tx_nullifier)`. This enables "cancel by reusing the same
nonce" semantics.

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
  Account->>AfterSetup: commit intents_hash (if with_intent)
  Account->>AppCalls: execute calls[1..N]
else after_setup=false
  Account->>AppCalls: execute calls[0..N]
  Account->>AfterSetup: commit intents_hash (if with_intent)
end
```

---

## 8) Why we have 4 entrypoints (circuit cost rationale)

In zk circuits, large `if/else` chains are expensive because the circuit must account for all
potential branches. So we split the 2×2 matrix into separate entrypoints:

- setup vs normal (is account initialized?)
- with intents vs without intents (are there authwits?)

| Entrypoint                     | Setup? | With intents? | Primary job                                        |
| ------------------------------ | -----: | ------------: | -------------------------------------------------- |
| `entrypoint`                   |     no |            no | standard execution for initialized accounts        |
| `entrypoint_with_intent`       |     no |           yes | standard execution + commit intents_hash           |
| `entrypoint_setup`             |    yes |            no | initialize + enable + install + execute            |
| `entrypoint_setup_with_intent` |    yes |           yes | initialize + enable + install + execute + authwits |

### Benchmark (gate counts)

Measured from e2e tests using `EcdsaK256Module`:

**entrypoint (transfer_private_to_private)**

| Method                            | Gate Count |
| --------------------------------- | ---------: |
| ObsidionAccount:entrypoint        |     85,489 |
| EcdsaK256Module:validate          |     50,054 |
| Token:transfer_private_to_private |     72,778 |
| **TOTAL**                         |    791,482 |

**entrypoint_with_intent (deposit_private)**

| Method                                 | Gate Count |
| -------------------------------------- | ---------: |
| ObsidionAccount:entrypoint_with_intent |     90,368 |
| EcdsaK256Module:validate               |     50,054 |
| ObsidionAccount:verify_private_authwit |      6,419 |
| **TOTAL**                              |  1,031,867 |

**entrypoint_setup (transfer_private_to_private)**

| Method                               | Gate Count |
| ------------------------------------ | ---------: |
| ObsidionAccount:entrypoint_setup     |     95,427 |
| EcdsaK256Module:install_and_validate |     52,852 |
| Token:transfer_private_to_private    |     72,778 |
| **TOTAL**                            |    841,773 |

**entrypoint_setup_with_intent (deposit_private)**

| Method                                       | Gate Count |
| -------------------------------------------- | ---------: |
| ObsidionAccount:entrypoint_setup_with_intent |    107,061 |
| EcdsaK256Module:install_and_validate         |     52,852 |
| ObsidionAccount:verify_private_authwit       |      6,419 |
| **TOTAL**                                    |  1,080,143 |

Observations:

- Setup entrypoints cost ~10k more gates than normal entrypoints (additional initialization logic)
- "With intent" variants cost ~5k more gates than their "no intent" sibling
- `install_and_validate` is only ~2.8k gates more than `validate` (saves ~107k from avoiding
  separate kernel call)

---

## 9) Cheap private authwit via `intents_hashes`

### Single-signature binding

#### Design goal: reduce user signatures

The primary UX goal of this scheme is **"sign once per tx even when authwits are involved."**

Before this design, a user typically had to sign:

- **1×** the main transaction payload hash, **plus**
- **N×** authwit intent hashes (one per authorized action, e.g. token approvals)

With Obsidion's `outer_hash` (called `combined_payloads_and_intents_hash` in `account_actions.nr`),
we reduce that to:

- **1×** signature over `outer_hash = H(app_payload.hash(), intent_hashes[0..3])`

This also has a useful side effect: the single signature now **cryptographically binds** "which
authwits were authorized" to "which app calls are being executed".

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

The key "dangling authorization" hazard is:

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
for contract A cannot be reused by contract B. This is the core "only the intended consumer can
consume this authorization" property.

### Why this is cheap (vs reference account patterns)

In many "reference account" patterns, `verify_private_authwit` repeats expensive cryptography (e.g.
ECDSA verification) inside the view function. In our design, `verify_private_authwit` is mostly:

- fixed-size membership check in a 4-element list
- one private-note existence check

### Scope restriction (intentional)

`verify_private_authwit` is intended to be usable **only within the same tx context**. We do not
support "portable private approvals" usable by third parties after-the-fact (delegation/automation),
because that can leak privacy.

Concretely, `verify_private_authwit` ends with a private note read:

- `storage.intents_hashes.at(intents_hash).get_note()`

If the caller's PXE cannot see that note, the call fails. We treat that as a feature, not a bug: it
prevents third-party, out-of-context "private approvals" that are usually delegation/automation.

### Diagram: authwit flow

```mermaid
sequenceDiagram
participant User
participant Account as ObsidionAccount
participant Consumer as ConsumingContract
participant Capsule as CapsuleData

User->>Account: entrypoint*_with_intent(appPayload,intents)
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

## 10) ABI / layout coupling (Noir ↔ TS)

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
- **Capsule layout**: TS must write the capsule format the account expects (section 9).

### Practical versioning rule

If you change any of the following, you must update and re-verify the TS encoding logic:

- entrypoint parameter order/types (`ObsidionAccountEntrypoint.getEntrypointAbi*`)
- `AppPayload` or `RecoveryPayload` field layout
- witness indices used by authenticators
- capsule layout (`CAPSULE_SLOT` / array shape)

---

## 11) Auth witness layout (TypeScript ↔ Noir) — indices and semantics

### Simplified witness layout

After removing lazy mode, the witness layout is much simpler:

| index | name            | description                  |
| ----: | --------------- | ---------------------------- |
|     0 | authmod_address | authenticator module address |
|     1 | pubkey_index    | which key slot is active     |
|    2+ | signature       | authenticator-specific       |

The TS source of truth is `src/obsidion/authenticators/ObsidionAuthenticatorBase.ts`.

### Signature region (indices 2+)

The signature bytes are authenticator-specific. For ECDSA K256 (`EcdsaKAuthenticator`):

- signature occupies 64 bytes at indices `2..65` (`r || s`).

### Noir deserialization

```noir
// From contracts/libs/authwit/src/lib.nr
pub struct ObsidionAuthWitness {
    pub authmod_address: AztecAddress,
    pub pubkey_index: Field,
}

impl ObsidionAuthWitness {
    pub fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        Self {
            authmod_address: AztecAddress::from_field(witness[AUTHMOD_ADDRESS_INDEX]),
            pubkey_index: witness[PUBKEY_INDEX_INDEX],
        }
    }
}
```

### TypeScript base witness creation

```typescript
// From src/obsidion/authenticators/ObsidionAuthenticatorBase.ts
export const AUTHMOD_ADDRESS_INDEX = 0
export const PUBKEY_INDEX_INDEX = 1
export const SIGNATURE_INDEX = 2

protected async createAuthWitBase(): Promise<Fr[]> {
  const witness: Fr[] = new Array(SIGNATURE_INDEX).fill(Fr.ZERO)
  witness[AUTHMOD_ADDRESS_INDEX] = this.address.toField()
  witness[PUBKEY_INDEX_INDEX] = new Fr(this.pubkeyIndex)
  return witness
}
```

### Pubkey index semantics

| scenario           | `pubkeyIndex` value | meaning                         |
| ------------------ | ------------------: | ------------------------------- |
| setup (first tx)   |                   0 | first key installed at index 0  |
| normal (later txs) |             queried | installed key index from module |

---

## 12) Transaction construction (TypeScript) — end-to-end data flow

This section is the "how a tx gets built" spec for engineers touching the wallet/entrypoint stack.
The authoritative implementation is `src/obsidion/ObsidionAccountEntrypoint.ts`.

### 12.1 Inputs and outputs

- **Inputs**:
  - `ExecutionPayload exec`: `{ calls, authWitnesses, capsules, extraHashedArgs, ... }`
  - `GasSettings gasSettings`
  - `ObsidionEntrypointOptions options`:
    `{ txNonce, cancellable, feePaymentMethodOptions, isSetup, setupParams }`
- **Output**:
  - `TxExecutionRequest`:
    `{ firstCallArgsHash, origin, functionSelector, txContext, argsOfCalls, authWitnesses, capsules, salt }`

### 12.2 Core construction steps (what we do and why)

1. **Determine if setup**:

   - `isSetup` is determined by `ObsidionAccount.getIsInitializedCached()`
   - If not initialized, this is a setup tx

2. **Build setup params** (if setup):

   - `setupParams = { authenticatorAddress, pubkeyX, pubkeyY }`
   - Pubkeys come from `authenticator.getPubkeys()`

3. **Encode application calls**:

   - `EncodedAppEntrypointCalls.create(calls, txNonce)` produces the Noir-compatible `AppPayload`
     encoding.
   - `appEncodedCallsHash = appEncodedCalls.hash()` is the signature payload base.

4. **Select entrypoint type**:

   - `hasIntents = authWitnesses.length > 0`
   - `entrypointType = getEntrypointType(hasIntents, isSetup)`

5. **If tx has intents (private authwits)**:

   - Normalize intent hashes to fixed length 4:
     - `intentHashes = authWitnesses.map(w => w.requestHash)` padded with `Fr.ZERO` up to 4.
   - Build entrypoint args hash using ABI.
   - **Write capsule**:
     - `capsule = [appEncodedCallsHash, ...intentHashes]`
     - this matches the Noir contract's capsule reader.
   - Compute **payloadHash** (signature challenge):
     - `payloadHash = poseidon2([appEncodedCallsHash, ...intentHashes], COMBINED_PAYLOAD)`

6. **If tx has no intents**:

   - Build entrypoint args hash using ABI.
   - `payloadHash = appEncodedCallsHash`.

7. **Build the combined payload auth witness**

   - `combinedPayloadAuthWitness = authenticator.createAuthWit(payloadHash)`
   - The final tx's `authWitnesses` are:
     - `[..., userProvidedAuthWitnessesForIntents, combinedPayloadAuthWitness]`

8. **Assemble `TxExecutionRequest`**
   - `origin = account.address`
   - `firstCallArgsHash = entrypointHashedArgs.hash`
   - `argsOfCalls = [...appEncodedCalls.hashedArguments, entrypointHashedArgs, ...extraHashedArgs]`
   - `txContext = (chainId, version, gasSettings)`
   - `salt = Fr.random()` (request salt; not deployment salt)

### 12.3 Diagram: tx build pipeline (TS)

```mermaid
sequenceDiagram
participant App as AppOrSDK
participant Account as ObsidionAccount
participant EntrypointTS as ObsidionAccountEntrypoint
participant Auth as Authenticator
participant PXE as PXE

App->>Account: send(exec, options)
Account->>Account: isSetup = !getIsInitializedCached()
Account->>EntrypointTS: createTxExecutionRequest(exec, gasSettings, options)
EntrypointTS->>EntrypointTS: encode AppPayload (calls, txNonce)
EntrypointTS->>EntrypointTS: decide entrypointType (isSetup, hasIntents)
alt isSetup
  EntrypointTS->>EntrypointTS: build setupParams (authAddr, pubkeyX, pubkeyY)
end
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

### 12.4 Important invariants (construction-time)

| invariant                                                    | why it matters                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------- |
| `INTENT_HASHES_LEN = 4` padding is deterministic (`0`)       | Noir expects fixed-size array; mismatch breaks verification |
| capsule[0] is `app_hash` and capsule[1..4] are intent hashes | account contract reads indices 1..4 as intents              |
| combined payload witness is appended after intent witnesses  | `authWitnesses.length > 0` is used as "has intents" signal  |
| setup params only included when `isSetup = true`             | entrypoint ABI differs between setup and normal             |

---

## 13) Authenticator switching and setup transactions (TypeScript)

This section explains the engineering decisions behind `ObsidionAccount.switchAuthenticator(...)`.

### 13.1 Decision flow

```mermaid
flowchart TD
  start[switchAuthenticator] --> isInit{isInitializedCached?}
  isInit -->|no| setupMode[pubkeyIndex = 0]
  setupMode --> done[Set authenticator, return]

  isInit -->|yes| queryState[Query authenticator & pubkey state]
  queryState --> needsEnable{needsEnableAuthenticator?}
  queryState --> existingKey{pubkey already installed?}

  needsEnable -->|yes| buildSetup[Build enable_authenticator call]
  existingKey -->|no| buildInstall[Build install call]
  existingKey -->|yes| useExisting[Use existing pubkeyIndex]

  buildSetup --> sendSetupTx[Send setup tx]
  buildInstall --> sendSetupTx
  useExisting --> setPubkeyIndex[Set pubkeyIndex on authenticator]
  sendSetupTx --> setPubkeyIndex
  setPubkeyIndex --> done
```

### 13.2 What happens in each case

**Case 1: Account not initialized (first tx)**

- Set `pubkeyIndex = 0` on authenticator
- Next tx will use `entrypoint_setup` which handles enable + install atomically

**Case 2: Account initialized, switching to new authenticator**

- Query `get_authenticator_status(newAuth)` → if DISABLED, need to enable
- Query `get_pubkey_index(account, pubkeyX, pubkeyY)` → if not found, need to install
- If either needed, send setup tx with `enable_authenticator` and/or `install` calls
- Set `pubkeyIndex` on authenticator from query result or new index

**Case 3: Account initialized, same authenticator (just re-querying)**

- Query for pubkey index
- Set `pubkeyIndex` on authenticator

### 13.3 Why setup tx is separate (not injected into every tx)

`ObsidionAccountEntrypoint` explicitly does **not** inject enable/install calls into every tx; setup
is executed as a separate transaction from `switchAuthenticator`.

This reduces accidental coupling between "regular tx execution" and "account control-plane
upgrades".

---

## 14) Recovery (MPK + JWT)

The account supports recovery via recovery modules installed/enabled as authenticators. Today's
implementation is MPK+JWT recovery with entrypoints:

- `entrypoint_propose_recovery`
- `entrypoint_execute_recovery`

See `test/recovery/recovery.test.ts` for the spec-by-example flow (install → propose → execute).

### Recovery sequencing (payload-level)

Recovery uses `RecoveryPayload` (similar structure to `AppPayload`) and follows the same "optional
setup call at index 0" pattern:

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

- Recovery modules are "just another authenticator" from the account's perspective.
- The account keeps a private allowlist of enabled authenticators (`enabled_authenticators`).

### Why recovery entrypoints require initialization

Recovery entrypoints check `is_initialized.get_note()` because:

- Recovery only makes sense for accounts that have been set up
- The account must have at least one authenticator enabled to recover from

---

## 15) Spec-by-example (tests are the executable documentation)

This repo already encodes most invariants and edge cases as e2e tests; treat them as the "ground
truth" spec.

### Account tests

- `test/account/account.test.ts`
  - setup entrypoint flow (first tx initializes account)
  - normal entrypoint flow (subsequent txs)
  - authwit support (entrypoint_with_intent variants)
  - authenticator switching
  - multiple signing keys

### Recovery tests

- `test/recovery/recovery.test.ts`
  - install recovery note / setup payload
  - propose recovery (JWT + MPK preimage)
  - execute recovery (enable + install new auth/key)

---

## 16) Gotchas / invariants checklist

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

### Key management

- First key is always installed at index 0 via setup entrypoint.
- Additional keys use incrementing indices queried via `get_latest_pubkey_index`.
- **Disabling/uninstalling keys is NOT supported** (see Section 5).

### Salt

- Salt is a constant `Fr(1n)` - no backup required.
- Address is determined by `f(secretKey, salt=1, classId)`.

### Initialization

- Setup entrypoints can only be called once (second call fails due to nullifier collision).
- Normal entrypoints require account to be initialized (checked via `enabled_authenticators`).

### TypeScript pitfall: isInitialized caching

`ObsidionAccount.getIsInitializedCached()` caches the initialization status to avoid repeated
queries. After successful setup tx, update the cache to `true`.

---

## 17) References

- [Aztec Documentation](https://docs.aztec.network/)
- `docs/nuke-lazy.md` - Lazy mode removal rationale
- `docs/abandon-disable.md` - Disable feature removal rationale
- `docs/private-state-security-analysis.md` - Detailed security analysis

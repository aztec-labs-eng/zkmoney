## ObsidionAccount — “private control-plane” refactor proposal

This document proposes a refactor to keep more of the ObsidionAccount “control-plane” (authenticator
enable/disable, lazy-mode kill-switch, key revocation) **in private state**, so that the account can
remain private for longer and avoid forcing a public deployment just to use public state/public
methods.

Audience: **Aztec core devs / Obsidion account maintainers**.

---

## Background: what forces public deployment today?

In Aztec, **enqueued public calls** and **public state** require the contract instance to be
publicly deployed. Today, Obsidion’s control-plane has two public dependencies that “drag” the
account (and some module checks) into a public deployment requirement:

- **Account-side disable gate**: `disabled_authenticators` is `PublicMutable<bool>`, and non-lazy
  execution enforces “not disabled” via `_assert_authenticator_enabled(...)` (a public function
  reading public state) enqueued from private execution.
- **Module-side key nullification**: `EcdsaK256Module.assert_pubkey_not_nullified(id)` is a public
  function reading `id_to_nullified_public_keys: PublicMutable<bool>`. Because public state is
  restricted during setup, Obsidion currently centralizes the check in
  `ObsidionAccount.execute_after_setup(...)` (after setup ends) via a public enqueue.

Clarification: `assert_pubkey_not_nullified` does **not** require the _account_ to be publicly
deployed — only the **authenticator module** needs to be publicly deployed (and we already deploy
auth modules publicly). The part that forces **account public deployment** today is the account-side
public disable gate (`disabled_authenticators` + `_assert_authenticator_enabled`).

---

## Goal

Make the account’s control-plane **private-first**:

- keep the account private even when operating in “non-lazy” validation mode
- remove (or greatly reduce) dependence on enqueued public calls in `execute_after_setup(...)`
- preserve the “disable lazy mode” capability, but do it without a public-state dependency

---

## Proposal (high level)

## v1 scope (what we will change first)

This proposal is intentionally staged.

- **v1 module scope**: only update `EcdsaK256Module` (ECDSA K256). Other authenticators (e.g.
  WebAuthn, recovery) are explicitly deferred until after tests/benchmarks validate the design.
- **v1 account scope**: refactor ObsidionAccount control-plane + lazy-mode kill switch.

### A) Replace public disable gating with private-note-based gating

Instead of:

- `disabled_authenticators: PublicMutable<bool>` (account)
- `_assert_authenticator_enabled(...)` enqueued public check

We make “authenticator allowed?” a **pure private proof**.

1. **Nullify the allowlist note (preferred)**:

   - keep `enabled_authenticators` as the authoritative allowlist
   - “disable” = destroy/nullify the `enabled_authenticators[authenticator_id]` note
   - validation fails naturally when `get_note()` cannot retrieve an unspent enabled note

This proposal explicitly **nukes** `disabled_authenticators` (no replacement “private disable
note”). Revocation is enforced entirely by the absence of the `enabled_authenticators` note.

### B) Move key-revocation checks into private logic (module-side)

Today’s key nullification is public because it was used as the “globally visible kill-switch”. If we
move revocation to private notes, then `validate(...)` / `validate_lazy(...)` can enforce revocation
directly (in setup), without needing `execute_after_setup(...)`.

Important nuance:

- For **installed keys** (indices `>= 1`), private-note-based revocation is easy because
  `install(...)` already creates per-account state that can be read/checked in private.
- For the **lazy key slot** (index `0`), revocation is tricky if you rely on “note existence”
  because `SinglePrivateImmutable.get_note()` **fails if uninitialized** and also fails if
  nullified. There is no constrained `is_initialized()` (it exists only in utility/unconstrained
  context).

This motivates a separate lazy-mode control-plane mechanism (next section).

### C) Introduce a private lazy-mode enable flag on the account

Add an account-side private note:

- `lazy_mode_enabled: SinglePrivateImmutable<BoolNote, Context>`

Lazy entrypoints must prove it exists (and equals `true`). Disabling lazy mode is done by nullifying
this note, which makes future lazy entrypoints unprovable.

Because `SinglePrivateImmutable.is_initialized()` is **unconstrained only**, the recommended pattern
is a **user-provided “init flag”**:

- if `init_lazy = true`: initialize `lazy_mode_enabled` (this must only succeed once)
- else: read `lazy_mode_enabled.get_note()` and require it exists/true

Operationally, the wallet can treat “init lazy mode” as a one-time step (either explicit, or by
trying `init_lazy=true` first and falling back to `false` on failure).

---

## Concrete storage / API changes (v1, explicit rename/remove list)

This section pins the intended refactor to an explicit “rename/remove” list to avoid ambiguity.

### Account contract (`ObsidionAccount`)

- **Add**:
  - `lazy_mode_enabled: SinglePrivateImmutable<BoolNote, Context>`
- **Rename / simplify storage key**:
  - `enabled_authenticators` → `index_to_enabled_authenticators`
  - **Key change**: current key is `hash(account, authenticator)`, but `account` is always
    `self.address`. After refactor, use `authenticator.to_field()` directly as the key (no hash
    needed for private state).
  - Remove `get_authenticator_id()` helper function
  - Remove `AUTHENTICATOR_ID_DOMAIN_SEPARATOR` constant
- **Remove**:
  - `disabled_authenticators` (nuked; no replacement)
  - `disable_authenticator(authenticator: AztecAddress)` (public method; nuked)
  - `reenable_authenticator(authenticator_id: Field)` (public method; nuked)
  - `_assert_authenticator_enabled(id: Field)` (public internal; nuked)
  - `is_authenticator_disabled(authenticator: AztecAddress)` (public view; nuked)
- **Add new methods**:
  - `disable_authenticator(authenticator: AztecAddress)` — private method that nullifies the
    `enabled_authenticators` note (uses `destroy_note_unsafe` pattern)
  - `disable_lazy_mode()` — private method that nullifies the `lazy_mode_enabled` note
  - `is_lazy_mode_disabled()` — unconstrained utility method
- **Update `is_authenticator_valid`** (unconstrained):
  - currently returns `is_enabled & !is_disabled`
  - after refactor: returns `is_enabled` only (no disabled flag)

### ECDSA K256 authenticator (`EcdsaK256Module`)

- **Rename**:
  - `id_to_public_keys` → `index_to_public_keys`
- **Remove**:
  - `id_to_nullified_public_keys` (nuked; no replacement)
  - public methods (nuked):
    - `is_nullified`
    - `_nullify_public_key`
    - `assert_pubkey_not_nullified`

Note: This implies "revocation" becomes a purely private control-plane story (e.g. nullify/destroy
the relevant private note), rather than a public mutable flag.

### Authenticator Interface (`contracts/authenticators/interface/src/main.nr`)

- **Remove**:
  - `assert_pubkey_not_nullified(id: Field)` from the interface stub

The interface is used for cross-contract calls; removing this method from the interface breaks the
`Authenticator::at(...).assert_pubkey_not_nullified(...)` call pattern used in
`execute_after_setup`.

### Other authenticator modules (DEFERRED to post-v1)

These modules have similar patterns but are explicitly **out of scope for v1**:

- **`WebauthnModule`**: has `id_to_nullified_public_keys`, `assert_pubkey_not_nullified`,
  `_nullify_public_key`, `_is_pubkey_not_nullified`, `is_nullified`
- **`DevModule`**: has the same public methods (though they're no-ops for testing)
- **`MpkJwtRecoveryModule`**: has `id_to_nullified_recovery_notes`, `_nullify_recovery`,
  `_assert_recovery_note_not_nullified`, `is_nullified`. Note: recovery uses public state for
  **time-based validity** (`id_to_recovery_validity_info: PublicMutable<ProposedRecovery>`) which is
  necessary for propose/execute delay semantics—this is a different concern from key nullification.

After v1 lands and tests pass, apply the same pattern to these modules.

## Why this is attractive

- **Privacy**:
  - avoids forcing a public deployment for routine control-plane checks
  - removes an obvious public onchain “disable registry” for the account
- **Cheaper circuits / simpler phase model** (potentially):
  - removes `execute_after_setup(...)` public enqueues used solely for control-plane checks
  - allows checks to happen in the natural place: module validation (`validate*`)
- **Cleaner mental model**:
  - “authorization and policy are proven privately” becomes the default story
  - public execution is used only when the app logic itself needs public execution
- **No “public inclusion horizon” UX hazards**:
  - avoids delay-window issues (and reduces reliance on time-based public-state semantics)

---

## Downsides / tradeoffs (must be explicit)

- **Irreversibility**:
  - nullifying a `SinglePrivateImmutable` (or nullifying the “enabled” note) means you cannot simply
    “reenable” the same slot again.
  - In this refactor, we accept this: **authenticator re-enable is not supported**.
- **Wallet complexity**:
  - lazy mode becomes “opt-in on first lazy tx” (or requires a one-time init tx).
  - a bad `init_lazy` choice causes a revert (expected but needs UX handling).
- **Observability**:
  - removing public disable flags reduces third-party ability to query “is authenticator disabled?”
    via simple public reads.
- **Proving cost**:
  - you trade a public read/enqueue for a private note read (and potentially extra private state
    plumbing). This may slightly increase proving time depending on the exact primitive used.
- **Cross-language coupling**:
  - any change to entrypoint arguments (e.g. `init_lazy`) is ABI/layout coupling work: Noir ↔ TS
    must be updated together.

---

## Concrete step-by-step tasks (implementation plan)

This is written as a “worklist” so the refactor can be executed incrementally.

### Phase 0 — design finalization

- Disable model is fixed: **A1 (disable by nullifying the `enabled_authenticators` note)**.
- Authenticator “re-enable” is **not supported** (intentional tradeoff).
- Wallet learns lazy init status via an **account utility (unconstrained) helper**, rather than
  guessing:
  - add an unconstrained method (utility) like `is_lazy_mode_disabled()` returning `bool`
  - implement it using the same pattern as existing utility reads (e.g. `is_authenticator_enabled`)
    and/or by checking whether `lazy_mode_enabled` is initialized (nullifier-exists style)

### Phase 1 — account contract (`contracts/account/src/main.nr`)

- **Add storage**
  - add `lazy_mode_enabled: SinglePrivateImmutable<BoolNote, Context>` (or equivalent private note)
- **Add control-plane methods**
  - `init_lazy_mode()` (optional helper) or add an `init_lazy: bool` flag to lazy entrypoints
  - `disable_lazy_mode()` (private; nullifies/destroys the note using `destroy_note_unsafe`)
  - `disable_authenticator(authenticator)` (private; nullifies the enabled note)
  - `is_lazy_mode_disabled()` (utility/unconstrained; returns `bool`)
- **Update lazy entrypoints**
  - in `entrypoint_lazy` and `entrypoint_with_intent_lazy`:
    - if `init_lazy`: initialize the note
    - else: require `lazy_mode_enabled.get_note().boolean == true`
- **Simplify `execute_after_setup(...)`**
  - **REMOVE**: `Authenticator::at(...).assert_pubkey_not_nullified(id).enqueue_incognito(context)`
    - this line currently forces module public deployment; the new model does revocation in private
  - **REMOVE**: `ObsidionAccount::at(...)._ assert_authenticator_enabled(id).enqueue(context)`
    - this line is already gated by `!is_lazy_validation`; remove entirely
  - **KEEP**: `intents_hash` commitment logic (unchanged)
  - **NET RESULT**: `execute_after_setup` no longer enqueues any public calls for control-plane
    checks; it only commits `intents_hash` when with_authwit=true
- **Remove public disable gating**
  - remove `disabled_authenticators: PublicMutable<bool>` (storage)
  - remove `disable_authenticator(...)` (public method)
  - remove `reenable_authenticator(...)` (public method)
  - remove `_assert_authenticator_enabled(...)` (public internal)
  - remove `is_authenticator_disabled(...)` (public view)
- **Update non-lazy validity checks**
  - `is_valid_impl` stays as `enabled_authenticators.get_note()` — "disable" = note no longer exists
- **Update `is_authenticator_valid` (unconstrained)**
  - current: `is_enabled & !is_disabled`
  - after: `is_enabled` only (no disabled flag to check)

### Phase 2 — authenticator modules (e.g. `contracts/authenticators/ecdsa-k256/src/main.nr`)

- **v1 scope: update only `EcdsaK256Module`**
  - other authenticator modules are deferred until after tests validate the new model
- **Remove public nullification state**
  - remove `id_to_nullified_public_keys: Map<Field, PublicMutable<bool>>` storage
  - remove `assert_pubkey_not_nullified(id)` public method
  - remove `_nullify_public_key(id)` public internal method
  - remove `is_nullified(id)` public view method
- **Update `uninstall(pubkey_index)` flow**
  - current: calls `EcdsaK256Module::at(...)._ nullify_public_key(id).enqueue(context)` (public)
  - after: use `destroy_note_unsafe(...)` to nullify the private `index_to_public_keys` note
    directly
  - this removes the need for any public enqueue in uninstall
- **`validate(...)` / `validate_lazy(...)` — revocation semantics**
  - for `validate(...)` (non-lazy, indices >= 1):
    - current: reads `id_to_public_keys.at(id).at(sender).get_note()` — already fails if nullified
    - after: unchanged (private note read still fails if destroyed)
  - for `validate_lazy(...)`:
    - current: uses witness-provided pubkey (no on-chain read)
    - after: lazy revocation enforced by `ObsidionAccount.lazy_mode_enabled` (not module-side)
- **Index 0 (lazy) behavior**
  - module no longer needs to carry the "lazy disable" kill-switch; it is enforced by
    `ObsidionAccount.lazy_mode_enabled`
  - the `LAZY_VALIDATION_PUBKEY_INDEX` constant remains (0 is reserved for lazy witness pubkeys)

### Phase 2.1 — Authenticator Interface update

- **File**: `contracts/authenticators/interface/src/main.nr`
- **Remove**: `fn assert_pubkey_not_nullified(id: Field) {}` from the interface stub
- This is the authoritative interface that `Authenticator::at(...)` calls use; removing it breaks
  the `execute_after_setup` enqueue (which we want)

### Phase 3 — TypeScript plumbing (`src/obsidion/*`)

- **Entrypoint ABI updates** (if adding `init_lazy` to entrypoint args)
  - update `ObsidionAccountEntrypoint.getEntrypointAbi(...)` for lazy entrypoints:
    - add `INIT_LAZY_PARAM` to parameter list
  - update `ObsidionAccountEntrypoint.getEntrypointWithIntentAbi(...)` for lazy+intent entrypoints
  - update `createTxExecutionRequest(...)` argument encoding
- **`ObsidionAccount.ts` changes**
  - **`isAuthenticatorValid(...)`**: currently calls `is_authenticator_valid` which reads both
    enabled and disabled state. After refactor, simplify to `is_authenticator_enabled` only.
  - **`switchAuthenticator(...)`**: no structural change needed (it already queries
    `isAuthenticatorValid`); just update the underlying contract method if names change
  - **`getReenableAuthenticatorCall(...)`**: **REMOVE** (reenable not supported)
- **`ValidationMode.ts`**
  - no structural change needed; `isLazy` flag remains
  - document that lazy mode requires `init_lazy=true` on first use
- **Wallet-side behavior**
  - implement an "init lazy mode once" strategy:
    - option A: local cache (per account) tracking if lazy mode initialized
    - option B: always send `init_lazy=true` on first lazy tx, handle failure gracefully
    - option C: add TS helper to query `is_lazy_mode_disabled()` before building tx
  - document the operational UX: first lazy tx may need `init_lazy=true`
- **Authenticator services** (`EcdsaKAuthenticatorService`, etc.)
  - if public methods like `getPubkeyNullified` exist, remove them
  - `getLatestPubkeyIndex`, `getPubkeyIndex` — unchanged (unconstrained utilities)

### Phase 4 — tests and benchmarks

- **Update e2e tests**:
  - `test/account/lazy.test.ts`:
    - first lazy tx must init (pass `init_lazy=true`)
    - subsequent lazy txs must not init (pass `init_lazy=false`)
    - test "disable lazy mode" flow: call `disable_lazy_mode()`, verify subsequent lazy tx fails
  - `test/account/non-lazy.test.ts`:
    - update "disable authenticator" test to use `disable_authenticator(...)` instead of public
      `disable_authenticator(...)`
    - **REMOVE** reenable tests (reenable not supported)
    - verify that uninstall now works without public enqueue
  - `test/account/uninstall.test.ts` (if exists):
    - verify uninstall flow uses private nullification, not public state
- **Recovery tests** (`test/recovery/recovery.test.ts`):
  - recovery module is NOT touched in v1, so existing tests should pass
  - verify recovery still works when account operates in private control-plane mode
- **Benchmark re-run** (`docs/benchmark.md`):
  - expect reduced gate count if `execute_after_setup` no longer enqueues public calls
  - document new gate counts for the 4 entrypoints

### Phase 5 — documentation updates

- Update `docs/account.md`:
  - state model section: explain private control-plane and the new lazy disable mechanism
  - clarify that “disable lazy mode” no longer depends on module public mutable nullification

---

---

## Implementation notes

### Note nullification pattern (`destroy_note_unsafe`)

To nullify a `SinglePrivateImmutable` or `PrivateImmutable` note, use the `destroy_note_unsafe`
pattern (similar to `send-to-email`'s claim flow):

```noir
use dep::aztec::note::note_getter::get_note;
use dep::aztec::note::lifecycle::destroy_note_unsafe;

fn disable_authenticator(authenticator: AztecAddress) {
    let id = get_authenticator_id(self.address, authenticator);
    let storage_slot = self.storage.enabled_authenticators.at(id).get_storage_slot();

    let (retrieved_note, note_hash_for_read_request): (RetrievedNote<BoolNote>, NoteHashRead)
        = get_note(self.context, Option::none(), storage_slot);

    // Nullify the note (emits a nullifier)
    destroy_note_unsafe(self.context, retrieved_note, note_hash_for_read_request);
}
```

After nullification, subsequent `get_note()` calls on that slot will fail (note not found).

### `Owned` state var pattern (already in use)

`EcdsaK256Module` already uses `Owned` for account-scoped storage:

```noir
id_to_public_keys: Map<Field, Owned<PrivateImmutable<EcdsaPublicKeyNote, Context>, Context>, Context>
```

This means the storage is effectively a two-level mapping: `id → owner → note`. The `Owned` wrapper
provides the per-account dimension automatically.

### Why we can drop the hashed ID scheme

**Current scheme:**

```noir
fn get_signing_pubkey_id(this: AztecAddress, account: AztecAddress, pubkey_index: Field) -> Field {
    poseidon2_hash_with_separator([this.to_field(), account.to_field(), pubkey_index], SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR)
}
// Access: storage.id_to_public_keys.at(id).at(account).get_note()
```

The hashed ID was designed for:

1. **Privacy obfuscation** in public state — but after refactor, this state is private
2. **Cheaper single-level mapping** — but `Owned` already provides nested structure efficiently
3. **Rotation support** — index dimension is preserved

**After refactor:**

```noir
// No more get_signing_pubkey_id function needed!
// Access: storage.index_to_public_keys.at(pubkey_index).at(account).get_note()
```

Account isolation is provided by `Owned.at(account)`. Module isolation is implicit (each contract
has its own storage). So `pubkey_index` alone is sufficient as the mapping key.

**Impact:**

- Remove `get_signing_pubkey_id()` helper functions from modules
- Remove `SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR` constant from `contracts/libs/constants/`
- Remove `get_authenticator_id()` helper function from account
- Remove `AUTHENTICATOR_ID_DOMAIN_SEPARATOR` constant from account
- **Witness layout**: check if `ObsidionAuthWitness.get_signing_pubkey_id()` is used — if so, update
  to return `pubkey_index` directly instead of the hashed ID
- **TypeScript side**:
  - remove any code computing `signing_pubkey_id` or `authenticator_id` via poseidon hash
  - `ObsidionAccount.ts`: `getReenableAuthenticatorCall` currently computes `id` via
    `poseidon2HashWithSeparator([account, authenticator], 0)` — remove this method entirely
  - update any TS helpers that compute these IDs

---

## Open questions (to resolve before coding)

- For `uninstall(pubkey_index)`, should we allow uninstalling index 0 (lazy key) after lazy mode is
  disabled? Or is that redundant since lazy mode disabled = lazy validation blocked anyway?
- Naming: rename `enabled_authenticators` → `index_to_enabled_authenticators` implies integer index,
  but we're using `authenticator.to_field()` as key. Consider `authenticator_to_enabled` or just
  keep `enabled_authenticators` and only change the key derivation?

---

## Files touched (v1 summary)

### Noir contracts

| File                                              | Changes                                                                                                                                                                                      |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts/account/src/main.nr`                   | Add `lazy_mode_enabled` storage, add/remove methods, simplify `execute_after_setup`, remove public disable gating, remove `get_authenticator_id`, remove `AUTHENTICATOR_ID_DOMAIN_SEPARATOR` |
| `contracts/authenticators/ecdsa-k256/src/main.nr` | Remove public nullification, update uninstall, remove `get_signing_pubkey_id`                                                                                                                |
| `contracts/authenticators/interface/src/main.nr`  | Remove `assert_pubkey_not_nullified` from interface                                                                                                                                          |
| `contracts/libs/authwit/src/lib.nr`               | Remove `get_signing_pubkey_id()` method from `ObsidionAuthWitness` (no longer needed since `execute_after_setup` won't call it)                                                              |
| `contracts/libs/constants/src/lib.nr`             | Remove `SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR`                                                                                                                                                  |

### TypeScript

| File                                                 | Changes                                                              |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| `src/obsidion/ObsidionAccountEntrypoint.ts`          | Add `init_lazy` param to lazy ABIs                                   |
| `src/obsidion/ObsidionAccount.ts`                    | Update `isAuthenticatorValid`, remove `getReenableAuthenticatorCall` |
| `src/obsidion/authenticators/EcdsaKAuthenticator.ts` | Update if it references signing_pubkey_id                            |

### Tests

| File                            | Changes                                                   |
| ------------------------------- | --------------------------------------------------------- |
| `test/account/lazy.test.ts`     | Add init_lazy tests, disable lazy mode test               |
| `test/account/non-lazy.test.ts` | Update disable authenticator tests, remove reenable tests |

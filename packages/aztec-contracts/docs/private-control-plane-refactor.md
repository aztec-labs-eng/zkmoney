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
  - add an unconstrained method (utility) like `is_lazy_mode_enabled()` returning `bool`
  - implement it using the same pattern as existing utility reads (e.g. `is_authenticator_enabled`)
    and/or by checking whether `lazy_mode_enabled` is initialized (nullifier-exists style)

### Phase 1 — account contract (`contracts/account/src/main.nr`)

- **Add storage**
  - add `lazy_mode_enabled: SinglePrivateImmutable<BoolNote, Context>` (or equivalent private note)
- **Add control-plane methods**
  - `init_lazy_mode()` (optional helper) or add an `init_lazy: bool` flag to lazy entrypoints
  - `disable_lazy_mode()` (private; nullifies/destroys the note)
- **Update lazy entrypoints**
  - in `entrypoint_lazy` and `entrypoint_with_intent_lazy`:
    - if `init_lazy`: initialize the note
    - else: require `lazy_mode_enabled.get_note().boolean == true`
- **Remove public disable gating**
  - remove `_assert_authenticator_enabled(...)` enqueue usage from `execute_after_setup(...)`
  - remove `disabled_authenticators: PublicMutable<bool>` (no replacement)
- **Update non-lazy validity checks**
  - if using “nullify enabled note” model:
    - `is_valid_impl` stays as `enabled_authenticators.get_note()` and “disable” is simply removing
      that note

### Phase 2 — authenticator modules (e.g. `contracts/authenticators/ecdsa-k256/src/main.nr`)

- **Move revocation checks into private validation**
  - define a private-note-based revocation state for installed keys (`pubkey_index >= 1`)
  - ensure `validate(...)` checks revocation in private (no public read)
- **Re-evaluate index 0 behavior**
  - if lazy-mode disabling is moved to the account via `lazy_mode_enabled`, the module no longer
    needs the public mutable “nullified index 0” mechanism for disabling lazy mode.

### Phase 3 — TypeScript plumbing (`src/obsidion/*`)

- **Entrypoint ABI updates**
  - if you add `init_lazy` to entrypoint args, update:
    - `ObsidionAccountEntrypoint.getEntrypointAbi*`
    - `createTxExecutionRequest(...)` argument encoding
- **Wallet-side behavior**
  - implement an “init lazy mode once” strategy:
    - local cache (per account) or retry strategy
  - document the operational UX: first lazy tx may need `init_lazy=true`

### Phase 4 — tests and benchmarks

- Update e2e tests:
  - `test/account/lazy.test.ts`: first lazy tx must init, subsequent lazy tx must not
  - `test/account/non-lazy.test.ts`: disable authenticator semantics under new model
- Update recovery tests if recovery relies on disable/enable semantics.
- Re-run benchmarks (`docs/benchmark.md`) if circuit structure changed (especially if
  `execute_after_setup(...)` loses public enqueues).

### Phase 5 — documentation updates

- Update `docs/account.md`:
  - state model section: explain private control-plane and the new lazy disable mechanism
  - clarify that “disable lazy mode” no longer depends on module public mutable nullification

---

## Open questions (to resolve before coding)

- Is “init flag” acceptable UX-wise for first lazy tx, or do we want an explicit init tx?
  - explicit init tx is simpler, but undermines the “no extra tx” onboarding story

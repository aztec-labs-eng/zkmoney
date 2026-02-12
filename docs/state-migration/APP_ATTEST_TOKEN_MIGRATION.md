# App Attest–Gated Token Migration

> **Scope**: token migration for **USDC on L1 → AztecUSDC on Aztec L2** when the rollup is
> redeployed.

---

## Overview

This design lets users **claim their balance on the new rollup directly**, without exiting to L1
first and without relying on a backend ledger as the balance authority.

Key properties:

- **Privacy-preserving**: balance accounting happens **locally** on the user's device. No backend
  learns individual balances during the migration flow.
- **User-triggered**: user calls a private `migrate()` method on the new L2 token bridge. This can
  be **prepended to the user's very first on-chain token operation** on the new rollup (e.g., first
  transfer or deposit claim), so no separate "Migrate" action is needed from the user's perspective.
- **No old state proofs**: the contract does _not_ verify anything against old rollup state trees.
  Trust is placed in **App Attest** (verified directly via P-256 + P-384 signatures) to vouch for
  the user's local balance DB.
- **Dual-gated withdrawals (normal operation)**: L1 withdrawals are expected to require **both**
  a valid Aztec outbox message **and** an App Attest + local-ledger authorization that the L1 portal
  can verify. This doc focuses on migration, but the migration safety story depends on this normal
  withdrawal model.
- **Single L1 portal**: portal repoints to new rollup after a short lockdown for reconfiguration.

---

## How it fits relative to A and C

|                                 | A (trust-minimized)                 | **App Attest-gated**                          | C (centralized)               |
| ------------------------------- | ----------------------------------- | --------------------------------------------- | ----------------------------- |
| **User action**                 | "Migrate" (L1 exit)                 | None visible (bundled with first tx)          | None                          |
| **Balance authority**           | L2 proof + backend gate             | Local App Attest                              | Backend ledger                |
| **Privacy**                     | Backend learns balances             | Preserved (user-triggered)                    | Backend learns balances       |
| **Old rollup must stay alive?** | Yes (user needs blocks for exit tx) | No                                            | No                            |
| **Soundness-bug resistance**    | High (L1 exit gated by backend)     | High (non-attested notes ignored by local DB) | High (backend sole authority) |
| **L1 portal model**             | Two portals (old+new)               | Single portal, short lockdown                 | Single portal, lockdown       |

---

## Design principles

### Local App Attest accounting

Unlike the backend-verified model in [`APP_ATTEST_TOKEN.md`](./APP_ATTEST_TOKEN.md), this design
moves accounting to the **user's device**:

- The app maintains a **local balance DB** tracking amounts the user legitimately holds.
- On every L2 token operation (mint, transfer, receive), the local DB is updated.
- **App Attest guarantees**: the local DB on a genuine, uncompromised device reflects only
  legitimate operations — no minting out of thin air, no double-spend records, no fabricated balance
  entries.
- Any deviation between the local DB and on-chain notes (e.g., from soundness bugs the user didn't
  trigger) is NOT app-attested and therefore cannot be migrated.

> The exact spec for local accounting is TBD. For the purpose of this doc, assume the local DB is a
> faithful record of the user's legitimate token history, enforced by App Attest.

### No old state proofs

The `migrate()` method does **not** verify anything against old rollup state trees (no note-hash
membership proofs, no nullifier non-membership proofs). Instead:

- The user's local DB is the source of truth for "what I had on the old rollup."
- App Attest vouches for the integrity of this local DB.
- This removes the need for old-rollup tree data availability post-abandonment and avoids expensive
  on-chain storage proof verification.

---

## Security modes and what we trust (withdraw vs migrate)

This document is primarily about **migration**. However, migration safety claims depend on what
**withdrawals** do in normal operation.

### Goal (what “theft” means)

For an L1-collateralized token, the catastrophic event is **L1 collateral leaving the portal
illegitimately** (i.e. a successful L2→L1 withdrawal that the L1 portal honors).

### L1 outflow gate (mechanism-only)

| Mode / operation | Requires Aztec outbox proof on L1? | Requires App Attest + local-ledger auth? | Notes |
| --- | --- | --- | --- |
| **Withdraw (normal)** | Yes | Yes | “Dual gate”: attacker must defeat **Aztec + App Attest** to steal. |
| **Withdraw (emergency / incident)** | Yes | Yes | Same dual gate; typically add caps/rate limits/delays operationally. |
| **Migration (`migrate()` on new rollup)** | N/A | Yes | `migrate()` is **L2-only** (no L1 outflow); it re-issues L2 balance. |

### “What must break to steal L1 USDC?” (capability-only)

| Attacker capability (alone) | Can steal L1 USDC? | Why |
| --- | --- | --- |
| **Bypass App Attest** (but Aztec outbox validity holds) | No | L1 portal still requires a valid outbox withdrawal message. |
| **Break Aztec soundness** (but App Attest/local-ledger gate holds) | No | L1 portal still requires App Attest authorization. |
| **Bypass App Attest AND break Aztec** | Yes | Dual gate collapses. |

**Migration-specific note**: bypassing App Attest during migration can inflate L2 balance on the new
rollup, but it is still **not sufficient to steal L1 collateral** unless the attacker can also
pass the **normal withdrawal gate** on the new rollup (dual gate).

### L1 withdrawal model (normal operation)

In normal operation, a withdrawal should be treated as **two independent checks**:

1. **Aztec-state check (outbox inclusion)**: the portal only releases USDC if there is a valid
   L2→L1 outbox message (standard bridge pattern).
2. **App Attest + local-ledger check**: the portal only releases USDC if the withdrawal is
   authorized by an App Attest assertion over the user’s **authoritative, L1-final** local ledger
   (see reorg/finality discussion in [`APP_ATTEST_TOKEN_MIGRATION_REORG.md`](./APP_ATTEST_TOKEN_MIGRATION_REORG.md)).

This “dual gate” is the intended answer to: “to steal, you must break **both** App Attest and
Aztec.”

> Practical note: the current `ObsidionTokenPortal` contract already enforces the **outbox**
> condition (message consumption). The App Attest/local-ledger authorization check is a **spec
> requirement** for the normal withdrawal path and must be implemented in a way that the L1 portal
> can verify (without relying on Aztec soundness). Exact implementation shape is TBD (see below).

### Portal safety during rollup changes (registry mismatch, pause, override)

This migration design assumes a **single portal** that may need to follow a new canonical rollup
after a redeploy. The portal must therefore be safe under **registry changes**, including the case
where the registry’s canonical rollup changes to a **new address** (not just a new version).

The latest `ObsidionTokenPortal` implementation uses the following pattern:

- **Auto-pause on canonical rollup mismatch**: on each `deposit` / `withdraw` call, if the cached
  rollup address differs from `registry.getCanonicalRollup()`, the portal writes `paused = true` and
  returns early (no deposits, no withdrawals).
- **Permissionless pause**: anyone can trigger `pause()` once a mismatch exists (unless overridden).
- **Two admin recovery paths**:
  - **Accept new rollup**: `unpauseAndConfigureNewRollupAddresses(newL2Bridge)` refreshes cached
    rollup/inbox/outbox/version from the registry, sets the new L2 bridge, clears override, and
    unpauses.
  - **Reject new rollup (“veto”)**: `unpause()` unpauses **without** refreshing cached rollup
    addresses and sets an `adminOverride` flag so the portal ignores registry mismatches (intended
    as a governance-capture defense).

This makes the migration window flow explicit: the portal is expected to **pause during address change**, and
only resume after an explicit admin decision to either accept the new rollup (migration) or stick
with the old one (veto).

### TBD: how can the L1 portal verify “App Attest + local-ledger authorization”?

To achieve the “break **both** Aztec and App Attest to steal” goal, the App Attest/local-ledger gate
must be checkable at the **L1 portal** in a way that is **cryptographically independent** of Aztec
soundness (i.e. not “the rollup says it verified App Attest”).

Feasible approaches (non-exhaustive):

1. **Direct verification on L1 (native crypto)**:
   - Verify a P-256 signature over a canonical withdrawal message (domain separated, binds
     portal/token/recipient/amount/nonce/expiry and an “L1-final” balance snapshot id).
   - Practical challenge: full App Attest verification includes Apple certificate-chain logic
     (P-384, X.509 parsing, etc.), which is likely too heavy to do in Solidity.
   - This approach may be viable only if you drastically simplify what is verified on L1 (e.g.,
     verify only a stable app/device key whose provenance was established earlier).

2. **ZK proof verified on L1 (but NOT necessarily using Aztec’s proving stack)**:
   - The user supplies a succinct proof that:
     - App Attest verification succeeded for the withdrawal message, and
     - the withdrawal is consistent with the device-local ledger’s **L1-final** accounting rules.
   - Important incident nuance: if the incident you are responding to is plausibly a
     proving-system/cryptography issue, you may want to avoid **common-mode dependencies** with Aztec.
     Even if Aztec uses a different proving system than your L1 verifier, sharing the same prover
     backend/library (e.g., Barretenberg or closely related code) can be undesirable. In that case,
     prefer an L1 proof system / implementation that is operationally and cryptographically
     independent from the Aztec stack.

3. **Hardware-backed key registry on L1 (two-stage model)**:
   - In a one-time enrollment, establish a user/device public key on L1 with strong provenance.
   - Thereafter, withdrawals only require verifying signatures under that enrolled key.
   - This can reduce per-withdraw cost, but shifts complexity to enrollment and key rotation/revocation.

This doc does not pick a final approach yet; it only requires that the chosen mechanism supports:

- **Replay protection** (nonces / request ids)
- **Destination binding** (recipient and amount)
- **L1-finality binding** (withdrawals should not be authorized against non-final local history)
- **Aztec-independence for the App Attest gate** (so “break both” is meaningful)

---

## The `migrate()` method

A new **private** function on the **new L2 token bridge contract**.

### Pseudocode

```noir
#[private]
fn migrate(
    amount: u128,                // total balance to re-issue (single consolidated note)
    app_attest_sig_p256: [u8],   // P-256 signature from device Secure Enclave (app/device key)
    app_attest_sig_p384: [u8],   // P-384 signature from Apple (attestation certificate chain)
    migration_key: Field,        // derived from user's secret key
) {
    // 1. Verify App Attest signatures directly in this private function
    //    (private functions ARE Noir circuits — no separate ZK proof step)
    //    - P-256: device key signed over (amount, migration_key, domain_separator)
    //    - P-384: Apple cert chain attests device key is genuine + bound to App ID
    //
    //    NOTE: This check is NOT strictly required for L1 collateral safety.
    //    In normal operation, L1 withdrawals are expected to be dual-gated:
    //    (1) Aztec outbox inclusion on L1 AND (2) an App Attest + local-ledger authorization
    //    that the L1 portal can verify. Even if a user mints bogus L2 balance here, they
    //    should not be able to withdraw more than the withdrawal gate allows.
    //    We keep this check to prevent unbounded L2 token inflation (users minting
    //    arbitrary AztecUSDC on L2 at will), which is undesirable even though
    //    AztecUSDC currently only circulates within the Obsidion app ecosystem.
    verify_p256_signature(app_attest_sig_p256, amount, migration_key, DOMAIN_SEPARATOR);
    verify_p384_certificate(app_attest_sig_p384, device_pubkey, APP_ID);

    // 2. Emit migration nullifier (prevents re-issuing the same balance)
    let nullifier = H(DOMAIN_SEPARATOR, migration_key, amount);
    self.context.push_nullifier(nullifier);

    // 3. Re-issue single consolidated note to caller
    mint_private(self.context.msg_sender(), amount);
}
```

### What the private function verifies

Since Aztec private functions are themselves Noir circuits, signature verification happens directly
inside `migrate()` — there is no separate "generate ZK proof" step from the user's perspective.

The function verifies:

1. **P-256 (device/app signature)**: the Secure Enclave's per-app key signed over the migration data
   `(amount, migration_key, domain_separator)`. Proves the request originated from a genuine device
   running the signed Obsidion app.
2. **P-384 (Apple attestation)**: Apple's certificate chain attests that the P-256 device key is
   genuine, bound to the correct App ID, and resides in a real Secure Enclave.
3. **(TBD — see open questions)** Proof of knowledge of the secret key from which `migration_key` is
   derived (identity binding).

> **Why verify App Attest here if the L1 withdrawal gate already catches inflated balances?**
> Strictly speaking, L1 collateral safety does not depend on this check — the portal's App
> Attest–gated withdrawal mechanism (in normal operation, alongside an Aztec outbox check) prevents
> users from exiting with more than they legitimately hold, regardless of what `migrate()` mints. We
> include App Attest verification in `migrate()` to
> prevent unbounded L2 token inflation (users minting arbitrary AztecUSDC at will). This is a
> defense-in-depth measure, not a hard safety requirement, given that AztecUSDC currently only
> circulates within the Obsidion app ecosystem.

### Migration nullifier

A single nullifier is emitted per migration to prevent the user from re-issuing the same balance:

```
nullifier = H(domain_separator, migration_key, amount, ...)
```

- **`domain_separator`**: includes rollup identity, token address, migration epoch — prevents
  cross-context replay.
- **`migration_key`**: derived from the user's secret key — ties the nullifier to the user's
  identity.
- **`amount`**: the migrated balance — binds the nullifier to a specific claim.

This ensures:

- A user can only migrate **once** per migration epoch. Calling `migrate()` again with the same
  `migration_key` and `amount` would produce the same nullifier, which the rollup rejects as already
  emitted.
- Only someone who knows the user's secret key can produce a valid nullifier for that identity.

---

## Portal reconfiguration

The L1 portal is a **single upgradeable portal** (same approach as Idea C):

0. **Freeze L2 exits first (to avoid stuck funds)**: before pausing/repointing the L1 portal, an **L2
   admin** freezes `exit_to_l1_private` (or any other exit method that emits L2→L1 outbox messages)
   on the **old** rollup’s token bridge. This ensures no new withdrawals are initiated during the
   finality window.
1. **Wait ~45 minutes**: wait for the rollup’s “L1-finality” window (same order-of-magnitude as the
   L2→L1 outbox consumption delay). During this time, any already-initiated exits can become
   consumable on L1 and be swept/drained by relayers.
1. **Lockdown**: when the new rollup is deployed, the portal enters **full pause** (no deposits, no
   withdrawals) — needed because the `l2Bridge` address changes.
2. **Reconfigure**: L1 admin sets `l2Bridge` = new token bridge contract address on the new rollup.
3. **Unpause**: portal resumes normal operation, now connected to the new rollup.

Migration on L2 (`migrate()` calls) can happen **before or after** the portal unpauses — they are
independent operations. The portal lockdown is purely for L1 reconfiguration, not for migration
itself.

---

## Sequence diagrams

### Migration flow (bundled with first transaction)

```mermaid
sequenceDiagram
  participant U as User (Obsidion app updated)
  participant SE as Secure Enclave (App Attest)
  participant L2Admin as L2 admin
  participant L1Admin as L1 admin
  participant L1P as L1 Portal (single USDC vault)
  participant L2Old as Old Rollup (old token bridge)
  participant L2New as New Rollup (new token bridge w/ migrate())

  Note over L1Admin,L2New: New rollup + new token bridge deployed (old rollup abandoned)

  L2Admin->>L2Old: freeze exit_to_l1_private (stop new L2→L1 withdrawals)
  Note over L2Old: Wait ~45 mins so pending exits become L1-consumable and relayers drain them
  L1Admin->>L1P: pause deposits + withdrawals (full lockdown)
  L1Admin->>L1P: set new l2 token bridge address, unpausing portal (reconfiguration complete)
  Note over L1P: Portal now connected to new rollup

  Note over U: User opens updated app (no "Migrate" button)
  Note over U: User initiates first normal action (e.g., transfer, deposit claim)

  U->>U: app detects: not yet migrated on new rollup
  U->>U: app reads local balance DB (total balance from old notes)
  U->>U: build migration request (amount, migration_key)
  U->>SE: generate App Attest assertion over migration data
  SE-->>U: P-256 signature (device/app key) + P-384 signature (Apple cert chain)

  Note over U,L2New: App bundles migrate() as preamble to user's intended action
  U->>L2New: migrate(amount, sig_p256, sig_p384, migration_key)
  Note over L2New: Verify P-256 (device) + P-384 (Apple) signatures
  Note over L2New: Check migration nullifier not already emitted
  Note over L2New: Mint single consolidated note to caller
  Note over L2New: Emit migration nullifier
  L2New-->>U: AztecUSDC note available on new rollup

  Note over U,L2New: User's intended action proceeds normally
```

### UX: migration bundled with first transaction

Migration is always **user-triggered** (the user's device holds the App Attest key and the local
balance DB). However, the app can bundle the `migrate()` call as a **preamble to the user's very
first on-chain token operation** on the new rollup — e.g., their first transfer, deposit claim, or
any other action.

From the user's perspective, there is **no separate "Migrate" button**. They open the updated app,
perform their first normal action, and the app silently prepends the migration call. After that
first transaction settles, their old-rollup balance is available on the new rollup.

---

## Security analysis

### What App Attest protects against

| Threat                           | Protection                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------- |
| **Fabricated balances**          | Genuine app only attests to what local DB contains                           |
| **Rogue clients**                | Custom clients can't produce valid App Attest assertions for Obsidion App ID |
| **Double migration**             | Migration nullifier prevents re-issuing the same balance twice               |
| **Backend fabricating balances** | No backend ledger exists in this model (device-local accounting only)        |

### What App Attest does NOT protect against

- **Soundness bugs undetected by App Attest**

  In this model, the **local DB is independent of on-chain state**. If a soundness bug causes extra
  notes to appear on-chain (or allows a double-spend), those notes are treated as **non-attested**
  and are ignored by local accounting unless they correspond to an app-attested operation.

  Intuition / examples:

  - **Double spend**: intent is “transfer 10 from A to B”. If a bug causes the chain to credit B
    while also (incorrectly) leaving A’s 10 on-chain, the local DB only attests to B’s increase and
    does not treat A’s retained 10 as valid.
  - **Mint out of thin air**: if A receives 10 on-chain without an app-attested incoming transfer or
    an app-attested L1→L2 deposit flow, the local DB does not recognize it, so it cannot be migrated
    or withdrawn.

  Under these assumptions, soundness-bug artifacts may exist on-chain but **cannot be used to drain
  L1 collateral**, because both migration and withdrawals are gated by App Attest + local DB state,
  and (in normal operation) L1 withdrawals additionally require a valid Aztec outbox message.

- **L2 admin/role impersonation via catastrophic soundness failures**

  This document often talks about “soundness bugs” in terms of extra notes appearing on-chain. A
  more extreme failure mode is: the rollup accepts invalid transitions that effectively let an
  attacker bypass authorization checks (e.g., spoof `msg_sender` / forge proofs for “admin-only”
  calls).

  If an attacker can impersonate the L2 admin of the token bridge or token contract, they may be
  able to:

  - take over admin (e.g., rotate admin keys),
  - change bridge config (token/portal/chain id), causing claims/exits to revert or route to the
    wrong place,
  - disable migration-window actions (DoS), preventing the legitimate operator from freezing exits,
    draining, or completing the migration window flow.

  This is “worst-case of worst-case”: if the rollup can no longer enforce basic authorization, the
  L2 system is assumed compromised. The key collateral-safety objective remains: **L1 USDC should not
  leave the portal illegitimately**. Achieving the “break both Aztec and App Attest to steal” goal
  therefore requires that the L1 portal’s withdrawal authorization include a component that is
  cryptographically independent of Aztec soundness (see the L1 withdrawal model discussion above).

- **Compromised Secure Enclave**

  If Apple hardware security is broken, an attacker could forge App Attest assertions and claim
  arbitrary amounts. This is an extreme, low-probability scenario.

- **Stale or corrupted local DB**

  If the user's device lost data or the local DB is out of sync (e.g., app reinstall, device
  change), the user might not be able to migrate all their notes.

### Collateral accounting

After migration, the L1 portal still holds the original USDC collateral. The new rollup's AztecUSDC
supply is minted via `migrate()` **without** new USDC deposits. This is safe because:

- The old rollup is abandoned — no one can withdraw the same USDC through the old bridge.
- The portal now points to the new rollup — withdrawals only go through the new bridge.
- App Attest accuracy should keep total migrated ≤ portal's USDC balance under normal conditions.

**If soundness bugs caused over-migration**: the new rollup's AztecUSDC could be undercollateralized
_on-chain_ (i.e., extra notes exist). Under the model's assumptions, those extra notes are
**non-attested** and therefore cannot be migrated or withdrawn: the app will not generate valid App
Attest signatures for balances that are not present in the local DB.

Over-issuance is not enforced at migration time — the migration contract does not track a global cap
— instead it is prevented by the **App Attest + local DB** gate used in `migrate()` and in L1
withdrawals.

---

## Trust model

### Users trust

1. **Apple App Attest hardware**: the Secure Enclave hasn't been compromised.
2. **Obsidion app binary**: the app correctly maintains the local balance DB and doesn't attest to
   fabricated data.
3. **Local accounting correctness**: the local DB only incorporates app-attested balance changes and
   ignores notes created/retained via soundness bugs (even if those notes are valid on-chain).
4. **Portal reconfiguration**: L1 admin correctly sets the new bridge address and the lockdown
   period is temporary.

### Users do NOT need to trust

- A backend with knowledge of their balances (privacy preserved in user-triggered flow).
- Old rollup liveness post-migration (unlike Idea A).
- Backend as sole balance authority (unlike Idea C).

---

## Open questions

### 1. Identity binding (who can call `migrate()`?)

How do we verify that the caller of `migrate()` is the same user who held the old notes?

**Options**:

- **ZK proof of knowledge of secret key**: the Noir circuit verifies the caller knows the secret key
  from which `migration_key` is derived. This ties migration to the user's identity without
  revealing the key. Cheap to verify and provides on-chain identity binding.
- **App Attest binding**: the App Attest assertion includes a user-specific identifier (e.g.,
  `appAttestKeyId` bound to the user's device/account). Proves "genuine device" but not "specific
  user who held old notes."
- **No explicit check**: rely on App Attest alone — the genuine app only attests to migrating the
  current user's notes. Simplifies the contract but weakens the on-chain guarantee.

**Risk if no identity check**: a user with a compromised device could attempt to claim a balance
they never held (by constructing a migration request with an arbitrary amount). App Attest would
block this on a genuine device, but identity binding provides defense-in-depth.

> Recommendation: at minimum, verify `migration_key` derivation inside the `migrate()` circuit.

### 2. Local accounting spec

The exact data model for the local balance DB is not yet defined:

- What's stored (amounts, per-note records, nullifier preimages)?
- How is it updated on each operation (mint, transfer, receive)?
- Sync / recovery mechanisms (iCloud backup? re-derive from on-chain data?).

This is critical — App Attest's accuracy guarantee is only as good as the local DB.

#### Deposits: default claim UX + L1 receipt fallback (migration-window safety)

In practice, the L1→L2 deposit is created on L1 (ERC20 transferred into the portal and an
`Inbox.sendL2Message` enqueued), but the L2 `claim_*()` call that mints the note is often submitted
by a relayer. In **normal operation**, deposits should be reflected in the local DB when the device
can observe/decrypt the corresponding incoming note on L2 (i.e., “claim succeeded” UX).

However, during a migration window, portal reconfiguration can strand **unclaimed** L1→L2 messages
on the old rollup (inbox messages are rollup-specific). The default operational mitigation is to
freeze deposits ahead of time (stop relayer sweeps / portal deposits) and allow time for any
already-enqueued messages to be claimed.

As a **fallback** for migration accounting (and for avoiding “lost” deposits if a claim didn’t
complete before the portal is reconfigured), the device may accept **L1 evidence** that is
independent of who submitted the L2 claim:

- The device derives its expected `recipientHash` locally (from `(portal, l1ChainId, recipient,
  derivationIndex)`), matching the portal/bridge definition.
- The device scans for (or is presented with) an L1 `DepositToAztec(recipientHash, amount, key,
  index)` event emitted by the portal where `recipientHash` equals the device’s derived value.
- The device treats such receipts as authoritative **only once they are L1-final** under the chosen
  finality rule, and uses them as a fallback input to the authoritative ledger used for migration.

Optional UX improvement (non-authoritative):

- A relayer notification can include `(l1TxHash, recipientHash, amount, index)` to help the device
  locate the corresponding L1 event quickly, but the device must still verify the receipt/event
  itself before updating the attested ledger.

**Additional open questions / TODOs for local accounting**

- **What exactly is app-attested?**

  - Is the attested unit a **note**, a **balance delta**, a **final balance**, or a full **intent +
    execution receipt**?
  - What is the canonical attested message format (domain separation, chain/rollup ID, token ID,
    sender/recipient identifiers, amount, nonce/counter, expiry)?
  - How do we handle partial failures (e.g., intent created but tx not finalized)?

- **Attested incoming transfers require a secure sender→receiver channel**

  - If user A sends to user B, what ensures B’s device can treat the incoming amount as
    app-attested?
  - Do we require an app-to-app authenticated channel (e.g., via user public keys) to deliver an
    “attested receipt” alongside the on-chain transfer?
  - How do we prevent replay / receipt forwarding between users?

- **How do we reduce the chance of local-accounting bugs?**
  - How do we test and audit the local DB logic (property tests, differential testing vs a reference
    model, fuzzing, telemetry)?
  - Do we include invariants that can be checked locally (e.g., conservation under attested
    intents)?
  - Consider whether we want a _non-default_, _best-effort_ recovery tool for _non-soundness_
    failure modes (e.g., storage-proof based rebuilding of balances). This does not change the “no
    fallback specified” stance for incidents/soundness failures; it’s about robustness against local
    data loss or app bugs.

### 3. Device loss / app reinstall recovery

If a user loses their device or reinstalls the app, the local DB may be lost. Options:

- iCloud backup of local DB (encrypted).
- No fallback specified in this design.

### 4. Soundness-bug handling

This design does not specify any fallback path. If a catastrophic issue is discovered, handling is
out of scope for this document.

### 5. Migration window / deadline

Is there a deadline for migration, or can users migrate at any time after the portal is
reconfigured?

- No deadline: simpler, but the migration nullifier set grows indefinitely.
- Deadline: allows cleanup but risks users losing funds if they miss it.

---

## TODOs (implementation-impacting)

- **Token contract model: no public balances**

  - The token contract we use today includes public-balance functionality.
  - We want AztecUSDC to be private-only, so public-balance states and methods should not exist.

- **Remove public-balance methods from the token surface**

  - `transfer_public_to_public()`
  - `transfer_public_to_private()`
  - `transfer_private_to_public()`
  - Any other methods/state that assume a public balance component.
  - Update any bridge code and app flows that currently rely on public-balance operations.

- **Explore a deterministic way of new token bridge address selection**
  - lockdown and unpause(set new address) are currently manual steps
  - so user's migration could get blocked by us who are able to set whatever address we want.

---

## Relationship to other docs

- **[`MIGRATE_TOKEN.md`](./MIGRATE_TOKEN.md)**: broader token migration discussion (trust-minimized
  and centralized families).
- **[`APP_ATTEST_TOKEN.md`](./APP_ATTEST_TOKEN.md)**: describes the App Attest model for normal
  operation (backend-verified, L1 withdrawal gating). This doc repurposes App Attest differently:
  local verification, no backend, for migration rather than withdrawal gating.
- **[`TBD_MIGRATE_TOKEN.md`](./TBD_MIGRATE_TOKEN.md)**: earlier working doc with more granular
  design decisions (portal topology, deposit address derivation, etc.).

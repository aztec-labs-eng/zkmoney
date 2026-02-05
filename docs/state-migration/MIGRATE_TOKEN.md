## Token migration (USDC → AztecUSDC): trust-minimized vs centralized models

This doc is the base for future discussion of **token migration** for an L1-collateralized asset:
**USDC on L1** represented as **AztecUSDC on Aztec L2**.

It contrasts two approaches:

- **Trust-minimized**: keep L1 collateral safe even under worst-case L2 soundness issues, while
  keeping the system as non-custodial as practical.
- **Centralized**: prioritize “no user action” and operational simplicity by making the backend
  ledger the canonical authority during cutover.

The current codebase (portal + token bridge) is closer to the trust-minimized bridge pattern
(permissionless message consumption + outbox withdrawals). This doc keeps both models explicit so we
can discuss tradeoffs without locking in a final choice yet.

---

## Goals & non-goals

- **Goals**

  - **Collateral safety**: prevent L1 collateral drain even if L2 is compromised.
  - **Migration UX**: ideally users update the iOS app and “everything just works”.
  - **Reasonable privacy**: keep transfers private on L2 when possible.

- **Non-goals**
  - Full trustlessness during Aztec Alpha upgrades.
  - Solving deep “reorg / missed event” accounting in this doc (implementation detail).

---

## Architectural overview (what changes between models)

### L1 portal

- **Trust-minimized**

  - Can be **two-portals** (old+new) _or_ **single portal supporting both rollups** during a window.
  - Withdrawals are standard outbox consumption, plus an extra “gate” so **L2 proofs alone are not
    sufficient** to release USDC.

- **Centralized**
  - Prefer a **single upgradeable portal** that “follows the canonical rollup”, but has an admin
    setter to update `l2Bridge` when the rollup redeploys (bridge address changes).
  - During cutover the portal enters a **lockdown** (deposits/withdrawals paused) until the new
    rollup + new `l2Bridge` are fully configured.

### L2 bridge / token contract

- **Trust-minimized**

  - Users trigger a **private exit** on the old rollup for full balance.
  - Relayers sweep L1 deposit addresses and deposit to the new rollup; L2 relayer claims/mints on
    the new rollup.
  - Optional L2 “freeze” hooks are defense-in-depth, not soundness-bug resistant.

- **Centralized**
  - Backend ledger is canonical during cutover; relayers **re-issue AztecUSDC** on the new rollup
    from the ledger without per-user on-chain actions.
  - Users’ visible balances are determined by “what backend decides to re-issue”.

### Backend (shadow ledger)

- **Trust-minimized**

  - Backend ledger is used to **gate L1 outflow** (and optionally to produce migration packages).
  - Backend can censor by refusing to issue proofs/packages, but cannot unilaterally redirect funds
    if user intent binding is enforced.

- **Centralized**
  - Backend ledger becomes the **balance authority** for migration and effectively for user
    “entitlements” post-cutover.

---

## Visual flows (sequence diagrams)

### A) Trust-minimized migration (user clicks “Migrate” once)

Key UX points:

- After freeze, user opens the updated app and performs **one action**: “Migrate”.
- That triggers a single `exit_to_l1_private(...)` withdrawing the user’s full balance to the
  **new-rollup L1 deposit address**.
- After that, relayers handle the rest automatically.

```mermaid
sequenceDiagram
  participant U as User (Obsidion app updated)
  participant BE as Backend (old-rollup accounting)
  participant L1Admin as L1 admin
  participant L2Admin as L2 admin
  participant L1Old as Old L1 Portal (USDC vault A)
  participant L2Old as Old Rollup (AztecUSDC)
  participant L1New as New L1 Portal (USDC vault B)
  participant L2New as New Rollup (AztecUSDC)
  participant Rel as Relayer (L1)
  participant Rel2 as Relayer (L2)

  Note over U,BE: Migration window announced
  BE->>BE: enter migration mode
  Note over BE: stop accepting token-transfer accounting updates (server-side block)
  Note over U,L2Old: UI frozen (no new in-app transfers on old rollup)

  L1Admin->>L1Old: freeze deposits (planned switch)
  Note over L1Old: withdraw-only mode

  L2Admin->>L2Old: freeze AztecUSDC transfers (planned switch)
  Note over L2Old: defense-in-depth (not soundness-bug resistant)

  BE->>BE: compute snapshot root_E_migrate (user_id → balance)
  BE->>L1Admin: request root anchoring (provide root_E_migrate + metadata)
  L1Admin->>L1Old: anchor root_E_migrate + metadata (optional)

  Note over U: Next app open shows "Migrate" (single action)
  U->>U: create new rollup account (no on-chain tx)
  Note over U: derive new-rollup L1 deposit address

  U->>BE: request migrate package (App Attest)
  alt backend accepts (ledger consistent)
    BE-->>U: backend auth + ZK proof material + merkle proof
  else backend rejects (suspected invalidity / policy)
    BE-->>U: deny migrate package (no valid gate proof)
    Note over U: Migration/withdraw will fail without backend gate proof
  end

  Note over U: single action triggers exit of full balance
  U->>L2Old: exit_to_l1_private(l1_recipient = new-rollup deposit addr, amount = full balance)
  L2Old-->>L1Old: L2→L1 outbox message(withdraw content)

  Rel->>L1Old: withdraw(...) + (gate proof)
  alt gate proof valid
    L1Old->>L1Old: outbox.consume(...)
    L1Old-->>U: transfer USDC to new-rollup deposit address (L1)
  else gate proof missing/invalid (backend flagged)
    L1Old-->>Rel: revert / withdraw fails (no USDC leaves L1)
  end

  Rel->>Rel: sweep USDC from deposit address
  Rel->>L1New: depositToAztec(recipientHash_newRollup, amount)
  L1New-->>L2New: L1→L2 message(contentHash)
  Rel2->>L2New: claim_private(...)
  L2New-->>U: AztecUSDC available on new rollup
```

### B) Centralized (fully off-chain) migration (no user action)

Key UX points:

- Users update the iOS app and see balances on the new rollup without clicking “Migrate”.
- There is an explicit **lockdown window** where deposits/withdrawals are paused; funds can be
  temporarily stuck until re-issuance completes.

```mermaid
sequenceDiagram
  participant U as User (updated Obsidion app)
  participant BE as Backend (canonical ledger)
  participant L1Admin as L1 admin
  participant L1P as L1 Portal (single USDC vault)
  participant L2New as New Rollup (AztecUSDC)
  participant Rel as Relayer (L1)
  participant Rel2 as Relayer (L2)

  BE->>L1Admin: request cutover (new rollup + new L2 bridge address)
  Note over L1P: registry now points to new rollup ⇒ portal enters lockdown
  L1Admin->>L1P: pause deposits + withdrawals (lockdown window)
  BE->>BE: compute final ledger snapshot (user_id → balance)
  L1Admin->>L1P: set l2Bridge = new rollup bridge address

  Note over BE: backend decides entitlements (centralized)
  Rel2->>L2New: re-issue AztecUSDC notes to users (from ledger)
  L1Admin->>L1P: unpause (portal usable again)

  U->>BE: fetch balance / state
  BE-->>U: show migrated balance on new rollup
```

---

## Comparison: security, privacy, UX

### Security / safety

- **Trust-minimized**

  - **Pros**: requires an explicit user exit; L1 outflow is still gated (backend proof), so L2 bugs
    alone shouldn’t drain collateral.
  - **Cons**:
    - backend can still censor (deny packages); relayer liveness matters; more moving parts.
    - **availability/asset risk**: if a user forgets they have funds on the old rollup and comes
      back later to migrate, but the **old rollup is no longer producing blocks** (no sequencers),
      then the user may be unable to get their `exit_to_l1_*` transaction included, and funds can
      become stuck until someone runs infrastructure to progress the old rollup (Obsidion, the user,
      or another party willing to recover those funds).

- **Centralized**
  - **Pros**: simplest cutover mechanics; minimizes user-facing failure modes.
  - **Cons**:
    - backend becomes the balance authority; mistakes or compromise can mis-issue balances (even if
      collateral itself is not drained).
    - **re-issuance cost/time**: the operator must re-issue notes for potentially many users. This
      can be made cheaper by **consolidating representation** (e.g., minting 1 note for 1 AztecUSDC
      rather than re-minting a user’s historical 10 notes that sum to the same value), and by
      batching, but it is still operationally expensive and can take time.
  - **Known expected failure mode**: temporary “funds stuck” during lockdown.

### Privacy

- **Trust-minimized**

  - L2 exit can be private; migration can preserve more “user-driven” privacy properties.
  - Backend still learns balances due to ledgering/policy.

- **Centralized**
  - Backend necessarily learns balances and linkage (it re-issues from ledger).
  - Users must accept more backend visibility and policy control.

### UX

- **Trust-minimized**: one explicit “Migrate” action; rest is automatic.
- **Centralized**: no user action; app update silently moves the user to the new rollup.

---

## Trust assumptions (centralized approach — detailed)

We ignore governance-capture risk here and focus only on Obsidion-controlled components.

In the centralized approach, users must accept:

- **Backend is the canonical balance authority**

  - Correctness risk: backend may compute balances wrong, omit users, or apply haircuts.
  - Integrity risk: if backend infra is compromised, an attacker could re-issue AztecUSDC to wrong
    users/identities (even if USDC collateral is still in a portal).

- **Destination binding risk**

  - Because Aztec addresses change per rollup, a migration requires mapping
    `user_id → new-rollup wallet identity`.
  - Users must trust this mapping isn’t maliciously rebound (unless you add a strong user-held
    cryptographic binding).
  - Practical note: it appears possible to deterministically compute a user’s Aztec account address
    from their public keys (given the account contract/class parameters). If Obsidion already stores
    the user’s public keys, it may be able to compute the new-rollup address without additional user
    interaction. See [Aztec docs: Keys](https://docs.aztec.network/developers/docs/foundational-topics/accounts/keys).

- **Censorship / availability**

  - Backend downtime or policy decisions can prevent users from seeing or receiving re-issued
    balances.
  - The lockdown window introduces explicit liveness risk: assets can be “stuck” until cutover
    completes.

- **Relayer/operator risk (operational, not theft)**
  - Relayer failures can delay re-issuance.
  - Operational mistakes (wrong config, wrong bridge address) can break usability until fixed.

- **New rollup selection (timelock mitigation)**
  - Even if the ecosystem/governance would eventually point to a new rollup, a practical deployment
    usually involves a **timelock window**. Obsidion can choose whether to follow the new rollup
    during that window, which helps mitigate “accidentally follow a bad rollup” risk. This does not
    remove centralization; it clarifies that following is a deliberate operator decision.

---

## Notes for future work

- Decide which model to standardize as the primary spec (or whether to support both).
- Exploring any middle grodund between the two models, e.g. removing custodial-ish part from
  centralized model.
- If staying with a single portal, ensure the portal detects canonical rollup **address changes**
  (not only version changes) and enters a safe pause state during transitions.

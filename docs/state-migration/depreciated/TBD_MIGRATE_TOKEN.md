## Design goal (tokens, L1‑backed) with App Attest gating

This doc is for migrating an **L1‑collateralized token** where the underlying is **USDC** and the L2
representation is **AztecUSDC** (“codename”).

The migration design has to prevent the “two-rollups, one collateral” problem. The clean way to do
that with your `APP_ATTEST_TOKEN.md` idea is:

- Make **L1** the canonical safety boundary for _collateral outflow_ (and ideally also for
  _supply_).
- Make the backend’s **App‑Attest‑verified authorization** the only way to create/retire claims that
  can ever reach L1.
- Treat L2 token state as **convenience state**: useful for UX/apps, but not trusted for worst‑case
  safety.

That implies you should **not** base token migration on “prove old notes existed”
(Cardinal/Raven-style), because your whole point is “don’t bet collateral on L2 proof soundness”.

Below are candidate designs and open portal/UX decisions to evaluate.

---

## What you already have (relevant constraints)

- **Deposits are L1→L2 messages** that mint on L2, using the NO_SECRET recipient-hash authorization.
  - L1 portal: `ObsidionTokenPortal.depositToAztec(recipientHash, amount)` sends a message and holds
    ERC20 collateral.

```120:150:/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/l1-bridge/contracts/ObsidionTokenPortal.sol
function depositToAztec(bytes32 recipientHash, uint256 amount)
    external
    override
    returns (bytes32 key, uint256 index)
{
    // ... compute contentHash ...
    underlying.safeTransferFrom(msg.sender, address(this), amount);
    (key, index) = inbox.sendL2Message(
        DataStructures.L2Actor({actor: l2Bridge, version: rollupVersion}),
        contentHash,
        CONSTANT_SECRET_HASH
    );
    emit DepositToAztec(recipientHash, amount, key, index);
}
```

- The L2 bridge `claim_private` is **permissionless** and just consumes the message + mints.

```167:236:/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/aztec-contracts/contracts/token_bridge/src/main.nr
fn claim_private(..., recipient: AztecAddress, amount: u128, derivation_index: u64, message_leaf_index: Field) {
    self.enqueue_self.assert_config(token, portal, l1_chain_id);
    let recipient_hash = compute_recipient_hash(portal, recipient, derivation_index, l1_chain_id);
    let content_hash = get_claim_content_hash(recipient_hash, amount);
    self.context.consume_l1_to_l2_message(content_hash, CONSTANT_SECRET, portal, message_leaf_index);
    self.call(Token::at(token).mint_to_private(recipient, amount));
}
```

- Withdrawals already follow the standard “portal consumes outbox message → releases collateral”
  pattern (same shape as the canonical `TokenPortal.withdraw(...)`):
  - L2 bridge emits an L2→L1 message (e.g. `exit_to_l1_public` / `exit_to_l1_private` in
    `packages/aztec-contracts/contracts/token_bridge/src/main.nr`).
  - L1 portal consumes that message and transfers USDC (e.g. `withdraw(...)` in
    `packages/l1-bridge/contracts/ObsidionTokenPortal.sol`).
  - The App‑Attest/ledger gate is layered on top: the “money leaves L1” step additionally requires a
    proof/authorization tied to the backend shadow ledger.

---

## Recommended design: ledger‑backed AztecUSDC + migration as re‑issuance on the new rollup

### Core idea

You intentionally make this bridged token **app-ecosystem scoped**:

- L2 transfers remain **permissionless at the protocol level**, but the app + backend maintain a
  canonical **shadow ledger** based on **in-app** intents verified with App Attest.
- The shadow ledger is **observational**, not an on-chain permissioning system: we do not block L2
  transfers in contracts; we only enforce the ledger at **withdraw** and **migration** time.
- **Withdrawals and migration entitlements** are determined by the backend shadow ledger (and its
  policies), not by “whatever L2 currently claims”.
- Migration is: “backend snapshots ledger at cutoff → users mint on Rollup B from that snapshot”.
- L1 collateral remains in (or controlled by) the portal; **no trust in old L2 proofs** is needed.

Design intent:

- We try to stay **non-custodial**: the system is designed so the backend/relayer cannot
  unilaterally redirect funds; user intent is still required for exits, and the migration flow is
  structured so the “destination” is bound to the user’s own derived deposit address.
- We try to keep the flow **privacy-preserving** on L2: users exit from **private balance** and we
  avoid on-chain “per-transfer approvals”. (L1 movements are still public because USDC is on L1.)

This is the token analogue of your native-state plan in `APP_ATTEST_STATE_COMMITMENT_HASH.md`,
except: for tokens you generally can’t avoid the backend learning balances if you want correct
withdrawals/migration.

---

## Visual flow (sequence diagrams)

These diagrams are intentionally high-level (GitHub/Gist-friendly) to make the flow easy to grasp.

### Migration (more trust-minimized flow): freeze → user triggers private exit → relayer redeposits → re-issue on new rollup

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

  Note over L1New: Future plan: batch sweeps/deposits (gas + ops efficiency)
```

### Alternative: centralized (fully off-chain) migration (no user action)

This variant prioritizes UX above trust minimization:

- Users update the iOS app and see balances on the new rollup without clicking “Migrate”.
- The backend ledger is the canonical source of “who owns what” during the cutover.
- There is a deliberate **lockdown period** during which bridging is paused (funds may be
  temporarily stuck) until the L1 portal is repointed to the new rollup and the new L2 token bridge
  address is configured.

Operational assumptions for this variant:

- **Single L1 portal** (no separate old/new portals). The portal is **upgradeable** (or has admin
  setters) to update the target `l2Bridge` when the rollup is migrated.
- The canonical rollup in the registry changes to the new rollup; during this transition the portal
  enters **pause/lockdown**.
- The L2 token bridge address on the new rollup is **different** from the old rollup’s bridge
  address.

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
  Rel->>Rel: provision L1 collateral as needed (single portal)
  Rel2->>L2New: re-issue AztecUSDC notes to users (from ledger)
  L1Admin->>L1P: unpause (portal usable again)

  U->>BE: fetch balance / state
  BE-->>U: show migrated balance on new rollup
```

#### Portal “follow registry” refactor (needed for safe cutover)

Today, `ObsidionTokenPortal` only refreshes cached addresses when the **version of the cached
rollup** changes. If the registry updates to a **different rollup address**, the portal won’t notice
unless we refactor.

A simple pattern is to compare the registry’s canonical rollup address against the cached `rollup`
address, and refresh when either the address or version changes:

```solidity
function _maybeRefreshRollupAddresses() internal {
    address canonical = registry.getCanonicalRollup();
    if (address(rollup) != canonical) {
        _refreshRollupAddressesFrom(canonical);
        return;
    }
    if (rollup.getVersion() != rollupVersion) {
        _refreshRollupAddresses();
    }
}
```

## Trust assumptions (what users must accept)

We ignore governance-capture risks here and focus only on Obsidion-controlled components.

### More trust-minimized flow (diagram above)

- **User consent for exiting L2**: user triggers `exit_to_l1_private(...)` for the full balance.
- **Backend cannot force L1 outflow**: without issuing a valid gate proof, `withdraw(...)` reverts
  and no USDC leaves the portal.
- **Backend can still censor**: backend can refuse to issue the migrate/withdraw package.
- **Relayer honesty affects liveness**: relayers can delay sweeping/depositing/claiming, but cannot
  redirect funds if the destination is bound to the user’s derived L1 deposit address.

### Centralized (fully off-chain) flow

- **Backend is the balance authority**: users must trust the backend ledger to compute and re-issue
  correct balances (no omissions/haircuts).
- **Backend can rebind destinations** unless there is a strong user-held identity binding: users
  trust Obsidion to map `user_id → new-rollup wallet identity` correctly.
- **Higher custody perception**: even if L1 collateral remains in a portal, the practical claim on
  that collateral is determined by the backend’s re-issuance decisions.
- **Censorship/availability**: backend downtime or policy blocks can prevent users from seeing or
  receiving re-issued balances.

## App Attest verification on L1 (practical note)

If the on-chain rule needs to be “this withdraw/migrate intent was App‑Attest‑verified”, then doing
full **P‑384 signature chain verification in Solidity is impractical**.

Practical approach:

- The backend performs full App Attest verification off-chain.
- The L1/L2 contracts verify a **backend authorization signature** (EIP‑712) that binds:
  - the user (recipient / Aztec address / recipientHash identity),
  - the amount,
  - the destination (L1 recipient or migration target),
  - the source rollup / portal / chain id,
  - a nonce + expiry.
- We also attach a **ZK proof (Noir circuit)** whose public inputs commit to the same
  withdraw/migrate intent (and/or its EIP‑712 digest) and prove the checks needed for L1 safety.
  Concretely, we expect the circuit to verify:
  - “a valid App Attest verification happened” for this intent (without doing P‑384 on-chain), and
  - the backend authorization signature and user intent signature (so L1 can verify _only_ the
    SNARK, rather than running signature verification logic directly).
  - On L1, we verify a SNARK (Groth16/Plonk) rather than P‑384.

This keeps the L1 safety boundary intact without requiring heavyweight cryptography in Solidity.

---

## Portal topology during migration (candidates)

You flagged the key product/UX choice: users should do **nothing**, or at most **one action under ~5
minutes**. There are three viable portal topologies to support that goal:

2. **Two portals (one per rollup) + optional coordination**
   - Each rollup instance has its own portal holding USDC.
   - We expose a **freeze** method on the old portal. After freezing:
     - **no new deposits** are allowed (deposit-disabled), and
     - the portal is **withdraw-only**.
   - Admin authority is just an **Ethereum address** (can be a multisig later; out of scope here).
   - Collateral is migrated **incrementally by relayers**, one-by-one as withdrawals are executed.
     - Future plan: explore **batching** collateral moves to reduce operational overhead and gas.
     - Practical batching idea: the relayer can sweep **multiple** user deposit EOAs and call
       `depositToAztec(...)` for each under a shared `BridgePolicy` in one execution batch (details
       out of scope here).
   - Pros: simpler per-portal logic.
   - Cons: cross-portal collateral moves are operationally delicate; higher surface area.

1. **Single portal that supports old + new rollup**

   - One USDC-holding portal contract can be configured to accept messages from both rollups during
     a migration window (old and new `l2Bridge` / rollup version).
   - Pros: simplest “no user action” story; one canonical collateral vault.
   - Cons: more complex access control/config safety; careful “which rollup is live” state machine.

2. **No portal-to-portal communication; relayer makes it one user action**
   - Users trigger “migrate” once in-app.
   - Your relayer executes: withdraw from old portal → deliver USDC to a deposit address → deposit
     to the new portal on behalf of the user (using your existing recipientHash flow).
   - Pros: keeps contracts simple; still near-automatic UX (one click).
   - Cons: relies on relayer availability during migration; users may still need a fallback path.

This doc’s on-chain authorization/migration logic is compatible with any of the above; you can pick
based on UX and operational appetite.

### Steady state on Rollup A (pre-migration)

1. **Deposits (L1→L2)**

   - Keep your current deposit mechanism (recipientHash) as the UX on-ramp.
   - Deposit addresses are **rollup-siloed from day 1** by domain-separating the derivation with the
     rollup identity (at minimum `l1ChainId` + `l1RollupAddress` + `rollupVersion`), so a user
     naturally has a distinct deposit address (and thus distinct recipient binding) per rollup
     instance.
   - Backend observes `DepositToAztec(recipientHash, amount)` and credits the ledger entry for that
     recipientHash / user.

2. **Transfers/spends on L2**

   **Chosen UX tradeoff:** AztecUSDC is meant to be held/transferred **inside the Obsidion app
   ecosystem**. L2 transfers remain permissionless at the protocol level, but Obsidion maintains a
   **shadow ledger** and uses it as a _secondary_ source of truth for L1 entitlement (withdrawals
   and migration), especially in a soundness incident.

   Concretely:

   - **On every in-app L2 transfer**, the app produces an App Attest assertion and reports the
     transfer intent/metadata to the backend, which updates its **shadow accounting**.

     - The backend does not need to “approve” each transfer on-chain; it is accounting/telemetry and
       risk control.
     - Even if L2 is compromised (double-spends, fabricated notes), the backend shadow ledger is the
       gatekeeper for what value can exit to L1 or be re-issued on the new rollup.
     - Transfers that happen outside the Obsidion app (custom clients) are **not honored** for
       withdrawal/migration entitlement (they may exist on L2, but will not be recognized by the
       shadow ledger).
     - During the migration window, the backend server that performs old-rollup accounting should
       **reject/block** any incoming “token transfer update” requests (defense-in-depth beyond the
       UI freeze).

   - **Recipient restriction (UI-level allowlist)**:
     - Obsidion maintains a backend-published allowlist of “Obsidion users” as a Merkle root of
       **Aztec addresses**.
     - Whenever a user creates an account, the backend persists the user’s Aztec address and updates
       the allowlist root.
     - Clients fetch the root + proofs from a backend API with basic gating (e.g., checking incoming
       domain / bundle id).
     - When the user tries to send AztecUSDC, the UI blocks sends to recipients not in that set
       (“you can’t send to non-Obsidion users”).
     - This allowlist is **UI-only** (we do not enforce it in contracts due to cost).
     - This is an explicit composability tradeoff: a custom client could bypass UI restrictions, but
       bypassed transfers will not be honored for **withdraw/migration entitlement** unless they
       match backend accounting/policy.

3. **Withdrawals (L2→L1)**
   - Use the standard **L2→L1 outbox message** flow (the portal consumes an outbox message initiated
     from L2), _and_ add the `APP_ATTEST_TOKEN.md` gate so the final release requires:
     - a SNARK proof (Noir circuit) that verifies the backend EIP‑712 authorization and the user
       intent signature (k256) binding `(recipient, amount, portal, chainId, nonce, expiry)`.
       - For now, assume the signing key is the **first private key of the user’s L1 deposit
         address** for the relevant rollup instance.
   - This means you can still “trust L2 proofs” for normal bridging (the outbox consume), but **L2
     proofs alone are never sufficient** to make money leave L1.
   - Result: even if L2 is buggy and can fabricate outbox messages, it still can’t drain L1 without
     the proven backend authorization; and the backend can’t redirect funds without the proven user
     intent signature.

### Migration A→B: step-by-step

#### Phase 0: choose a cutoff and freeze

- Backend enters “migration mode”:
  - Call the old portal’s **freeze deposits** switch so **deposits are disabled** (withdraw-only
    mode). (Planned switch; exact portal API TBD.)
  - Freeze in-app UX so no new in-app transfers are initiated on Rollup A.
  - Trigger an L2 **token/bridge freeze** (by L2 admin) to prevent “last minute” transfers after
    lockdown. This is **defense-in-depth only** and is not soundness-bug resistant.
  - Additionally, the backend server that performs old-rollup accounting **blocks** any incoming
    in-app transfer update ingestion (defense-in-depth).
- This is analogous to your §9 “Freeze UX” idea, but for tokens it’s not just UX—**it’s the safety
  boundary**.

#### Phase 1: snapshot balances into a Merkle root (or reuse your commitment-root)

- Backend produces an epoch snapshot `E_migrate`:
  - For each user (keyed by a stable **user identifier** derived from the user’s secret key, e.g. an
    address-tagging public key), include `balance_u`.
  - Publish `root_E_migrate` somewhere:
    - On Rollup B (migration contract), and ideally
    - Anchored to L1 for accountability (your §11.2 analogue).
    - Option: anchor on the **old** L1 portal (admin sets `root_E_migrate` + metadata including the
      **new** portal address / rollup id), then the **new** portal can relay it to Rollup B via an
      L1→L2 message to a migration contract that stores `root_E_migrate`.
  - Operationally: this root is intended to be set **once** at freeze time, though we may allow an
    admin override/update if required (details TBD).

Leaf example:

- **Balance-leaf**: `leaf_u = H(user_id || tokenId || balance_u || epoch)`

#### Phase 2: mint on Rollup B from the snapshot (no old L2 storage proofs)

Target UX:

- After freeze, when the user opens the updated app they see a single action: **Migrate**.
- That action triggers a **single private exit** on the old rollup that withdraws the user’s full
  balance to the user’s **new-rollup L1 deposit address** (derived after creating the new-rollup
  account off-chain). L2 fees are sponsored by the FPC.
- After funds land in the new-rollup deposit address, the relayer sweeps and deposits to the new
  portal; the remaining steps are automatic.

#### Phase 3: post-migration

- Rollup A token is economically dead (no backend auth, no withdrawals).
- Rollup B becomes the only live instance.

### Why this matches your stated goals

- **Rogue-client resistance**: App Attest gates the backend’s signing, so custom clients can’t
  easily fabricate “valid” intents at scale.
- **Worst-case L2 safety** (for collateral): L1 withdrawals (and migration mint authorization) don’t
  depend on trusting old L2 proofs.
- **No need to “prove old token notes existed”**: you never import potentially-corrupted L2 state.

### Tradeoffs (be explicit)

- **Composability loss**: truly private, permissionless L2 transfers are incompatible with a
  backend-ledger that can migrate/withdraw accurately.
- **Centralization/censorship**: backend can freeze, omit, or rate-limit.
- **Privacy**: backend learns balances (unless you implement far more complex cryptography).

---

## How this relates to your native-asset plan (`APP_ATTEST_STATE_COMMITMENT_HASH.md`)

Your native plan still leans on **old-rollup storage proofs** for notes (§10.1–10.2), whereas the
token plan above avoids importing old L2 token state entirely.

A good unified story is:

- **Native (non‑L1‑backed)**: you can accept some ZK reliance and migrate via old roots + proofs,
  since there’s no external collateral to double-mint.
- **Bridged tokens (L1‑backed)**: you must treat L1 collateral as sacred, so you migrate from an
  **App‑Attest‑gated canonical ledger / commitment snapshot**, not from L2 note proofs.

That separation is also consistent with your `CONTEXT.md` taxonomy: bridged assets are the “trap”
(§1.2).

Got it. I’m going to (1) skim the existing token bridge contracts in this repo so the proposal
matches your actual architecture, then (2) propose a concrete **App Attest–gated, ledger-backed**
migration design with clear phases (steady state → cutoff → snapshot → mint-on-B), and (3) call out
the key tradeoffs and failure modes vs your native-asset commitment-root plan.

[3 tools called]

I found you already have a concrete `ObsidionTokenPortal.sol` (L1) + `ObsidionTokenBridge` (Noir)
pairing and a backend relayer. Next I’ll read those core pieces to align the migration design with
your real deposit/withdraw mechanics and where policy/authorization naturally fits.

[8 tools called]

## Design goal (tokens, L1‑backed) with App Attest gating

For an **L1‑collateralized token**, the migration design has to prevent the “two-rollups, one
collateral” problem. The clean way to do that with your `APP_ATTEST_TOKEN.md` idea is:

- Make **L1** the canonical safety boundary for _collateral outflow_ (and ideally also for
  _supply_).
- Make the backend’s **App‑Attest‑verified authorization** the only way to create/retire claims that
  can ever reach L1.
- Treat L2 token state as **convenience state**: useful for UX/apps, but not trusted for worst‑case
  safety.

That implies you should **not** base token migration on “prove old notes existed”
(Cardinal/Raven-style), because your whole point is “don’t bet collateral on L2 proof soundness”.

Below are two viable variants (strong vs weak). The “strong” one is the only one that gives you
_deterministic user-balance migration_ without trusting L2.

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

- **There is currently no L2→L1 withdrawal path** in the portal/bridge code you showed; your App
  Attest idea is additive (a new withdrawal portal path and probably a different token model).

---

## Variant A (recommended): “Ledger‑backed token” + migration as re‑issuance on the new rollup

### Core idea

You intentionally make this bridged token **semi-permissioned**:

- **All L2 token state transitions that matter for future value** are **authorized** by the backend
  (after App Attest verification).
- The backend maintains a canonical **per-user ledger** (or commitment to it).
- Migration is: “backend snapshots ledger at cutoff → users mint on Rollup B from that snapshot”.
- L1 collateral remains in (or controlled by) the portal; **no trust in old L2 proofs** is needed.

This is the token analogue of your native-state plan in `APP_ATTEST_STATE_COMMITMENT_HASH.md`,
except: for tokens you generally can’t avoid the backend learning balances if you want correct
withdrawals/migration.

### Steady state on Rollup A (pre-migration)

1. **Deposits (L1→L2)**

   - Keep your current deposit mechanism (recipientHash) as the UX on-ramp.
   - Backend observes `DepositToAztec(recipientHash, amount)` and credits the ledger entry for that
     recipientHash / user.

2. **Transfers/spends on L2**

   - Change the token model so that _spends that you want to “count”_ require a backend
     authorization.
   - Practical patterns:
     - **Wrapper token**: users lock standard private notes into a wrapper contract and receive
       “AppAttestTokenNotes” that can only move with backend auth.
     - **Custom token**: transfer functions require a backend signature (and optionally an App
       Attest artifact routed via the backend).

   If you don’t do this, your backend can’t know who owns what (private transfers), so it can’t
   safely migrate/withdraw balances.

3. **Withdrawals (L2→L1)**
   - Implement the `APP_ATTEST_TOKEN.md` portal rule: **L1 withdrawal requires backend EIP-712
     auth + user intent signature**.
   - Critically: the backend debits its ledger _based on intent_, not based on trusting an L2 proof.
   - Result: even if L2 is buggy and someone mints fake L2 notes, they can’t drain L1 because they
     can’t get the backend to sign beyond ledger.

### Migration A→B: step-by-step

#### Phase 0: choose a cutoff and freeze

- Backend enters “migration mode”:
  - **Stop authorizing** any L2 token movements on Rollup A.
  - **Stop authorizing withdrawals** that would create “double life” (or allow only a controlled
    set, depending on policy).
- This is analogous to your §9 “Freeze UX” idea, but for tokens it’s not just UX—**it’s the safety
  boundary**.

#### Phase 1: snapshot balances into a Merkle root (or reuse your commitment-root)

- Backend produces an epoch snapshot `E_migrate`:
  - For each user (keyed by `pk_user` or by your `recipientHash` identity), include `balance_u`.
  - Publish `root_E_migrate` somewhere:
    - On Rollup B (migration contract), and ideally
    - Anchored to L1 for accountability (your §11.2 analogue).

Leaf examples:

- **Balance-leaf**: `leaf_u = H(pk_user || tokenId || balance_u || epoch)`
- Or **unified leaf** alongside your native commitment:
  `leaf_u = H(pk_user || state_commitment_native_u || token_balance_commitment_u)`

(You can keep token balances out of the native commitment mechanism if you want different
privacy/accountability rules; operationally it’s often cleaner to separate.)

#### Phase 2: mint on Rollup B from the snapshot (no old L2 storage proofs)

User flow:

1. User opens the app on Rollup B, requests “migrate token”.
2. App obtains App Attest assertion over `MigrateIntent` (backend-challenge bound), sends to
   backend.
3. Backend verifies App Attest + checks snapshot balance + anti-replay + policy.
4. Backend returns:
   - Merkle proof for `(user → balance_u)` under `root_E_migrate`
   - A backend signature authorizing a mint up to `balance_u` (or for a specific amount/nonce).

On Rollup B, user submits a tx to `TokenMigrationB.migrateMint(...)` that verifies:

- `leaf_u ∈ root_E_migrate`
- user ownership binding (`pk_user` signature / proof)
- backend authorization signature
- nonce unused (on-chain replay protection)

Then it mints the token notes on B.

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

## Variant B (weaker): keep permissionless L2 token; migration is “withdraw-to-L1 then deposit-to-B”

This only makes sense if you accept that **you cannot safely preserve all user balances** unless you
(a) trust L2 proofs, or (b) accept heavy restrictions/caps.

Flow:

1. At migration time, you don’t try to “import” balances.
2. Users **withdraw to L1** through the App Attest + backend gate.
3. Users then **deposit to the new rollup** via the usual portal deposit flow.

Problem: with permissionless private transfers, the backend cannot know if a user “deserves” to
withdraw \(X\) without either:

- trusting L2 proofs (which your doc is trying to avoid), or
- running an invasive per-user accounting model that observes all L2 transfers (hard/impossible for
  private notes), or
- using strict caps/rate limits (breaks “full balance migration”).

So Variant B is mostly “safety valve / controlled unwind”, not a full state migration solution.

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

---

## Practical recommendation for Obsidion, given your current bridge code

- Keep your current **deposit UX** (recipientHash + EIP-7702 sweep) as-is.
- Introduce a **new withdrawal portal** (per `APP_ATTEST_TOKEN.md`) that never needs to verify Aztec
  proofs at the “money leaves L1” step.
- Decide explicitly whether the bridged token is:
  - **Permissioned ledger token** (Variant A; enables real migration), or
  - **Permissionless L2 token** where App Attest only limits L1 drain (Variant B; migration is
    basically unwind/redeposit).

If you tell me which token this is (fee-juice? USDC-style? something internal?), and whether you’re
willing to constrain L2 transfers, I can sketch the exact message formats (`WithdrawIntent`,
`MigrateIntent`) and where I’d anchor the snapshot root (L1 vs L2) with concrete anti-replay rules.

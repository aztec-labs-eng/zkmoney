# Paylink Migration

Last updated: 2026-02-17

> **Audience**: internal — for discussing paylink migration strategy with the team.
>
> **Related docs**:
>
> - `TOKEN_MIIGRATION.md` — token migration timeline, `migrate()`, portal safety
> - `LOCAL_LEDGER_V1.md` — local ledger, enrollment, assertion-only receipts
> - `PAYLINK_FLAVORS.md` — paylink lifecycle, flavors, contracts

---

## 1. The problem

During a rollup redeployment, token balances are migrated via `migrate()` on the new rollup (see
`TOKEN_MIIGRATION.md`). But paylinks have **in-flight escrow state**: tokens that left the sender's
note set (via `constructor()`) and sit inside a per-paylink escrow contract, waiting to be
`claim()`-ed by a recipient or `refund()`-ed by the sender.

The question: **what happens to these unclaimed paylinks at migration time?**

Two broad options:

- **Complete migration**: re-create live paylink escrow state on the new rollup so recipients can
  still claim using existing links.
- **Compromise (no-link-migration)**: don't migrate the escrow mechanism. Treat paylink token flows
  as part of normal token migration accounting, ensuring no loss of funds but requiring senders to
  re-send unclaimed paylinks on the new rollup.

---

## 2. Why complete paylink migration is extremely hard

This section lays out the full set of reasons why re-issuing live paylink escrows on a new rollup is
disproportionately complex — and arguably infeasible under our soundness-bug threat model.

### 2.1 Contract addresses are rollup-specific

Each paylink deploys a fresh escrow contract instance (e.g. `SendToEmail`, `zkpEscrow`,
`twitter_tls`). The contract address is derived from other aztec addresses either provided at
constructor or hardcoded: token address, registry address, e.g. zkpassport and email.

On a new rollup, **none of these inputs are the same**, so the deployed contract address will
differ. The paylink URL's encrypted payload encodes the old contract address — it becomes
immediately stale.

### 2.2 Paylink URLs contain encrypted references to old-rollup state

The paylink URL structure is:

```
https://claim.zk.money/{encodedHash}#{encodedAesKey}
```

The encrypted blob (stored in a backend by `encodedHash`) contains the old escrow contract address,
secret, and other metadata. After migration:

- The contract address in the blob no longer exists on the new rollup.
- You'd need to **re-encrypt and re-store** updated blobs pointing to the new escrow address.
- You'd need to **distribute the updated URL** to recipients who already have the old one. The old
  link is already out there (email, message, etc.) — you can't recall it.

### 2.3 Storage proofs against an untrustable rollup

To re-create escrow state on the new rollup, you'd need to prove the old escrow's state (commitment
hash, amount, claimability window, nullification status). The standard approach is **storage
proofs** against the old rollup's state tree.

But the entire reason we're migrating is that the old rollup may have a **soundness bug**. Our
threat model (see `TOKEN_MIIGRATION.md` §12, `LOCAL_LEDGER_V1.md` §1) explicitly assumes old rollup
state is not trustworthy. Using storage proofs against unsound state to re-create escrows undermines
the whole security posture.

So we could potentially rely on App Attest here too, but not sure how safe it could be without
having any anchor like L1 portall, which has to be intact even under soundness failure situation.

### 2.4 Escrow public state must also migrate

Periphery registry contracts around Paylink contracts may have public state (email's emails,
aud_allowlist, and zkpassport's zkPassportIDtoAddress and addressToZKPassportID). Even if you
re-create the escrow contract on the new rollup, you also need to reconstruct all this public state.

### 2.5 Claim verification is flavor-dependent and may not be replayable

Each paylink flavor has a different claim proof type:

| Flavor     | Claim proof             | Replayability problem                                                    |
| ---------- | ----------------------- | ------------------------------------------------------------------------ |
| `email`    | Google JWT              | JWTs have expiry, `iat`/`exp` fields; may not be valid at migration time |
| `zkp_name` | zkPassport proof bundle | Proof binds to verifier contract address (rollup-specific)               |
| `twitter`  | zkTLS attestation       | Attestation ID + TLS session data; may not be reproducible               |

Re-creating escrows means the recipient needs to produce a **new** claim proof against a **new**
contract. For some flavors, this may not be possible (non-reproducible TLS sessions).

### 2.6 Minter permissions on the new token contract

Escrow contracts transfer tokens via the token contract. On the new rollup:

- New escrow contract addresses must be authorized as valid callers for
  `transfer_private_to_private` on the new token contract.
- Each paylink creates a unique contract instance, so you'd need to authorize potentially **many**
  new addresses — or redesign the permission model entirely.

### 2.7 The sender address problem

In the current paylink design, `constructor()` records
`sender_hash = Poseidon2([sender.to_field()])` for the refund path (so only the original sender can
refund). The sender's Aztec address changes across rollups. So:

- The `sender_hash` stored in the old escrow doesn't match the sender's new-rollup address.
- Refund on the new rollup would fail the `sender_hash` check.
- You'd need to either migrate the sender's old address into the new escrow (requires old-state
  trust) or redesign the refund mechanism.

### 2.8 Who funds the re-created escrows? (privacy vs delegation trade-off)

Even if all the above were solved, someone has to **mint tokens into potentially hundreds of new
escrow contracts** on the new rollup. The old escrow contracts held the tokens on the old rollup —
those tokens don't transfer across rollups.

Two options, both bad:

- **Ask each sender (depositor) to fund their own re-created escrows**: each sender must interact
  with every one of their outstanding paylinks individually. A sender who created 20 paylinks needs
  20 transactions. This is terrible UX and likely means most senders won't bother.
- **Delegated funding (relayer/admin mints into escrows on behalf of senders)**: operationally
  simpler, but the relayer must know **which sender** owns **which escrow** and the **amount** in
  each. This leaks privacy — the relayer learns per-user paylink amounts and recipient commitments.
  And the relayer needs to be trusted not to over-mint or mis-allocate.

Neither option is clean. Delegated funding contradicts the privacy goals of the system; per-sender
funding is an unreasonable UX burden for any non-trivial number of outstanding paylinks.

### 2.9 Verification can't be centralized into a single `migrate()` equivalent

For token migration, all verification happens inside a single `migrate()` function on the new L2
bridge contract: App Attest assertion + enrollment membership + identity binding. This works because
`migrate()` is a function call on an existing contract.

For paylinks, the equivalent verification would need to happen **inside the constructor of each new
escrow contract instance**. On Aztec, contract instance creation cannot be initiated from within
another contract the way it can on Ethereum (no `CREATE2`-from-contract pattern). Each escrow is a
standalone deployment.

This means:

- You can't build a single "paylink migration orchestrator" contract that re-creates all escrows in
  a batch.
- Storage proofs + App Attest verification would need to be placed **in each escrow's constructor**,
  meaning every escrow contract flavor (`SendToEmail`, `zkpEscrow`, `twitter_tls`) needs a
  migration-aware constructor variant.
- Each constructor variant must accept old-rollup state proofs, verify them, and reconstruct the
  escrow — tripling the contract surface area and audit burden.

### 2.10 The singleton escrow alternative (and why we didn't choose it)

If paylink escrows were implemented as a **singleton contract** (one contract managing all paylinks
via a mapping, rather than one contract instance per paylink), some migration problems would be
easier: you'd only need to migrate one contract's state, fund one address, and authorize one minter.

We didn't go with the singleton model because it requires the contract's **master nullifying key to
be public** — anyone needs to be able to check whether a paylink note has been nullified (for claim
status) and claim. Exposing the master nullifying key is a security risk: it allows third parties to
compute nullifiers for arbitrary notes in the contract, potentially enabling privacy leaks or
griefing.

This is a fundamental design constraint, not a temporary limitation. Even if we revisited the
singleton model, the nullifying key problem remains.

### 2.11 Orchestration complexity

Even setting aside all the above, the operational flow would be:

1. For each outstanding paylink: query old rollup for escrow state.
2. Verify the escrow state is legitimate (how? storage proofs against unsound state?).
3. Re-deploy a new escrow contract on the new rollup with equivalent state.
4. Authorize the new contract on the new token contract.
5. Fund the new escrow (from where? the tokens are locked in the old escrow on the old rollup).
6. Re-encrypt and re-store the paylink blob with the new contract address.
7. Somehow notify recipients that their links have been updated.

Each step has its own failure modes and trust assumptions. The total surface area is enormous.

### 2.12 Summary: why complete migration doesn't fit our model

| Challenge                                | Severity  | Can it be solved?                                                 |
| ---------------------------------------- | --------- | ----------------------------------------------------------------- |
| Contract addresses change                | Blocking  | Only by re-deploying — which cascades into everything else        |
| Link URLs become stale                   | Blocking  | Only by re-encrypting + redistributing — operationally infeasible |
| Old state is untrustable (soundness bug) | Blocking  | Fundamental conflict with our threat model                        |
| Escrow funding (privacy vs delegation)   | Blocking  | Per-sender = bad UX; delegated = privacy leak                     |
| No centralized migrate() equivalent      | Blocking  | Each escrow flavor needs migration-aware constructor; can't batch |
| Claim proofs may not be reproducible     | High      | Flavor-dependent; no general solution                             |
| Minter permissions for new contracts     | Medium    | Solvable but adds operational complexity                          |
| Sender address mismatch for refunds      | Medium    | Requires redesign or old-state trust                              |
| Singleton model blocked by nullifier key | Design    | Fundamental constraint; can't safely expose master nullifying key |
| Overall orchestration complexity         | Very high | Each paylink is a bespoke migration unit                          |

**Bottom line**: complete paylink migration requires trusting old rollup state, updating links that
are already distributed, re-creating flavor-specific verification setups, and orchestrating
per-paylink contract deployments. Under our threat model (soundness bugs, old state not
trustworthy), this is not viable for v1.

---

## 3. Compromise path: no link migration, no loss of funds

> **TL;DR**: Instead of trying to re-create live paylink escrows on the new rollup, we treat every
> paylink operation as a plain token flow in the local ledger: `constructor()` is an outgoing
> transfer, `claim()` is an incoming transfer for the recipient, and `refund()` is an incoming
> transfer back to the sender. At migration snapshot S, the sender's app checks which of their
> paylinks are still unclaimed (paylink note not nullified by S) and includes those amounts in their
> migratable balance alongside their normal authoritative balance. No escrow contracts are
> re-deployed, no links are updated, no storage proofs are needed. Outstanding links stop working
> after migration — the sender gets their funds back and can re-send on the new rollup if they want.
> It's ugly (recipients lose their pending links), but there is **no loss of funds**, it fits
> cleanly into the existing token migration + local ledger model, and it doesn't require trusting
> old rollup state.

The core insight: **don't migrate the escrow mechanism — migrate the token accounting.**

Paylinks are a UX layer on top of token transfers. From the local ledger's perspective, a paylink
lifecycle is just a sequence of token flows:

```
constructor()  →  tokens leave sender's note set  →  "outgoing"
claim()        →  tokens enter recipient's note set →  "incoming" for recipient
refund()       →  tokens return to sender's note set → "incoming" for sender
```

At migration snapshot `S`, every paylink is in one of three states:

| State at S              | Who has the tokens? | Migration outcome                                          |
| ----------------------- | ------------------- | ---------------------------------------------------------- |
| **Claimed** (before S)  | Recipient           | Recipient migrates their balance (includes claimed tokens) |
| **Refunded** (before S) | Sender              | Sender migrates their balance (includes refunded tokens)   |
| **Unclaimed** (at S)    | Escrow contract     | Sender includes this amount in their migratable balance    |

**No funds are lost.** Unclaimed paylinks simply revert to the sender's migratable balance. The
sender can re-send via a new paylink on the new rollup if they wish.

### 3.1 How unclaimed detection works

The sender's local DB tracks each paylink creation. To determine "unclaimed at S":

- The paylink note's nullifier is deterministic (derived from the note hash + contract secret).
- If the nullifier **does not** exist in the nullifier tree at checkpoint ≤ S, the paylink was
  neither claimed nor refunded → it's unclaimed.
- The sender includes the unclaimed amount in their authoritative migratable balance.

### 3.1.1 Preventing unauthorized recovery of unclaimed funds

Without verification, anyone could claim "I created that paylink" and inflate their migratable
balance. The full stack of checks before crediting an unclaimed paylink back to the sender:

1. **Mined in proven prefix**: the `constructor()` transaction must be mined at checkpoint ≤ S. The
   sender's local DB records `tx_hash` and `checkpoint_number` at creation time.
2. **Authoritative creation**: the `paylink_fund` ledger entry must be backed by an App Attest
   assertion generated at `constructor()` time (see §3.3). This assertion binds
   `(amount, commitment_hash, escrow_contract_address, ...)` to an enrolled device key. If the entry
   isn't authoritative, the unclaimed amount is not recoverable.
3. **Sender identity match**: the paylink note stores
   `sender_hash = Poseidon2([sender.to_field()])`. The sender can prove they created the paylink by
   demonstrating knowledge of the preimage (their old-rollup address). The sender's local DB must
   store the mapping between their old-rollup address and their stable identity (`tpk_m_hash`) to
   tie the paylink creation back to their enrolled `user_id`.
4. **Not nullified**: the paylink note's nullifier does NOT exist in the nullifier tree at
   checkpoint ≤ S (unclaimed check from §3.1).

Steps 1–3 are already satisfied if the sender's app followed the local ledger rules at creation
time. Step 4 is the unclaimed check. No new verification mechanism is needed — it falls out of the
existing model.

### 3.1.2 Claimable window at snapshot — safely ignored

The `from_claimable` / `until_claimable` window is a **contract-level constraint** that governs who
can call `claim()` or `refund()` on the old rollup's escrow contract. Crediting unclaimed funds back
to the sender at migration time is **not a contract interaction** — it's a local ledger accounting
decision. No on-chain `refund()` call happens; the sender doesn't interact with the old escrow
contract at all. The `migrate()` call on the new rollup simply mints the total migratable balance
(which includes unclaimed paylink amounts) without knowledge of paylink claimability windows.

Migration is an extraordinary event — the old rollup is being abandoned. The recipient's ability to
claim on the old rollup ends regardless of the window. The choice is between "sender recovers funds
and can re-send on the new rollup" or "funds are stuck in an abandoned escrow forever." Recovery is
strictly better for all parties.

### 3.2 Local ledger integration (sketch)

New ledger entry types to make paylink accounting explicit:

| Paylink event   | Ledger entry type | Who records it | Balance effect                            |
| --------------- | ----------------- | -------------- | ----------------------------------------- |
| `constructor()` | `paylink_fund`    | Sender         | Sender authoritative balance decreases    |
| `claim()`       | `paylink_claim`   | Recipient      | Recipient authoritative balance increases |
| `refund()`      | `paylink_refund`  | Sender         | Sender authoritative balance increases    |
| Unclaimed at S  | `paylink_recover` | Sender         | Sender migratable balance includes it     |

At migration time:

```
sender_migratable_balance =
    authoritative_final_balance_as_of_S
  + Σ(unclaimed paylink amounts as-of S)
```

### 3.3 Provenance for paylink claims (assertion delivery)

For a paylink `claim()` to be **authoritative** in the recipient's local ledger, the recipient needs
a provenance artifact — similar to how transfer receipts work for normal transfers.

**Primary channel: embed sender assertion in the link payload.**

The paylink URL's encrypted blob is an off-chain artifact with no size constraint. At
`constructor()` time, the sender generates an App Attest assertion over a canonical payload (e.g.
`amount, commitment_hash, flavor, escrow_contract_address, domain_separator`) and includes it in the
encrypted blob. When the recipient claims, they:

1. Extract the sender's assertion from the decrypted link payload.
2. Verify the sender's enrollment via `isEnrolledUser(sender_user_id)` (trusted RPC).
3. Verify the assertion signature under the sender's P-256 key.
4. Record the provenance locally → the claimed note becomes authoritative.

**Fallback channel: private log.**

If technically feasible (sender knows the recipient's tagging key at construction time), the sender
can also emit the assertion via an encrypted private log — same mechanism as transfer receipts. For
"send-to-unknown" paylinks (email, twitter), the sender typically does **not** know the recipient's
Aztec tagging key, so the link payload is the primary channel.

### 3.4 What the sender's local DB must record at `constructor()` time

- `paylink_id` (unique identifier, e.g. derived from escrow contract address or tx hash)
- `amount`
- `escrow_contract_address`
- `paylink_note_hash` (or enough to derive the nullifier for unclaimed detection)
- `tx_hash` and `checkpoint_number`
- `flavor` and recipient commitment (email hash, name hash, etc.)
- The App Attest assertion that was embedded in the link

### 3.5 Input selection policy (authoritative-only)

Following the existing policy in `LOCAL_LEDGER_V1.md` §8.2.1: when funding a paylink
`constructor()`, the app MUST select inputs only from **authoritative** notes. This prevents toxic
funds from flowing through the paylink mechanism.

### 3.6 Paylinks that straddle the migration window

Paylinks have `from_claimable` and `until_claimable` timestamps.

- **Migration happens before `from_claimable`**: paylink was never claimable. Sender recovers via
  migration.
- **Migration happens during claimable window**: the UI freeze at `t0` effectively closes the
  window. Recipient can't claim via the official app after `t0`. Sender recovers via migration.
- **Migration happens after `until_claimable`**: refund was already available. If the sender didn't
  refund before S, the paylink is still "unclaimed" → sender recovers via migration.

In all cases: **unclaimed = migratable for sender.** No special handling needed per time window.

### 3.7 UX implications

- **Sender**: sees unclaimed paylinks reflected in their migratable balance. After migration, they
  can re-send via new paylinks on the new rollup if desired.
- **Recipient**: outstanding paylink URLs stop working after migration. If the sender re-sends, the
  recipient gets a new link. If the paylink was for a specific person (email, name, twitter), the
  sender knows who to re-send to.
- **Communication**: the app should surface "X paylink(s) were unclaimed at migration; funds have
  been returned to your balance" in the post-migration UX.

---

## 4. Known gaps and open questions

These are not blockers for the compromise path but need resolution before implementation.

- **Nullifier check under soundness bug**: to determine "unclaimed at S," we check the nullifier
  tree. Under a soundness bug, an attacker could claim a paylink (bypassing identity verification)
  and the nullifier would appear. The sender sees "claimed" and does not include it in migratable
  balance. The intended recipient never got the tokens. This is the **same "stolen claim" problem**
  as L1 deposits (see `LOCAL_LEDGER_V1.md` §5.0) — an accepted risk in v1's threat model.

- **Concrete DB schema for paylink entries**: the `paylink_fund` / `paylink_claim` / etc. ledger
  entry types need to be specified alongside the existing `LOCAL_LEDGER_V1.md` schema (TBD).

- **Assertion payload format for paylinks**: the canonical bytes for the sender's assertion embedded
  in the link need to be defined (domain separator, field ordering, encoding).

- **Paylink note nullifier derivation**: need to confirm the sender's local DB can derive the
  paylink note's nullifier from information available at `constructor()` time, without needing the
  escrow contract's internal secrets. (Current contracts derive nullifier from the note hash + app
  nullifier key — the sender may need to store the relevant preimage.)

- **Interaction with `claim()` by non-Obsidion clients**: if a recipient claims via a custom client
  (not the Obsidion app), the claim is valid on L2 but the recipient has no local ledger entry. This
  is fine — the sender sees "claimed" and doesn't include it in migration. The recipient's
  non-authoritative note is their problem (same policy as for normal transfers from non-Obsidion
  senders). => This leads to loss of funds for sure, but the probablity of this happening is low, as
  So we can live with it.

---

## 5. Comparison

|                                 | Complete migration                         | Compromise (no-link-migration)                  |
| ------------------------------- | ------------------------------------------ | ----------------------------------------------- |
| **Funds safety**                | No loss (if it works)                      | No loss (unclaimed → sender)                    |
| **Recipient UX**                | Existing links keep working                | Links stop working; sender re-sends             |
| **Sender UX**                   | Transparent                                | Sees unclaimed funds returned; can re-send      |
| **Implementation complexity**   | Very high                                  | Moderate (new ledger types + assertion in link) |
| **Soundness-bug safe?**         | No — requires old rollup state trust       | Yes — same local-DB model as token migration    |
| **Storage proofs needed?**      | Yes (old rollup)                           | No                                              |
| **Link redistribution needed?** | Yes (re-encrypt, re-store, notify)         | No                                              |
| **Works for all flavors?**      | No (expired JWTs, non-reproducible proofs) | Yes (flavor-agnostic)                           |
| **Minter permission changes?**  | Yes (per paylink contract)                 | No                                              |

---

## 6. Recommendation

For v1, go with the **compromise path**. It's not pretty — recipients lose their outstanding links
and senders have to re-send — but it has the right properties:

- **No loss of funds**: unclaimed amounts are recoverable by the sender via migration.
- **No old-state trust**: fits cleanly into the existing soundness-bug threat model.
- **No storage proofs**: avoids dependence on old rollup data availability.
- **Flavor-agnostic**: works identically for email, zkp_name, twitter, and any future flavors.
- **Moderate implementation cost**: extends the existing local ledger model with a few new entry
  types and assertion-in-link delivery.

If there's a compelling argument for complete migration, it would need to address the old-state
trust problem (§2.3) and the link redistribution problem (§2.2) — these are the two hardest
blockers, and neither has an obvious solution under our threat model.

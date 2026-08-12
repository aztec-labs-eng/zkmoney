---
title: Cancel & Retry (alpha)
---
# Cancel & Retry (alpha)

How a user gets out of a stuck Aztec tx, and what alpha actually ships.

## TL;DR

- **Cancel** is a paid, on-chain race: the wallet submits a competing tx that
  shares the original's `tx_nonce`, so only one of the pair can mine.
- Sends, withdrawals, and paylink-creation transactions are all cancellable;
  each persists the data needed to rebuild the same-nonce replacement.
- **Speed Up** is the same primitive applied to a tx that does real work (a
  bumped-fee re-submit of the original payload) instead of a no-op cancel.
- For alpha, only **Cancel** is exposed in the iOS app. The SDK speed-up
  primitives (`proveSpeedUp`, `buildSpeedUpTxRequest`) are kept and
  test-exercised, ready to be re-lit by a future silent auto-retry feature
  (see [§Speed-up in alpha](#speed-up-in-alpha)).

## Why this exists

Sending a tx on Aztec from `wallet-mobile` takes ~20-30s of local proving
plus a 30-60s mining window today (longer when the network is congested).
Without a remediation surface, the user has no way out: Back / force-quit
does not stop the proof, does not stop the submission, gives no signal about
the outcome, and offers no recourse if the tx is stuck in the mempool because
gas spiked.

Cancel maps cleanly to a trad-finance mental model ("I changed my mind").
Speed Up does not — it leaks crypto-native concepts (RBF, fee multipliers,
mempool re-broadcast) that the alpha's neo-bank UX target should hide. The
alpha decision is to ship Cancel as user-facing and defer Speed Up to a
silent backend-driven retry.

## How cancel works on Aztec

Aztec has no native "replace by nonce" mempool semantic. Cancel is
synthesized at the contract level via a deterministic `tx_nonce` nullifier:

```noir
// contracts/alpha/lib/src/utils.nr
pub fn push_tx_nullifier_if_cancellable(
    context: &mut PrivateContext,
    cancellable: bool,
    tx_nonce: Field,
) {
    if cancellable {
        let tx_nullifier = poseidon2_hash_with_separator(
            [tx_nonce],
            DOM_SEP__TX_NULLIFIER,
        );
        context.push_nullifier_unsafe(tx_nullifier);
    }
}
```

Every regular alpha-account `entrypoint{,_with_intent}` call funnels through
this helper with `cancellable=true`. So does `entrypoint_cancel`. Two txs
that share a `tx_nonce` therefore push **bit-identical nullifiers**. Aztec's
nullifier-uniqueness invariant guarantees only one of them can mine — the
other reverts with a duplicate-nullifier rejection.

That's the whole protocol primitive. Cancel is just "submit a competing tx
with the same `tx_nonce` and a bumped fee." Speed Up is the same shape with
a different payload (re-run the original work) and a user-picked multiplier.

### Terminal states of a same-nonce race

Once both legs are in flight, polling resolves to one of four outcomes
(see `TxLifecycleService.classifyRaceTerminal`):

| Outcome                | Meaning                                                              |
| ---------------------- | -------------------------------------------------------------------- |
| `mined-as-original`    | Original mined first; the cancel/speedup leg reverted on collision.  |
| `mined-as-replacement` | Replacement (cancel or speedup) mined first; original reverted.      |
| `already-mined-skip`   | Original was already mined when the wallet probed; no replacement submitted. |
| `both-failed`          | Both legs reverted/dropped (rare — fee market drift, both expired).  |

The classification is **joint** over both legs: per-leg evidence is
non-terminal unless that leg fences the other (a mined-success on either
side fences the other via the nullifier collision). Submit-time
duplicate-nullifier rejection by the node triggers a probe of both receipts
in fence-precedence order before classifying.

## Alpha implementation

### `cancellable=true` is the wallet default

```typescript
// packages/sdk/src/obsidion/ObsidionWallet.ts
protected override cancellableTransactions = true
```

Every wallet-originated runtime tx pushes the nullifier. That includes normal
sends, withdrawals, and paylink creation — withdrawals and paylink-create are
not exceptions to cancellation. `entrypoint_setup` is force-set
`cancellable=false` defensively (the cancel nullifier path is unreachable on
a setup tx anyway). Account-deployment and admin-path `node.sendTx` callers
are out of scope.

### Dedicated `entrypoint_cancel`

Cancel could reuse `entrypoint`, but the cheaper path is a purpose-built
variant on `ObsidionAccountAlpha`:

```noir
// contracts/alpha/alpha_account/src/main.nr
fn entrypoint_cancel(
    fee_method: u8,
    fee_call: FunctionCall,
    tx_nonce: Field,
    ovsk_m_hi: Field, ovsk_m_lo: Field,
    tsk_m_hi: Field,  tsk_m_lo: Field,
) {
    assert_is_initialized_private(self.context);
    handle_recovery_fee(self.context, self.address, fee_method, fee_call);
    verify_master_key_ownership(self.address, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo);
    push_tx_nullifier_if_cancellable(self.context, true, tx_nonce);
}
```

Three properties make this cheap:

- **No app payload.** The body emits the nullifier and pays the fee. No
  `execute_calls`.
- **No Schnorr/WebAuthn.** Auth is master-key knowledge — the same canonical
  check `recover_account` uses. The user can cancel from any client that
  holds the master secret keys without the original passkey. (See the
  [Recovery section of README.md](./README.md#recovery) for the
  derivation and security argument; cancel reuses the same primitive.)
- **FPC fee path only.** `handle_recovery_fee` covers fee setup; the rest
  of the kernel work is just the nullifier push.

Speed Up does NOT use this entrypoint — it executes real work, so it goes
through the regular `entrypoint` with the same payload + bumped fee.

### `PendingTxStore` — the persistence backbone

To rebuild a cancel tx after a cold launch, the wallet needs the original's
`tx_nonce`, fee setup call, fee options, and execution payload. These are
persisted by `PendingTxStore` keyed by `txHash`:

The canonical record type lives in the SDK; front-core's `PendingTxStore`
implements the SDK-defined persistence interface rather than owning a second
shape:

```typescript
// packages/sdk/src/obsidion/pending/types.ts
type TxKind =
  | "send"
  | "withdraw"
  | "paylink-create"
  | "cancel"
  | "speedup"

interface PendingTxRecord {
  txHash: string
  txNonce: Fr               // load-bearing — produces the colliding nullifier
  from: AztecAddress
  executionPayload: ExecutionPayload
  feeOptions: FeeOptions
  feeSetupCall?: FunctionCall  // FPC fee setup snapshot for cancel rebuild
  expiresAtMs: number       // per-tx TTL, capped at MAX_TX_LIFETIME (24h)
  submittedAt: number
  kind: TxKind
  paylinkCiphertext?: string
}
```

| Runtime           | Backing store                                                  |
| ----------------- | -------------------------------------------------------------- |
| Mobile (iOS)      | `AsyncStorageAdapter` wrapped by `EncryptedStorageAdapter` (AES-256-GCM, MSK-derived). Records are encrypted at rest because `executionPayload` reveals recipient + amount. |
| Web / Node / tests | `InMemoryPendingTxStore` (Map; non-persistent).                |

The wallet writes the record from inside `ObsidionWallet.sendTx` immediately
around `node.sendTx` — persistence is enforced by construction, not by every
caller. Records past `expiresAtMs` are filtered on read and swept by
`TxLifecycleService.expireAndTerminalize`.

### `proveCancel` — read, probe, prove

```typescript
// packages/sdk/src/obsidion/ObsidionWallet.ts
public async proveCancel(originalTxHash: string): Promise<
  | { skipped: "already-mined" }
  | { provenCancelTx: ProvenTx; cancelTxHash: string }
>
```

Single-arg surface: the SDK reads the persisted record, probes the node,
bumps the fee, resolves master-key scalars, builds the
`entrypoint_cancel` request, and proves it. The caller (`TxLifecycleService.startRace`)
owns submission.

Five things worth calling out:

1. **R6 pre-mine probe is skip-only-on-positive-mined.** Only an explicit
   `receipt.isMined() === true` short-circuits to `skipped: "already-mined"`.
   RPC errors, `undefined` receipts, dropped status, and tx-not-found shapes
   all proceed to prove. With `CANCEL_VISIBLE_THRESHOLD_MS = 0`, the node
   may not yet have observed the original — those errors must not block
   the cancel.
2. **Auto 2.5× fee bump.** Cancel is binary (no user fee picker). The
   wallet deep-clones `gasSettings` and scales `maxFeesPerGas` and
   `maxPriorityFeesPerGas` by 2.5×, ceiling-rounded via `GasFees.mul`.
3. **Empty priority is pinned to bumped max.** Aztec's mempool RBF gates
   on `priorityFee = min(maxFee, maxPriority)`. If the original carried
   empty priority fees, scaling them by 2.5× still yields zero and the
   mempool rejects the cancel as un-replaceable. The wallet detects empty
   priority and pins it to the bumped max so the cancel actually wins.
4. **`feeSetupCall` is reused, not re-resolved.** The persisted record
   carries the FPC fee setup `FunctionCall` snapshot, since
   `walletFeePaymentMethod` is a runtime instance dropped at encode time.
5. **Master-key scalars come from a `MasterKeyProvider`.** Mobile injects
   `MobileMasterKeyProvider` (process-lifetime cached, biometric-gated on
   first read). Without a provider, `proveCancel` rejects with
   `MasterKeyProviderRequired`.

### `TxLifecycleService` — joint-state polling

After `proveCancel` returns, the activity-row hook calls
`TxLifecycleService.startRace(originalTxHash, kind, provenTx, multiplier)`:

```typescript
// packages/front-core/src/core/services/transactions/TxLifecycleService.ts
async startRace(
  originalTxHash: string,
  kind: "cancel" | "speedup",
  provenReplacementTx: ProvenReplacementTx | undefined,
  multiplier: number,
): Promise<TxRaceRecord>
```

The service:

- Persists a `TxRaceRecord` keyed by `originalTxHash` to `TxRaceStorage`.
- Calls `node.sendTx` for the replacement leg (or skips, if `proveCancel`
  returned `already-mined`).
- Polls both legs' receipts and resolves to one of the four terminal states
  above. Submit-time duplicate-nullifier rejection triggers an immediate
  probe of both receipts in fence-precedence order.
- On cold launch (and on `AppState → 'active'`), `resumeAll()` walks the
  union of `TxRaceStorage` and `PendingTxStore` and reattaches one poller
  per non-terminal `originalTxHash`.

Once a terminal state lands, the activity row renders the matching
`TxRaceTerminalPill`:

| Cancel terminal pill copy                                      | Outcome                  |
| -------------------------------------------------------------- | ------------------------ |
| "Payment cancelled"                                            | `mined-as-replacement`   |
| "Payment went through. Cancellation didn't make it in time."   | `mined-as-original`      |
| "Already confirmed — nothing to cancel"                        | `already-mined-skip`     |
| "Both attempts failed"                                         | `both-failed`            |

### UI gating

```typescript
// packages/front-core/src/core/services/transactions/constants.ts
export const CANCEL_VISIBLE_THRESHOLD_MS = 0
```

Cancel is shown immediately on any non-terminal activity row — no "give the
original a chance first" delay. The user needs out-now, not after a wait;
the worst case is a wasted fee paid for a tx that would have mined anyway,
which is acceptable for alpha. The send screen does NOT offer a cancel
button after submission — once `node.sendTx` accepts, the app returns to
home and on-chain remediation lives in activity / tx history.

Cross-row mutex: while any local prove is active
(`provingProgress.getCurrentOperationContext() !== undefined`), all
activity-row Cancel buttons render disabled with copy that depends on the
current operation's state.

### Off-chain cancel (send screen)

Separate from the on-chain race, the send/paylink/withdraw screens also
expose an **off-chain cancel** during the ~20-30s of local
simulation/witness-gen/proving. That cancel:

- Suspends the local prove rather than aborting it (cooperative
  AbortSignal at phase boundaries; no mid-JSI interruption).
- Parks the resulting `ProvenTx` in a single in-memory slot for ~60s, so a
  follow-up `sendTx` with identical encoded `(executionPayload, feeOptions, txNonce)`
  can reuse the parked promise and skip re-proving.
- Does not write to `PendingTxStore` — activity rows do not appear until
  actual `node.sendTx` succeeds.

This is purely local — no on-chain tx, no fee. It only applies to the local
proving window; once `node.sendTx` is called, the only remediation is the
on-chain activity-row cancel.

## Speed-up in alpha

Speed-up is **not user-facing in alpha**. The decision came from a
brainstorm on 2026-05-06:

- Aztec mainnet alpha will not be congested. Speed Up's product utility
  (RBF for fee races) is near-zero in the alpha window.
- The "Speed Up" affordance leaks crypto-native mental models that conflict
  with the wallet's neo-bank UX target. Cancel survives because cancel maps
  to a real trad-finance intent ("I changed my mind"). Speed-up does not.
- A future **auto-retry** feature is planned: after the original finishes
  proving, the app will silently prove a near-identical same-nonce tx with a
  higher fee and send it to a backend for safekeeping. The backend monitors
  the mempool and broadcasts it only if the original remains unmined beyond
  the configured delay (the original product sketch used 10 minutes). The
  user never sees a fee multiplier or a retry button and is not asked for
  Face ID again.

The full UI surface — SwiftUI button + sheet, RN hook action, bridge
fields, visibility flags, threshold constant — was removed in the
speed-up UI removal refactor (2026-05-06).

What was **kept**, ready for auto-retry:

- `ObsidionWallet.proveSpeedUp(originalTxHash, multiplier)` — same
  read/probe/prove shape as `proveCancel`, but uses the regular
  `entrypoint` with the original payload and a user-picked multiplier
  (1.5× / 2× / 3×).
- `buildSpeedUpTxRequest` — pure helper, no PXE/node IO.
- `TxLifecycleService.startRace(kind: "speedup")` arm and the shared
  race-infrastructure scaffolding (`TxRaceStorage`, `withProvingScope`,
  `claimRaceInPrep` / `releaseRaceInPrep`).
- SDK unit + testnet smoke tests
  (`packages/sdk/test/obsidion-wallet/speedup-tx-request.test.ts`,
  `packages/sdk/test/testnet/speedup-tx.testnet.test.ts`) keep the
  primitives exercised in CI between now and auto-retry landing.

The kept SDK methods carry a breadcrumb comment naming the future use, so
they don't get gardened away as orphan dead code.

### What auto-retry will look like

Out of scope for alpha, but the SDK keeps enough that the future feature
should be a thin wrapper:

1. After the initial transaction finishes proving, the app silently queues a
   near-identical, same-nonce speed-up build/prove in the background using the
   same `proveSpeedUp` primitive with a default multiplier (e.g. 2×). It is
   non-interactive and must not require another Face ID prompt.
2. The proven speed-up tx is encrypted and shipped to a backend retry
   service for safekeeping alongside the original tx hash and a "resubmit if
   unmined after N seconds" policy. The original product sketch used 10
   minutes; the production threshold remains a policy decision.
3. If the original mines first, the backend drops the speed-up. If not,
   the backend submits the speed-up; the on-chain nullifier collision
   (the same primitive Cancel uses) ensures only one mines.
4. The user sees nothing — no fee multiplier picker, no retry button,
   just a tx that lands quickly even on a contested network.

The activity-row UI flow that previously rendered speed-up race terminal
pills will be re-introduced in non-user-facing form (toasts, silent
re-renders) when auto-retry lands; the exhaustive switch branches over
`ActivityTxLegKind` will gain a `.speedup` arm again.

## File map

| Concern                          | Path                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------ |
| Cancel nullifier emission        | `packages/contracts/contracts/alpha/lib/src/utils.nr` (`push_tx_nullifier_if_cancellable`) |
| Cancel entrypoint                | `packages/contracts/contracts/alpha/alpha_account/src/main.nr` (`entrypoint_cancel`)       |
| `cancellable=true` plumbing      | `packages/sdk/src/obsidion/alpha/account/ObsidionAccountEntrypoint.ts`                     |
| Cancel TS request builder        | `packages/sdk/src/obsidion/cancel/buildCancelTxRequest.ts`                                 |
| `proveCancel` / `proveSpeedUp`   | `packages/sdk/src/obsidion/ObsidionWallet.ts`                                              |
| Pending-tx persistence interface | `packages/sdk/src/obsidion/pending/types.ts`                                               |
| Encrypted persistent store       | `packages/front-core/src/core/services/pending-tx/PendingTxStore.ts`                       |
| Joint-state polling              | `packages/front-core/src/core/services/transactions/TxLifecycleService.ts`                 |
| Mobile master-key provider       | `packages/mobile/wallet-mobile/src/platform/passkey/MobileMasterKeyProvider.ts`            |
| Activity-row cancel hook         | `packages/mobile/wallet-mobile/src/hooks/useActivityRowRemediation.ts`                     |
| Cancel UI threshold              | `packages/front-core/src/core/services/transactions/constants.ts`                          |

## See also

- [README.md](./README.md) — the unified Obsidion account reference:
  `ObsidionAccountAlpha` contract, the secret-key/passkey model, and
  master-key recovery (`entrypoint_cancel` reuses the same auth primitive).

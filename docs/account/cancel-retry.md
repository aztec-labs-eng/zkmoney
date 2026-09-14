---
title: Cancel (alpha)
---
# Cancel (alpha)

How a stuck Aztec tx can be got out of: the contract primitive and the SDK machinery built on it.

## TL;DR

- **Cancel** is a paid, on-chain race: the wallet submits a competing tx that
  shares the original's `tx_nonce`, so only one of the pair can mine.
- Sends, withdrawals, and paylink-creation transactions are all cancellable. The SDK records the
  data needed to rebuild each same-nonce replacement.
- **Cancel is not exposed in the web wallet.** The contract entrypoint and the
  SDK's `proveCancel` exist and are test-exercised; the wallet wires no
  master-key provider or persistent pending-tx store for them and shows no
  cancel control.

## Why this exists

Sending a tx on Aztec takes tens of seconds of local proving plus a 30-60s
mining window today (longer when the network is congested). Without a
remediation surface, the user has no way out: closing the tab does not stop
the proof, does not stop the submission, gives no signal about the outcome,
and offers no recourse if the tx is stuck in the mempool because gas spiked.

Cancel maps cleanly to a trad-finance mental model ("I changed my mind").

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
with the same `tx_nonce` and a bumped fee."

### Terminal states of a same-nonce race

Once both legs are in flight, polling resolves to one of four outcomes
(see `TxLifecycleService.classifyRaceTerminal`):

| Outcome                | Meaning                                                              |
| ---------------------- | -------------------------------------------------------------------- |
| `mined-as-original`    | Original mined first; the cancel leg reverted on collision.          |
| `mined-as-replacement` | The cancel tx mined first; original reverted.                        |
| `already-mined-skip`   | Original was already mined when the wallet probed; no replacement submitted. |
| `both-failed`          | Both legs reverted/dropped (rare — fee market drift, both expired).  |

The classification is **joint** over both legs: per-leg evidence is
non-terminal unless that leg fences the other (a mined-success on either
side fences the other via the nullifier collision). Submit-time
duplicate-nullifier rejection by the node triggers a probe of both receipts
in fence-precedence order before classifying.

## Implementation

### `cancellable=true` is the wallet default

```typescript
// packages/sdk/src/obsidion/ObsidionWallet.ts
protected override cancellableTransactions = true
```

Normal sends, withdrawals, and paylink creation use `cancellable=true` and
push the nullifier. `entrypoint_setup` uses `cancellable=false` because the
cancel nullifier path is unreachable on a setup tx. Account-deployment and
administrative `node.sendTx` callers are out of scope.

### Dedicated `entrypoint_cancel`

Cancel could reuse `entrypoint`, but the cheaper path is a purpose-built
variant on `ObsidionAccountAlpha`:

```noir
// contracts/alpha/alpha_account/src/main.nr
fn entrypoint_cancel(
    fee_call: FunctionCall,
    tx_nonce: Field,
    ovsk_m_hi: Field, ovsk_m_lo: Field,
    tsk_m_hi: Field,  tsk_m_lo: Field,
) {
    assert_is_initialized_private(self.context);
    handle_cancel_fee(self.context, self.address, fee_call);
    verify_master_key_ownership(self.address, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo);
    push_tx_nullifier_if_cancellable(self.context, true, tx_nonce);
}
```

Three properties make this cheap:

- **No app payload.** The body emits the nullifier and pays the fee. No
  `execute_calls`.
- **No Schnorr/WebAuthn.** Auth is master-key knowledge. The user can cancel
  from any client that holds the master secret keys without the original
  passkey. (See the [Cancel section of README.md](./README.md#cancel-and-retry)
  for the derivation and security argument.)
- **FPC fee path only.** `handle_cancel_fee` executes the FPC call, which
  must nominate the fee payer — the account never pays a cancel itself. The
  rest of the kernel work is just the nullifier push.

### `PendingTxStore` — pending transaction storage

To rebuild a cancel tx after a reload, the wallet needs the original's
`tx_nonce`, fee setup call, fee options, and execution payload. These are
defined by the SDK's canonical record type; front-core's `PendingTxStore`
implements the SDK persistence interface over an injected storage adapter and
keys records by `txHash`:

```typescript
// packages/proving-progress/src/race.ts
export type TxKind =
  | "send"
  | "withdraw"
  | "paylink-create"
  | "paylink-claim"
  | "paylink-refund"
  | "cancel"

// packages/sdk/src/obsidion/pending/types.ts
import type { TxKind } from "@obsidion/proving-progress"

interface PendingTxRecord {
  txHash: string
  txNonce: Fr               // required to produce the colliding nullifier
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

| Runtime                          | Backing store                                                                                                                                                                     |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web wallet, Node, tests          | `InMemoryPendingTxStore` (Map; non-persistent) — the `ObsidionWallet` default when no store is injected. Records do not survive a reload, so a cancel can only target a tx sent in this page's lifetime. |
| A runtime that wires cancel      | front-core's `PendingTxStore` over an `EncryptedStorageAdapter` (AES-256-GCM, MSK-derived). Records must be encrypted at rest because `executionPayload` reveals recipient + amount. |

The SDK writes the record from inside `ObsidionWallet.sendTx` immediately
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
`entrypoint_cancel` request, and proves it. The caller owns submission through
`TxLifecycleService.startRace`; the web wallet has no such caller today.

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
5. **Master-key scalars come from a `MasterKeyProvider`.** The provider
   derives `ovsk`/`tsk` from the MSK the auth service holds. The web wallet
   injects none, so `proveCancel` rejects there with
   `MasterKeyProviderRequired`; wiring cancel means supplying one.

### `TxLifecycleService` — joint-state polling

After `proveCancel` returns, the caller invokes
`TxLifecycleService.startRace(originalTxHash, provenTx, feeMultiplier)`:

```typescript
// packages/front-core/src/core/services/transactions/TxLifecycleService.ts
async startRace(
  originalTxHash: string,
  provenReplacementTx?: ProvenReplacementTx,
  feeMultiplier?: number,
  options?: { replacementTxHashOverride?: string },
): Promise<void>
```

The service:

- Persists a `TxRaceRecord` keyed by `originalTxHash` to `TxRaceStorage`.
- Calls `node.sendTx` for the replacement leg (or skips, if `proveCancel`
  returned `already-mined`).
- Polls both legs' receipts and resolves to one of the four terminal states
  above. Submit-time duplicate-nullifier rejection triggers an immediate
  probe of both receipts in fence-precedence order.
- On start, `resumeAll()` walks the union of `TxRaceStorage` and
  `PendingTxStore` and reattaches one poller per non-terminal
  `originalTxHash`.

A UI that renders the race shows one of four terminal states: cancelled
(`mined-as-replacement`), went through before the cancel landed
(`mined-as-original`), already confirmed so nothing to cancel
(`already-mined-skip`), and both attempts failed (`both-failed`).

### UI gating

```typescript
// packages/front-core/src/core/services/transactions/constants.ts
export const CANCEL_VISIBLE_THRESHOLD_MS = 0
```

The intended policy for a cancel control: show it immediately on any
non-terminal activity row — no "give the original a chance first" delay.
The user needs out-now, not after a wait; the worst case is a wasted fee
paid for a tx that would have mined anyway. A send screen should not offer
a cancel after submission; once `node.sendTx` accepts, on-chain remediation
belongs in activity / tx history. While any local prove is active
(`provingProgress.getCurrentOperationContext() !== undefined`), cancel
controls must be disabled: the SDK's cancel path proves, and only one prove
runs at a time.

### Off-chain cancel (during proving)

Separate from the on-chain race, the SDK supports an **off-chain cancel**
during the local simulation/witness-gen/proving window
(`suspendCurrentProve`). That cancel:

- Aborts the local prove (cooperative AbortSignal at phase boundaries). The
  in-flight proving step drains in the background and its result is
  discarded, so a retry proves from scratch.
- Does not write to `PendingTxStore` — a pending record appears only once
  `node.sendTx` succeeds.

This is purely local — no on-chain tx, no fee. It only applies to the local
proving window; once `node.sendTx` is called, the only remediation is the
on-chain cancel.

## File map

| Concern                          | Path                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------ |
| Cancel nullifier emission        | `packages/contracts/contracts/alpha/lib/src/utils.nr` (`push_tx_nullifier_if_cancellable`) |
| Cancel entrypoint                | `packages/contracts/contracts/alpha/alpha_account/src/main.nr` (`entrypoint_cancel`)       |
| `cancellable=true` handling      | `packages/sdk/src/obsidion/alpha/account/ObsidionAccountEntrypoint.ts`                     |
| Cancel TS request builder        | `packages/sdk/src/obsidion/cancel/buildCancelTxRequest.ts`                                 |
| `proveCancel`                    | `packages/sdk/src/obsidion/ObsidionWallet.ts`                                              |
| Pending-tx persistence interface | `packages/sdk/src/obsidion/pending/types.ts`                                               |
| Encrypted persistent store       | `packages/front-core/src/core/services/pending-tx/PendingTxStore.ts`                       |
| Joint-state polling              | `packages/front-core/src/core/services/transactions/TxLifecycleService.ts`                 |
| Cancel UI threshold              | `packages/front-core/src/core/services/transactions/constants.ts`                          |

## See also

- [README.md](./README.md) — the unified Obsidion account reference:
  `ObsidionAccountAlpha` contract, the secret-key/passkey model, and the
  master-key check `entrypoint_cancel` authenticates with.

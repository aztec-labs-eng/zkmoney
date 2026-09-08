// Vendored from `@oxide/oxide-client/l2_operations.ts` (upstream
// `vendor/oxide/yarn-project/oxide-client/src/l2_operations.ts`), with three
// local edits:
//   1. `Operation` carries a new `kind: 'outerCall'` variant for cross-
//      contract flows (paylink deposit / claim / refund) that ride the
//      same TEE choreography as a direct token transfer. Mirrors the
//      colleague's upstream PR (`ch/paylinkInterface`, commit `300e8ac`).
//   2. The `submit()` function and its local `buildOperationCall` helper
//      are NOT vendored. Our dispatch path is `buildTeeOperation` in
//      `services/teeOperation.ts`; callers provide their own
//      `buildOperationCall` closure (which knows how to handle the new
//      `outerCall` variant).
//   3. `L2SubmitContext.paymentMethod` is kept. Upstream removed it (oxide
//      #434 — every oxide tx pays from its sender's bridged fee juice);
//      obsidion txs pay via FPCs, and `buildTeeOperation` threads this
//      field into the sim + send fee options.
//
// `SubmitResult` mirrors the upstream shape (including the colleague's
// `offchainEffects` + `offchainMessages` additions) so external consumers
// of the type stay portable.
import type { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import type { AuthWitness } from "@aztec/aztec.js/authorization"
import type { ContractFunctionInteraction, OffchainMessage } from "@aztec/aztec.js/contracts"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { Wallet } from "@aztec/aztec.js/wallet"
import type { OffchainEffect, TxReceipt } from "@aztec/stdlib/tx"

import type { SignTokenOperationOutput, TokenOperation } from "@oxide/oxide-lib/types.js"
import type { BenchmarkFlow } from "@obsidion/core/types"

/**
 * Wallet + node + fee context shared across submissions.
 */
export interface L2SubmitContext {
  wallet: Wallet
  node: AztecNode
  /** Absent → the sender pays from its own fee-juice balance. Local divergence — see header. */
  paymentMethod?: FeePaymentMethod
  /**
   * Time-perf benchmark correlation key (docs/plans/2026-06-03-001). Set ONLY
   * on the benchmark path; when present (and the flag is on), the staged
   * finalizer built by `buildTeeOperation` contributes the TEE leg (the
   * `enclave` phase) to the `benchmarkRegistry` under this id so it
   * correlates with the prove leg from `sendTx`. Inert otherwise.
   */
  operationId?: string
  /** Flow tag for the TEE leg's benchmark sample (paired with `operationId`). */
  benchmarkFlow?: BenchmarkFlow
}

/**
 * One contract call within a submission's operation list. The `transfer` /
 * `withdraw` variants map to `OxideTokenContract` methods directly; the
 * `outerCall` variant carries an arbitrary outer-contract interaction whose
 * nested call into the token contract emits the offchain effects the TEE
 * signs over.
 */
export type Operation =
  | {
      kind: "transfer"
      /** Owner of the notes being spent. Equals the batch `from`, OR a delegating owner whose
       *  authwit (keyed by `authwitNonce`) authorizes the caller. */
      from: AztecAddress
      to: AztecAddress
      amount: bigint
      /** Salt for the `#[authorize_once]` authwit hash on delegated calls. Zero when
       *  `from` is the caller itself. */
      authwitNonce?: Fr
      /** `transfer`'s passthrough blob (see `services/transferMeta.ts`). Zero-filled when absent. */
      meta?: Fr[]
    }
  | {
      kind: "withdraw"
      /** Owner of the notes being spent. Equals the batch `from`, OR a delegating owner whose
       *  authwit (keyed by `authwitNonce`) authorizes the caller. */
      from: AztecAddress
      l1Recipient: EthAddress
      amount: bigint
      /** User-funded amount deducted from `amount` at L1 settlement to pay the withdrawal
       *  processor. The wallet passes `WITHDRAW_PROCESSOR_TIP` from `@obsidion/core/constants`. */
      processorTip: bigint
      /** User-funded amount deducted from `amount` at L1 settlement to pay the prover whose proof
       *  first made the withdrawal consumable. obsidion is compat-only — callers pass `0n`. */
      proverTip: bigint
      /** Salt for the `#[authorize_once]` authwit hash on delegated calls. Zero when
       *  `from` is the caller itself. */
      authwitNonce?: Fr
      /** `withdraw`'s passthrough blob (see `services/withdrawMeta.ts`). Zero-filled when absent. */
      meta?: Fr[]
    }
  | {
      /**
       * Arbitrary outer-contract call that internally invokes one or more of the token's spending
       * methods (transfer / withdraw). Use for cross-contract flows (paylink escrow deposit / claim /
       * refund, etc.) that need to ride the same TEE choreography as a direct transfer: seed +
       * strict-mode capsules, real / dummy signature capsules, `publish_da` with TEE-signed
       * required-nullifiers and notes.
       *
       * The TEE only sees the offchain effects (insertions / nullifications / withdrawals) the nested
       * token call emits; it neither knows nor cares about the outer contract. `args.tokenContract` is
       * still the token contract — used by `collectAccountingEffects` (filtering by token address) and
       * by capsule slot derivation. A nested `withdraw` is collected and signed like a direct one
       * (paylink `claim_to_l1` relies on this). Only `deposits` need explicit wiring, via
       * `resolveDepositSpendMetadata`.
       *
       * This variant carries no `from` field — the kernel-level batch sender is the only
       * identity, and the nested token call enforces its own `from == msg_sender()` via authwit
       * or contract-as-sender semantics.
       */
      kind: "outerCall"
      interaction: ContractFunctionInteraction
      /** Auth witnesses for the outer call (e.g. the token transfer authwit when the outer
       *  contract spends the sender's notes via the token's `_validate_from_private` authwit
       *  fallback). */
      authwits?: AuthWitness[]
      /** Extra account scopes the simulation and real send need to resolve keys for, beyond the
       *  batch `from`. Necessary when the outer contract owns notes / emits offchain deliveries
       *  to itself (e.g. a paylink escrow): without the outer contract's address in scope, PXE's
       *  key-validation oracle can't find the contract-owned keys and `simulateTx` rejects with
       *  `Key validation request denied: no scoped account has a key with hash ...`. */
      additionalScopes?: AztecAddress[]
    }

export interface SubmitResult {
  receipt: TxReceipt
  /** Fully hydrated and signed operation for this token (notes, withdrawals, deposits, etc.). */
  tokenOperation: TokenOperation
  /** TEE signatures, indexed in operation order. */
  signOutput: SignTokenOperationOutput
  /** Offchain effects returned from the dispatched batch (mirrors the AztecJS `send()` shape). */
  offchainEffects: OffchainEffect[]
  /** Offchain messages returned from the dispatched batch. */
  offchainMessages: OffchainMessage[]
}

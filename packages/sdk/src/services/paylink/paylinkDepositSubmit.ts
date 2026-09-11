import type { BatchCall, Contract, ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import type { AuthWitness } from "@aztec/aztec.js/authorization"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { assertNotCancelled } from "../../obsidion/cancel/abort.js"
import { type MethodOptions } from "../ServiceBase.js"
import {
  type BuildTeeOperationSendOpts,
  buildTeeOperation,
  requireSpendMetadataResolver,
} from "../teeOperation.js"
import { resolveFeePaymentMethod } from "../helpers/feeResolution.js"
import type { DepositSpendMetadataResolver, SpendMetadataResolver } from "../../oxide/index.js"
import { buildOperationCall as paylinkOuterCallBuilder } from "./paylinkClaimSubmit.js"

/**
 * Ingredients returned by {@link prepareDepositSubmit}. The caller —
 * `PaylinkService.createPaylinkContract` — wraps `batchCall` in a trivial
 * `initFn` and dispatches via `this.sendAndWait(initFn, ..., { silent: true })`,
 * then reads the paylink ciphertext (for the shareable URL) from the
 * `sentTx` promise's `offchainMessages`. `sendAndWait` sends with `NO_WAIT`,
 * so `sentTx` resolves as soon as the tx is submitted (post-`aztecNode.sendTx`,
 * pre-mining) — create returns the link without blocking on the receipt. The
 * `silent` flag keeps this behavior-neutral vs. the old direct-`sendTx` path
 * (no lifecycle/status emits).
 *
 * `sendOpts.additionalScopes` contains the paylink instance address (PXE
 * needs it during sim AND submit for the paylink-owned offchain message
 * emit).
 *
 * `sendOpts.finalize` MUST reach `wallet.sendTx` — the TEE pipeline (sign +
 * capsule assembly + `publish_da`) lives in the finalizer, and the
 * simulation-shape payload alone mines without DA attestation, silently
 * dropping the deposited note at PXE discovery. `sendAndWait` forwards it
 * (`finalize: init.sendOpts?.finalize` in `ServiceBase`), so routing through
 * the shared seam preserves it.
 */
export interface PreparedDepositSubmit {
  batchCall: BatchCall
  sendOpts: BuildTeeOperationSendOpts
}

/**
 * Shared preparation helper for `PaylinkService.createPaylinkContract`.
 * Wraps `buildTeeOperation` with the `outerCall` op variant so the inner
 * `transfer(sender, paylink, amount)` triggered by the
 * noir `deposit` initializer ships with the TEE capsules required for
 * `validate_note` to accept the paylink-owned balance note.
 *
 * Cancel gates (two-gate design):
 *   - Gate #1 (THIS helper, pre-buildTeeOperation): if the caller flagged
 *     cancellation while we were waiting on async setup (artifact load,
 *     authwit construction, etc.), bail before assembling the staged batch.
 *     (`buildTeeOperation` no longer simulates or signs — the single sim and
 *     the TEE sign both happen inside `wallet.sendTx`, so the expensive work
 *     this gate used to head off now sits behind Gate #2 instead.)
 *   - Gate #2 (caller, pre-`sendAndWait`): mirrors the gate every other
 *     dispatch path uses (`sendToken`, `exitToL1Private`, `claimPaylink`,
 *     `refundPaylink`). Closes the post-prep / pre-dispatch window — the last
 *     seam before sim + TEE sign + prove start inside `wallet.sendTx`.
 *
 * A cancel arriving after gate #2 is still honored up to the passkey sign:
 * `isCancelled` threads through `sendAndWait` into `wallet.sendTx`, whose
 * pre-sign guard (before `createAuthWit`) aborts before the OS sheet. Two narrow
 * residuals remain, both inherent and pre-existing: a tiny post-sign,
 * pre-proving-scope window, and the un-abortable OS sheet once it is up.
 *
 * The nullified note belongs to the SENDER (deposit transfers
 * `sender -> paylink`), so the spend-metadata resolver is the caller-
 * supplied `options.resolveSpendMetadata` (sender-owned notes), NOT the
 * paylink-flavoured one `preparePaylinkClaimSubmit` builds for the
 * claim/refund path.
 */
export async function prepareDepositSubmit(args: {
  wallet: ObsidionWallet
  node: AztecNode
  sender: AztecAddress
  teeSigner: TeeSigner
  tokenContract: Contract
  depositInteraction: ContractFunctionInteraction
  /** Batched after the deposit, for an escrow that is funded and spent in one transaction. */
  claimInteraction?: ContractFunctionInteraction
  paylinkInstance: ContractInstanceWithAddress
  authwit: AuthWitness
  options?: MethodOptions<{
    resolveSpendMetadata?: SpendMetadataResolver
    /** Metadata for deposits the funding pull may spend. */
    resolveDepositSpendMetadata?: DepositSpendMetadataResolver
  }>
}): Promise<PreparedDepositSubmit> {
  const {
    wallet,
    node,
    sender,
    teeSigner,
    tokenContract,
    depositInteraction,
    paylinkInstance,
    authwit,
    options,
  } = args

  // Gate #1: cancel before assembling the staged batch (sim + TEE sign now
  // happen later, inside `wallet.sendTx`).
  assertNotCancelled(options)

  const feePaymentMethod = await resolveFeePaymentMethod(options, undefined, wallet, sender)
  const resolveSpendMetadata = requireSpendMetadataResolver(
    options ?? {},
    "PaylinkService.createPaylinkContract",
  )

  const { batchCall, sendOpts } = await buildTeeOperation(
    {
      wallet,
      node,
      paymentMethod: feePaymentMethod,
      // Benchmark correlation (U3) — create's TEE-op assembly runs here,
      // eagerly, before `createPaylinkContract`'s trivial `sendAndWait`
      // initFn; the enclave roundtrip itself happens later, inside `sendTx`'s
      // finalizer. Inert unless the flag + a caller operationId are both set.
      operationId: options?.operationId,
      benchmarkFlow: options?.kind,
    },
    sender,
    {
      tokenContract,
      signer: teeSigner,
      operations: [
        {
          kind: "outerCall",
          interaction: depositInteraction,
          authwits: [authwit],
          additionalScopes: [paylinkInstance.address],
        },
        // The invoice escrow claims what it just funded, in the same transaction: the claim spends
        // the note the deposit created, so both calls ride one TEE choreography.
        ...(args.claimInteraction
          ? [
              {
                kind: "outerCall" as const,
                interaction: args.claimInteraction,
                additionalScopes: [paylinkInstance.address],
              },
            ]
          : []),
      ],
      buildOperationCall: paylinkOuterCallBuilder,
      resolveSpendMetadata,
      resolveDepositSpendMetadata: options?.resolveDepositSpendMetadata,
    },
  )

  // Return the simulation-shape `BatchCall` (+ send sidecar incl. the
  // staged-execution `finalize`) unsent. The caller wraps it in an `initFn`
  // for `this.sendAndWait(..., { silent: true })`, which performs the
  // `BatchCall.send({ ...mergedSendOptions, wait: NO_WAIT })` — routing
  // through `wallet.sendTx`, whose single internal simulation feeds the
  // finalizer (TEE sign + capsule assembly + `publish_da`). Mirrors
  // `preparePaylinkClaimSubmit`'s `{ batchCall, sendOpts }`-via-initFn shape.
  return { batchCall, sendOpts }
}

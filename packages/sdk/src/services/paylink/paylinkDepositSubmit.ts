import type { Contract, ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import type { AuthWitness } from "@aztec/aztec.js/authorization"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import type { ExecutionPayload } from "@aztec/stdlib/tx"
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
import type { SpendMetadataResolver } from "../../oxide/index.js"
import { buildOperationCall as paylinkOuterCallBuilder } from "./paylinkClaimSubmit.js"

/**
 * Ingredients returned by {@link prepareDepositSubmit}. The caller —
 * `PaylinkService.createPaylinkContract` — passes `executionPayload` to
 * `wallet.sendTx` directly with `wait: NO_WAIT`, then reads the paylink
 * ciphertext (for the shareable URL) from the send result's
 * `offchainMessages` (aztec.js `OffchainOutput`). NO_WAIT lets create return
 * the link as soon as the tx is submitted, without blocking on mining.
 *
 * `sendOpts.additionalScopes` contains the paylink instance address (PXE
 * needs it during sim AND submit for the paylink-owned offchain message
 * emit).
 */
export interface PreparedDepositSubmit {
  executionPayload: ExecutionPayload
  sendOpts: BuildTeeOperationSendOpts
}

/**
 * Shared preparation helper for `PaylinkService.createPaylinkContract`.
 * Wraps `buildTeeOperation` with the `outerCall` op variant so the inner
 * `transfer_private_to_private(sender, paylink, amount)` triggered by the
 * noir `deposit` initializer ships with the TEE capsules required for
 * `validate_note` to accept the paylink-owned balance note.
 *
 * Cancel gates (two-gate design):
 *   - Gate #1 (THIS helper, pre-buildTeeOperation): if the caller flagged
 *     cancellation while we were waiting on async setup (artifact load,
 *     authwit construction, etc.), bail before paying for sim + TEE sign.
 *   - Gate #2 (caller, pre-`wallet.sendTx`): mirrors the gate every other
 *     dispatch path uses (`sendToken`, `exitToL1Private`, `claimPaylink`,
 *     `refundPaylink`). Closes the post-prep / pre-dispatch window.
 *
 * Residual race: a cancel that arrives between gate #2 and `wallet.sendTx`'s
 * internal dispatch (proving / node submit) won't be honored — this is the
 * same race every other TEE dispatch path tolerates, and is acknowledged
 * here rather than papered over.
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
  paylinkInstance: ContractInstanceWithAddress
  authwit: AuthWitness
  options?: MethodOptions<{ resolveSpendMetadata?: SpendMetadataResolver }>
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

  // Gate #1: cancel before sim + TEE sign.
  assertNotCancelled(options)

  const feePaymentMethod = await resolveFeePaymentMethod(options, undefined, wallet, sender)
  const resolveSpendMetadata = requireSpendMetadataResolver(
    options ?? {},
    "PaylinkService.createPaylinkContract",
  )

  const { batchCall, sendOpts } = await buildTeeOperation(
    { wallet, node, paymentMethod: feePaymentMethod },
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
      ],
      buildOperationCall: paylinkOuterCallBuilder,
      resolveSpendMetadata,
    },
  )

  // Convert the simulation-shape BatchCall into an ExecutionPayload so the
  // caller can pass it to `wallet.sendTx` directly (and read the ciphertext
  // from the send result's `offchainMessages`). `batchCall.request({ fee })`
  // merges the FPC fee setup call into the payload exactly as the legacy
  // single-interaction request did (verified at
  // `aztec.js/src/contract/batch_call.ts:31-40`).
  //
  // The caller MUST pass `sendOpts.finalize` through to `wallet.sendTx` —
  // the TEE pipeline (sign + capsule assembly + publish_da) lives in the
  // finalizer, and the simulation-shape payload alone mines without DA
  // attestation, silently dropping the deposited note at PXE discovery.
  const executionPayload = await batchCall.request({ fee: sendOpts.fee })

  return { executionPayload, sendOpts }
}

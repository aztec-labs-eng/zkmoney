/**
 * Pure helper that builds a `TxExecutionRequest` targeting the obsidion alpha
 * account contract's `entrypoint_cancel(...)` private function (U5a).
 *
 * The cancel entrypoint authenticates by master-key knowledge — there is no
 * Schnorr signature, no app payload, no `execute_calls` beyond the FPC fee
 * call. Callers (today: `ObsidionWallet.proveCancel`) feed in:
 *   - the `txNonce` of the original tx (load-bearing — produces the SAME
 *     cancellation nullifier so original-or-cancel collide on first to mine),
 *   - the BUMPED `FeeOptions` (caller multiplies by the cancel multiplier
 *     before calling — this helper does NOT bump, only encodes),
 *   - the master-key components (ovsk_m, tsk_m) needed by the on-chain
 *     `verify_master_key_ownership` check.
 *
 * The helper is intentionally pure (no PXE/node IO) so it can be unit-tested
 * without a sandbox. `ObsidionWallet.proveCancel` does the IO (read pending
 * record, R6 receipt probe, run prove inside `withProvingScope`).
 *
 * Mirrors the ABI shape of `recover_account` from `recovery.ts` since both
 * use the same master-key-knowledge auth pattern + FPC-fee-only call shape.
 * The Noir variant ships in U5b's contract changes (already merged); the
 * artifact at `packages/contracts/src/artifacts/ObsidionAccountAlpha.ts`
 * exposes:
 *   entrypoint_cancel(fee_method: u8, fee_call: FunctionCall, tx_nonce: Field,
 *                     ovsk_m_hi: Field, ovsk_m_lo: Field,
 *                     tsk_m_hi: Field, tsk_m_lo: Field)
 */

import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  type FunctionAbi,
  type FunctionCall,
  FunctionSelector,
  encodeArguments,
} from "@aztec/stdlib/abi"
import { HashedValues, TxContext, TxExecutionRequest } from "@aztec/stdlib/tx"
import type { ChainInfo } from "@aztec/entrypoints/interfaces"
import type { FeeOptions } from "@aztec/wallet-sdk/base-wallet"

/**
 * Master-key components needed by `entrypoint_cancel`'s
 * `verify_master_key_ownership(...)` check on-chain.
 *
 * Identical shape to the existing `recover_account` derivation: ovsk_m and
 * tsk_m are decomposed to `(hi, lo)` field pairs since the on-chain helper
 * takes them as 4 separate Field arguments rather than as Grumpkin scalars.
 *
 * The only legitimate origin for these scalars is the wallet master secret
 * key passed through `deriveMasterOutgoingViewingSecretKey` and
 * `sha512ToGrumpkinScalar([msk, DomainSeparator.TSK_M])` respectively (see
 * `recovery.ts` for the canonical derivation).
 */
export interface MasterKeyScalars {
  readonly ovsk: { hi: Fr; lo: Fr }
  readonly tsk: { hi: Fr; lo: Fr }
}

/**
 * Provider abstraction for the master-key components. The SDK does NOT
 * import the mobile auth code; mobile wires up a concrete provider (e.g.
 * `MobileAlphaAuthMasterKeyProvider`) at wallet construction. Tests pass a
 * fake provider with deterministic scalars.
 *
 * Two methods, one each for ovsk and tsk, so an implementation may cache /
 * biometric-gate the underlying secret-key load independently if desired.
 */
export interface MasterKeyProvider {
  getOvsk(): Promise<{ hi: Fr; lo: Fr }>
  getTsk(): Promise<{ hi: Fr; lo: Fr }>
}

export interface BuildCancelTxRequestParams {
  /** Sender (origin) — the alpha account contract address. */
  readonly from: AztecAddress
  /** Reuse the original tx's `tx_nonce` so the nullifier domains collide. */
  readonly txNonce: Fr
  /** Already bumped (e.g. 2.5x) by the caller. We only encode here. */
  readonly fee: FeeOptions
  /**
   * Pre-resolved FPC fee setup `FunctionCall`. Pass this when the record
   * came from persistent storage (where `walletFeePaymentMethod` is
   * dropped on encode). When undefined, falls back to
   * `fee.walletFeePaymentMethod?.getExecutionPayload()` for the legacy
   * test path that hands a live runtime `FeeOptions` directly.
   */
  readonly feeSetupCall?: FunctionCall
  /** Master-key components — caller resolves them before calling us. */
  readonly masterKey: MasterKeyScalars
  /** Chain info used to populate `TxContext` (chainId, version). */
  readonly chainInfo: ChainInfo
}

/**
 * Build a `TxExecutionRequest` for `entrypoint_cancel`.
 *
 * Encodes the args in the order required by the Noir ABI:
 *   [fee_method, fee_call, tx_nonce, ovsk_m_hi, ovsk_m_lo, tsk_m_hi, tsk_m_lo]
 *
 * Implementation notes:
 *   - The `fee_method` arg is the integer `accountFeePaymentMethodOptions`
 *     enum from the merged FeeOptions (mirrors recover_account's fee_method).
 *   - The `fee_call` struct mirrors `authwit::entrypoint::function_call::FunctionCall`
 *     and is built from the FIRST call in the FPC payment method's
 *     `getExecutionPayload()` output. FPC payment methods always emit
 *     exactly one fee call (see `ObsidionFeeJuicePaymentMethod` etc.). When
 *     no `walletFeePaymentMethod` is set (e.g. tests), encodes the empty
 *     fee call sentinel — the on-chain entrypoint then expects the kernel-
 *     level fee path to handle payment.
 *   - No `cancellable` boolean — `entrypoint_cancel` IS the cancellation,
 *     so the `push_tx_nullifier_if_cancellable(true, ...)` is hard-coded
 *     in the Noir body.
 */
export async function buildCancelTxRequest(
  params: BuildCancelTxRequestParams,
): Promise<TxExecutionRequest> {
  const { from, txNonce, fee, masterKey, chainInfo } = params

  // 1) Resolve the FPC fee call (if any) to the encoded `FunctionCall` struct.
  const feeMethodInt = fee.accountFeePaymentMethodOptions ?? 0
  let encodedFeeCall: EncodedFeeCall
  const extraHashedArgs: HashedValues[] = []

  // Prefer the pre-resolved snapshot from `PendingTxRecord.feeSetupCall`;
  // fall back to the live runtime path for legacy callers/tests that pass
  // a live `FeeOptions` with `walletFeePaymentMethod` still attached.
  const feeSetupCall =
    params.feeSetupCall ??
    (await fee.walletFeePaymentMethod?.getExecutionPayload())?.calls?.[0]
  if (feeSetupCall) {
    const feeCallArgsHashed = await HashedValues.fromArgs(feeSetupCall.args)
    extraHashedArgs.push(feeCallArgsHashed)
    encodedFeeCall = {
      args_hash: feeCallArgsHashed.hash,
      function_selector: feeSetupCall.selector,
      target_address: feeSetupCall.to,
      is_public: feeSetupCall.type === "public",
      hide_msg_sender: feeSetupCall.hideMsgSender,
      is_static: feeSetupCall.isStatic,
    }
  } else {
    encodedFeeCall = EMPTY_ENCODED_CALL
  }

  // 2) Encode the entrypoint args in order.
  const abi = ENTRYPOINT_CANCEL_ABI as unknown as FunctionAbi
  const args = [
    feeMethodInt,
    encodedFeeCall,
    txNonce,
    masterKey.ovsk.hi,
    masterKey.ovsk.lo,
    masterKey.tsk.hi,
    masterKey.tsk.lo,
  ]
  const encodedArgs = encodeArguments(abi, args)
  const selector = await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)
  const entrypointHashedArgs = await HashedValues.fromArgs(encodedArgs)

  const txContext = new TxContext(
    Number(chainInfo.chainId.toBigInt()),
    Number(chainInfo.version.toBigInt()),
    fee.gasSettings,
  )

  return TxExecutionRequest.from({
    origin: from,
    functionSelector: selector,
    firstCallArgsHash: entrypointHashedArgs.hash,
    txContext,
    argsOfCalls: [...extraHashedArgs, entrypointHashedArgs],
    authWitnesses: [],
    capsules: [],
    salt: Fr.random(),
  })
}

// ============================================================================
// ABI types — mirrors `recovery.ts`'s shape, with a different parameter list.
// ============================================================================

interface EncodedFeeCall {
  args_hash: Fr
  function_selector: FunctionSelector
  target_address: AztecAddress
  is_public: boolean
  hide_msg_sender: boolean
  is_static: boolean
}

const EMPTY_ENCODED_CALL: EncodedFeeCall = {
  args_hash: Fr.ZERO,
  function_selector: FunctionSelector.fromField(new Fr(0)),
  target_address: AztecAddress.ZERO,
  is_public: false,
  hide_msg_sender: false,
  is_static: false,
}

const FIELD_PARAM = { kind: "field" } as const

const FEE_METHOD_PARAM = {
  kind: "integer",
  sign: "unsigned",
  width: 8,
} as const

const FUNCTION_CALL_TYPE = {
  kind: "struct",
  path: "authwit::entrypoint::function_call::FunctionCall",
  fields: [
    { name: "args_hash", type: { kind: "field" } },
    {
      name: "function_selector",
      type: {
        kind: "struct",
        path: "authwit::aztec::protocol_types::abis::function_selector::FunctionSelector",
        fields: [{ name: "inner", type: { kind: "integer", sign: "unsigned", width: 32 } }],
      },
    },
    {
      name: "target_address",
      type: {
        kind: "struct",
        path: "authwit::aztec::protocol_types::address::AztecAddress",
        fields: [{ name: "inner", type: { kind: "field" } }],
      },
    },
    { name: "is_public", type: { kind: "boolean" } },
    { name: "hide_msg_sender", type: { kind: "boolean" } },
    { name: "is_static", type: { kind: "boolean" } },
  ],
} as const

const ENTRYPOINT_CANCEL_PARAMS = [
  { name: "fee_method", type: FEE_METHOD_PARAM },
  { name: "fee_call", type: FUNCTION_CALL_TYPE },
  { name: "tx_nonce", type: FIELD_PARAM },
  { name: "ovsk_m_hi", type: FIELD_PARAM },
  { name: "ovsk_m_lo", type: FIELD_PARAM },
  { name: "tsk_m_hi", type: FIELD_PARAM },
  { name: "tsk_m_lo", type: FIELD_PARAM },
] as const

const BASE_ABI_PROPS = {
  functionType: "private" as const,
  isInitializer: false,
  isInternal: false,
  isStatic: false,
  isOnlySelf: false,
  returnTypes: [] as never[],
  errorTypes: {} as Record<string, never>,
}

const ENTRYPOINT_CANCEL_ABI = {
  name: "entrypoint_cancel",
  ...BASE_ABI_PROPS,
  parameters: ENTRYPOINT_CANCEL_PARAMS,
} as const

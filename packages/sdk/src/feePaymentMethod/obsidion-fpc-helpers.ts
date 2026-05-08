/**
 * Helpers for ObsidionFPC gas calibration and sponsored transactions.
 *
 * The calibration system works by measuring two entrypoints:
 *
 *   1. `calibrate(call, user)` — dispatches the sponsored function with no
 *      FPC overhead (no ZK verification, no nullifier, no fee payer setup).
 *   2. `sponsor_call_zk(call, user, ...)` — the full sponsor path with ZK
 *      proof verification, nullifier push, and fee payer setup.
 *
 * The delta `sponsor_call_zk - calibrate` is the fixed FPC overhead, pinned
 * in `fpc-gas-constants.ts` and validated by `test/fpc/fpcOverhead.test.ts`.
 */

import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionCall, FunctionType } from "@aztec/stdlib/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import { computeVarArgsHash, computeCalldataHash } from "@aztec/stdlib/hash"
import { computeInnerAuthWitHash, type AuthWitness } from "@aztec/stdlib/auth-witness"
import { ExecutionPayload, HashedValues } from "@aztec/stdlib/tx"
import { DefaultEntrypoint } from "@aztec/entrypoints/default"
import type { ObsidionFPCContract } from "@obsidion/contracts"
import {
  FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PUBLIC,
  FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PUBLIC,
  FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PRIVATE,
  FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PRIVATE,
} from "./fpc-gas-constants.js"

/**
 * Minimal interface for the wallet parameter. Matches the properties exposed
 * by `ObsidionWallet` / `ObsidionWalletTest` without creating a circular
 * import from the feePaymentMethod directory back to obsidion/.
 */
interface FPCWallet {
  pxe: {
    simulateTx(txRequest: any, opts: any): Promise<any>
  }
  node: {
    getNodeInfo(): Promise<{ l1ChainId: number; rollupVersion: number }>
    getCurrentMinFees(): Promise<GasFees>
  }
  createAuthWit(
    signer: AztecAddress,
    intent: { consumer: AztecAddress; innerHash: Fr } | { caller: AztecAddress; call: FunctionCall },
  ): Promise<AuthWitness>
  sendTx(payload: ExecutionPayload, opts: any): Promise<any>
}

/**
 * Converts a TS FunctionCall to the Noir FunctionCall struct shape expected
 * by ObsidionFPC's `sponsor_call_zk` and `calibrate` methods.
 *
 * Public calls hash [selector, ...args] as calldata; private calls hash
 * just args.
 */
export async function buildNoirFunctionCall(call: FunctionCall) {
  const isPublic = call.type === FunctionType.PUBLIC
  const argsHash = isPublic
    ? await computeCalldataHash([call.selector.toField(), ...call.args])
    : await computeVarArgsHash(call.args)
  return {
    args_hash: argsHash,
    function_selector: call.selector.toField(),
    hide_msg_sender: call.hideMsgSender,
    is_static: call.isStatic,
    target_address: call.to,
    is_public: isPublic,
  }
}

/**
 * Builds HashedValues for the sponsored call's extra hashed args, so the
 * oracle can look up the full args during execution.
 */
export async function buildExtraHashedArgs(call: FunctionCall): Promise<HashedValues[]> {
  const isPublic = call.type === FunctionType.PUBLIC
  if (isPublic) {
    return [await HashedValues.fromCalldata([call.selector.toField(), ...call.args])]
  }
  return [await HashedValues.fromArgs(call.args)]
}

/**
 * Returns the gas overhead that `sponsor_call_zk` adds on top of the
 * calibrated sponsored function gas.
 *
 * `hasPublicCall` reflects the whole tx's pricing regime: pass `true` iff
 * the sponsored call (or anything in its transitive execution) enqueues a
 * public phase.
 */
export function fpcSponsorZkOverhead(hasPublicCall: boolean): { daGas: number; l2Gas: number } {
  return {
    daGas: hasPublicCall
      ? FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PUBLIC
      : FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PRIVATE,
    l2Gas: hasPublicCall
      ? FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PUBLIC
      : FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PRIVATE,
  }
}

/**
 * Measures a sponsored function's standalone gas by simulating the FPC's
 * admin-only `calibrate` entrypoint. Pure simulation — no on-chain state
 * changes, no fees.
 *
 * Bypasses wallet.simulateTx (which rejects NO_FROM) by building the
 * TxExecutionRequest manually via DefaultEntrypoint and calling
 * pxe.simulateTx directly.
 */
export async function calibrateObsidionFPC(params: {
  fpcContract: ObsidionFPCContract
  wallet: FPCWallet
  sampleCall: FunctionCall
  userAddress: AztecAddress
  operatorAddress: AztecAddress
  fpcAddress: AztecAddress
  authWitnesses?: AuthWitness[]
}): Promise<{ daGas: number; l2Gas: number; hasPublicCall: boolean }> {
  const {
    fpcContract,
    wallet,
    sampleCall,
    userAddress,
    operatorAddress,
    fpcAddress,
    authWitnesses = [],
  } = params

  const noirCall = await buildNoirFunctionCall(sampleCall)
  const calibrateInteraction = fpcContract.methods.calibrate(noirCall, userAddress)

  const calibrateCall = await calibrateInteraction.getFunctionCall()
  const calibrateArgsHash = await computeVarArgsHash(calibrateCall.args)
  const innerHash = await computeInnerAuthWitHash([
    calibrateCall.selector.toField(),
    calibrateArgsHash,
  ])
  const calibrateAuthwit = await wallet.createAuthWit(operatorAddress, {
    consumer: fpcAddress,
    innerHash,
  })

  const sponsoredAuthwit = await wallet.createAuthWit(userAddress, {
    caller: fpcAddress,
    call: sampleCall,
  })

  const interactionWithAuth = calibrateInteraction.with({
    authWitnesses: [calibrateAuthwit, sponsoredAuthwit, ...authWitnesses],
    extraHashedArgs: await buildExtraHashedArgs(sampleCall),
  })

  const payload = await interactionWithAuth.request()
  const entrypoint = new DefaultEntrypoint()
  const nodeInfo = await wallet.node.getNodeInfo()
  const chainInfo = {
    chainId: new Fr(nodeInfo.l1ChainId),
    version: new Fr(nodeInfo.rollupVersion),
  }
  const gasSettings = GasSettings.forEstimation({
    maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
  })
  const txRequest = await entrypoint.createTxExecutionRequest(payload, gasSettings, chainInfo)

  const simulated = await wallet.pxe.simulateTx(txRequest, {
    simulatePublic: true,
    skipTxValidation: true,
    skipFeeEnforcement: true,
    scopes: [userAddress, fpcAddress, operatorAddress],
  })

  const hasPublicCall =
    typeof simulated.publicInputs?.numberOfPublicCallRequests === "function"
      ? simulated.publicInputs.numberOfPublicCallRequests() > 0
      : false

  return {
    daGas: Number(simulated.gasUsed.totalGas.daGas),
    l2Gas: Number(simulated.gasUsed.totalGas.l2Gas),
    hasPublicCall,
  }
}

/**
 * Sends a sponsored call through the ObsidionFPC via `sponsor_call_zk`.
 *
 * `gasLimits` should be the total gas (calibrated + overhead). The caller
 * is responsible for computing this via `calibrateObsidionFPC` +
 * `fpcSponsorZkOverhead`.
 */
export async function sendObsidionSponsoredCallZk(params: {
  fpcContract: ObsidionFPCContract
  wallet: FPCWallet
  sponsoredCall: FunctionCall
  userAddress: AztecAddress
  fpcAddress: AztecAddress
  certChainVkey: Fr[]
  certChainProof: Fr[]
  grumpkinPkX: Fr
  grumpkinPkY: Fr
  rootCaHash: Fr
  tpkMHash: Fr
  signature: number[]
  date: number
  txIndex: number
  gasLimits: { daGas: number; l2Gas: number }
  authWitnesses?: AuthWitness[]
}) {
  const {
    fpcContract,
    wallet,
    sponsoredCall,
    userAddress,
    fpcAddress,
    certChainVkey,
    certChainProof,
    grumpkinPkX,
    grumpkinPkY,
    rootCaHash,
    tpkMHash,
    signature,
    date,
    txIndex,
    gasLimits,
    authWitnesses = [],
  } = params

  const noirCall = await buildNoirFunctionCall(sponsoredCall)

  const sponsoredAuthwit = await wallet.createAuthWit(userAddress, {
    caller: fpcAddress,
    call: sponsoredCall,
  })

  const gasSettings = GasSettings.fallback({
    gasLimits: new Gas(gasLimits.daGas, gasLimits.l2Gas),
    maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
  })

  const interaction = fpcContract.methods
    .sponsor_call_zk(
      noirCall,
      userAddress,
      certChainVkey,
      certChainProof,
      grumpkinPkX,
      grumpkinPkY,
      rootCaHash,
      tpkMHash,
      signature,
      date,
      txIndex,
    )
    .with({
      authWitnesses: [sponsoredAuthwit, ...authWitnesses],
      extraHashedArgs: await buildExtraHashedArgs(sponsoredCall),
    })

  const payload = await interaction.request()
  const payloadWithFeePayer = new ExecutionPayload(
    payload.calls,
    payload.authWitnesses,
    payload.capsules,
    payload.extraHashedArgs,
    fpcAddress,
  )

  return wallet.sendTx(payloadWithFeePayer, {
    from: undefined,
    additionalScopes: [userAddress, fpcAddress],
    fee: { gasSettings },
  })
}

import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import {
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
  PROOF_FIELD_COUNT,
  VKEY_FIELD_COUNT,
} from "@obsidion/core/constants"
import {
  CLAIM_FPC_GATE_FUNCTIONS,
  claimFpcPolicySponsorsAnyCall,
  type ClaimFpcGateKind,
  type ClaimFpcPolicy,
} from "../claimSponsoredCall.js"
import { deriveClaimFpcGasBudgets } from "./claimFpcGasBudgets.js"
import {
  MAX_WITHDRAWAL_RECOVERY_CHUNKS,
  privateSideEffectGas,
  registrationGateEffects,
  WITHDRAWAL_RECOVERY_CHUNKS,
  worstWithdrawMarginal,
} from "./claimFpcGasModel.js"
import type { ClaimFpcMeasuredTx } from "./claimFpcGasTable.js"

export type SponsorableCall = Pick<FunctionCall, "name"> & {
  args?: readonly unknown[]
  recoveryChunks?: number
}

export const CLAIM_FPC_BATCH_CAPS: ClaimFpcMeasuredTx = {
  daGas: CLAIM_FPC_MAX_BATCH_DA_GAS,
  l2Gas: CLAIM_FPC_MAX_BATCH_L2_GAS,
}

const MARGINAL_BY_FUNCTION: Record<string, keyof ReturnType<typeof deriveClaimFpcGasBudgets>> = {
  authorize_intents: "mAuth",
  gift_voucher: "mGift",
  notify_sipa_recipient: "mSipaNotify",
  announce: "mLinkAnnounce",
  post: "mNoticeboardPost",
  broadcast_l1_operation_2k: "mL1Operation",
  broadcast_l1_operation_4k: "mL1Operation4k",
  broadcast_l1_operation_pair_2k: "mL1OperationPair",
  publish_da: "mPublishDa",
  transfer: "mTransfer",
  withdraw: "mWithdraw",
  deposit: "mPaylinkDeposit",
  claim: "mPaylinkClaim",
  refund: "mPaylinkClaim",
  claim_to_l1: "mPaylinkClaimToL1",
  claim_with_withdrawal: "mPaylinkClaimWithWithdrawal",
}

const GATE_MARGINAL: Record<ClaimFpcGateKind, ClaimFpcMeasuredTx> = {
  nameClaim: { daGas: 0, l2Gas: 0 },
  registration: privateSideEffectGas(registrationGateEffects()),
  none: { daGas: 0, l2Gas: 0 },
}

export function claimFpcGateMarginal(name: string): ClaimFpcMeasuredTx | undefined {
  return name in CLAIM_FPC_GATE_FUNCTIONS ? GATE_MARGINAL[name as ClaimFpcGateKind] : undefined
}

const carriesZkJwt = (call: SponsorableCall): boolean =>
  (call.args?.length ?? 0) >= VKEY_FIELD_COUNT + PROOF_FIELD_COUNT
const isEmailClaim = (call: SponsorableCall): boolean => call.name === "claim" && carriesZkJwt(call)

let cached: ReturnType<typeof deriveClaimFpcGasBudgets> | undefined
const budgets = () => (cached ??= deriveClaimFpcGasBudgets())

export function claimFpcCallGas(call: SponsorableCall): ClaimFpcMeasuredTx {
  if (call.name === "withdraw") return withdrawCallGas(call.recoveryChunks)
  if (call.name === "claim_to_l1" && carriesZkJwt(call)) {
    return budgets().mPaylinkEmailClaimToL1
  }
  const key = isEmailClaim(call) ? "mPaylinkEmailClaim" : MARGINAL_BY_FUNCTION[call.name]
  if (!key) {
    throw new Error(
      `ClaimFPC has no per-call gas budget for "${call.name}", so a per-call policy cannot ` +
        "sponsor it. Budgeted calls: " +
        Object.keys(MARGINAL_BY_FUNCTION).join(", "),
    )
  }
  return budgets()[key]
}

function withdrawCallGas(recoveryChunks = WITHDRAWAL_RECOVERY_CHUNKS): ClaimFpcMeasuredTx {
  if (recoveryChunks > MAX_WITHDRAWAL_RECOVERY_CHUNKS) {
    throw new Error(
      `ClaimFPC budgets a withdraw at ${MAX_WITHDRAWAL_RECOVERY_CHUNKS} recovery chunks, ` +
        `not ${recoveryChunks}`,
    )
  }
  return worstWithdrawMarginal(Math.max(recoveryChunks, WITHDRAWAL_RECOVERY_CHUNKS))
}

export function claimFpcBatchGas(calls: SponsorableCall[]): ClaimFpcMeasuredTx {
  return calls.reduce<ClaimFpcMeasuredTx>(
    (total, call) => {
      const marginal = claimFpcGateMarginal(call.name) ?? claimFpcCallGas(call)
      return { daGas: total.daGas + marginal.daGas, l2Gas: total.l2Gas + marginal.l2Gas }
    },
    { ...budgets().base },
  )
}

export function claimFpcDeclaredGas(
  policy: ClaimFpcPolicy,
  calls: SponsorableCall[],
): ClaimFpcMeasuredTx {
  return claimFpcPolicySponsorsAnyCall(policy) ? CLAIM_FPC_BATCH_CAPS : claimFpcBatchGas(calls)
}

export function claimFpcSponsoredFee(
  policy: ClaimFpcPolicy,
  calls: SponsorableCall[],
): {
  gasSettings: { gasLimits: Gas; teardownGasLimits: Gas; maxFeesPerGas: GasFees }
} {
  const gas = claimFpcDeclaredGas(policy, calls)
  return {
    gasSettings: {
      gasLimits: new Gas(gas.daGas, gas.l2Gas),
      teardownGasLimits: Gas.empty(),
      maxFeesPerGas: new GasFees(policy.maxFeePerGas, policy.maxFeePerGas),
    },
  }
}

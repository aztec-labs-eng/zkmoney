import type { Contract, ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Capsule, ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact, FunctionCall } from "@aztec-labs/stdlib/abi"
import type { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { createLogger } from "@aztec-labs/foundation/log"
import { buildSeedCapsule } from "@oxide/oxide-client/capsules.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { WithdrawalFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { withdrawalRecoveryChunks } from "../../oxide/withdrawal/plainWithdrawal.js"
import type { PlainWithdrawalContext } from "../../oxide/withdrawal/plainWithdrawal.js"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type {
  Operation,
  SpendMetadataResolver,
  DepositSpendMetadataResolver,
} from "../../oxide/index.js"
import type { FinalizedPayload, PayloadFinalizer } from "../../obsidion/stagedExecution.js"
import {
  MAX_SPONSORED_CALLS,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  type ClaimFpcGateWitness,
  type ClaimFpcPolicy,
  type ClassWitnessInput,
} from "../../feePaymentMethod/index.js"
import {
  encodeFinalizationRequests,
  assertTeeBatchWithdrawals,
  buildTeeBatchCalls,
  dedupeByAddressString,
  signTeeBatch,
  simulationFinalizationData,
  type OperationCallBuilder,
} from "./teeOperation.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { BenchmarkFlow } from "@obsidion/core/types"
import { benchmarkRegistry } from "../../obsidion/benchmark/benchmarkRegistry.js"
import { readTimingBenchFlag } from "../../obsidion/proving-progress-helpers.js"

const log = createLogger("wallet-sdk:sponsored-tee-operation")

async function toCallAndCapsules(
  interaction: ContractFunctionInteraction,
): Promise<{ call: FunctionCall; capsules: Capsule[] }> {
  const payload = await interaction.request()
  return { call: payload.calls[0]!, capsules: payload.capsules ?? [] }
}

export interface SponsoredTeeOperationArgs {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  railId: number
  policy: ClaimFpcPolicy
  user: AztecAddress
  intentsAccount?: AztecAddress
  tokenContract: Contract
  signer: RegisteredTeeSigner
  operations: Operation[]
  buildOperationCall: OperationCallBuilder
  resolveSpendMetadata?: SpendMetadataResolver
  resolveDepositSpendMetadata?: DepositSpendMetadataResolver
  additionalScopes?: AztecAddress[]
  operationClassWitnesses: (ClassWitnessInput | undefined)[]
  accountCall?: { call: FunctionCall; classWitness: ClassWitnessInput }
  teeUnsignedInteractions?: ContractFunctionInteraction[]
  expectedWithdrawalAmount?: bigint
  plainWithdrawal?: PlainWithdrawalContext
  intentHashes?: Fr[]
  combinedAuthWitness?: AuthWitness
  gate?: ClaimFpcGateWitness
}

export interface SponsoredTeeOperationResult {
  payload: ExecutionPayload
  sendOpts: {
    additionalScopes: AztecAddress[]
    finalize: PayloadFinalizer
    fee: ReturnType<typeof claimFpcSponsoredFee>
  }
}

const SPONSOR_DEPS = { buildClaimSponsorPayload, buildClaimSubscribePayload, claimFpcSponsoredFee }

export async function buildSponsoredTeeOperation(
  ctx: {
    wallet: ObsidionWallet
    node: AztecNode
    operationId?: string
    benchmarkFlow?: BenchmarkFlow
  },
  args: SponsoredTeeOperationArgs,
  deps: typeof SPONSOR_DEPS = SPONSOR_DEPS,
): Promise<SponsoredTeeOperationResult> {
  const { node } = ctx
  const timingBench = readTimingBenchFlag() && ctx.operationId !== undefined
  const { fpcAddress, fpcArtifact, user, tokenContract, operations, operationClassWitnesses } = args
  if (operations.length === 0) {
    throw new Error("buildSponsoredTeeOperation called with no operations")
  }
  const declared = assertTeeBatchWithdrawals(operations, args.plainWithdrawal)
  for (const op of operations) {
    if (op.kind === "outerCall" && op.authwits?.length) {
      throw new Error(
        "sponsored TEE operations must not carry per-op authwits — intents ride the FPC intent capsule",
      )
    }
  }

  const additionalScopes = dedupeByAddressString([
    ...(args.additionalScopes ?? []),
    ...operations.flatMap((op) =>
      op.kind === "outerCall" && op.additionalScopes ? op.additionalScopes : [],
    ),
  ])

  const assembleSponsored = async (
    opCapsules: Capsule[],
    finalizationData: WithdrawalFinalizationData[],
    publishDa?: ContractFunctionInteraction,
  ): Promise<{ payload: ExecutionPayload; innerCalls: FunctionCall[] }> => {
    const { operationCalls, tail } = await buildTeeBatchCalls({
      tokenContract,
      operations,
      buildOperationCall: args.buildOperationCall,
      capsules: opCapsules,
      teeUnsignedInteractions: args.teeUnsignedInteractions ?? [],
      declared,
      finalizationData,
    })
    const innerCalls: FunctionCall[] = []
    const classWitnesses: (ClassWitnessInput | undefined)[] = []
    const capsules: Capsule[] = []
    const push = async (
      interaction: ContractFunctionInteraction,
      classWitness?: ClassWitnessInput,
    ) => {
      const { call, capsules: callCapsules } = await toCallAndCapsules(interaction)
      innerCalls.push(call)
      classWitnesses.push(classWitness)
      capsules.push(...callCapsules)
    }
    if (args.accountCall) {
      innerCalls.push(args.accountCall.call)
      classWitnesses.push(args.accountCall.classWitness)
    }
    for (let i = 0; i < operationCalls.length; i++) {
      await push(operationCalls[i]!, operationClassWitnesses[i])
    }
    for (const interaction of [...tail, ...(publishDa ? [publishDa] : [])]) await push(interaction)
    if (innerCalls.length + (publishDa ? 0 : 1) > MAX_SPONSORED_CALLS) {
      throw new Error(
        `sponsored TEE batch would need ${
          innerCalls.length + (publishDa ? 0 : 1)
        } calls; the FPC dispatches at most ${MAX_SPONSORED_CALLS}`,
      )
    }
    const common = {
      fpcAddress,
      fpcArtifact,
      railId: args.railId,
      policy: args.policy,
      user,
      intentsAccount: args.intentsAccount,
      innerCalls,
      classWitnesses,
      intentHashes: args.intentHashes,
      combinedAuthWitness: args.combinedAuthWitness,
      extraCapsules: dedupeCapsules([...opCapsules, ...capsules]),
    }
    const payload = args.gate
      ? await deps.buildClaimSubscribePayload({ ...common, gate: args.gate })
      : await deps.buildClaimSponsorPayload(common)
    return { payload, innerCalls }
  }

  const seedCapsule = buildSeedCapsule(tokenContract.address)
  const { payload, innerCalls } = await assembleSponsored(
    [seedCapsule],
    simulationFinalizationData(declared),
  )

  const finalize: PayloadFinalizer = async (simResult): Promise<FinalizedPayload> => {
    const signed = await signTeeBatch({
      node,
      tokenContract,
      signer: args.signer,
      simResult,
      seedCapsule,
      declared,
      resolveSpendMetadata: args.resolveSpendMetadata,
      resolveDepositSpendMetadata: args.resolveDepositSpendMetadata,
      expectedWithdrawalAmount: args.expectedWithdrawalAmount,
      timingBench,
      logLabel: "buildSponsoredTeeOperation",
    })
    const { payload: finalizedPayload, innerCalls: finalizedCalls } = await assembleSponsored(
      signed.capsules,
      signed.finalizationData,
      signed.publishDa,
    )

    log.info("assembled sponsored exec payload", {
      callLayout: finalizedCalls.map((call) => call.name),
      gasDelta: { daGas: signed.gasDelta.daGas, l2Gas: signed.gasDelta.l2Gas },
    })

    if (timingBench && ctx.operationId) {
      benchmarkRegistry.contributeTee(ctx.operationId, {
        flow: ctx.benchmarkFlow ?? "send",
        enclave: signed.enclaveMs,
        notesUsed: signed.collected.nullifiedNotes.length,
      })
    }

    return {
      payload: finalizedPayload,
      gasDelta: signed.gasDelta,
      finalizationRequests: encodeFinalizationRequests(signed.finalizationData),
      verifyProven: signed.verifyProven,
    }
  }

  const firstOp = args.accountCall ? 1 : 0
  const priced = innerCalls.map((call, i) => {
    const op = operations[i - firstOp]
    return op?.kind === "withdraw" ? { ...call, recoveryChunks: withdrawalRecoveryChunks(op) } : call
  })
  const fee = deps.claimFpcSponsoredFee(args.policy, [...priced, { name: "publish_da" }])

  return { payload, sendOpts: { additionalScopes, finalize, fee } }
}

function dedupeCapsules(capsules: Capsule[]): Capsule[] {
  const byKey = new Map<string, Capsule>()
  for (const c of capsules) {
    byKey.set(`${c.contractAddress.toString()}:${c.storageSlot.toString()}`, c)
  }
  return [...byKey.values()]
}

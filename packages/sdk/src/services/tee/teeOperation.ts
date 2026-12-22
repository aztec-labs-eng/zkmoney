import {
  BatchCall,
  type Contract,
  type ContractFunctionInteraction,
} from "@aztec-labs/aztec.js/contracts"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createLogger } from "@aztec-labs/foundation/log"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { ViemClient } from "@aztec-labs/ethereum/types"
import type { Hex } from "viem"
import {
  buildNoteSignatureCapsules,
  buildPublishDaCapsules,
  buildRecoveryChunkCapsules,
  buildSeedCapsule,
  buildStrictModeCapsule,
} from "@oxide/oxide-client/capsules.js"
import type { Timeouts } from "@oxide/oxide-client/enclave_transport.js"
import { FleetSigner } from "@oxide/oxide-client/fleet_signer.js"
import { assertProvenTxCarriesSignOutput } from "@oxide/oxide-client/signed_effects.js"
import {
  assertRecoveryChunksFitInTx,
  buildRecoveryData,
  buildSignedFinalizationData,
  buildSimulationFinalizationData,
} from "@oxide/oxide-client/submitted_withdrawal.js"
import {
  type CollectedAccountingEffects,
  hydrateTokenOperation,
} from "@oxide/oxide-client/token_operations_collector.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { TEEMetadata } from "@oxide/oxide-lib/types.js"
import {
  encodeFinalizationData,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import {
  assertWalletWithdrawals,
  declaredWithdrawals,
  type PlainWithdrawalContext,
  type WithdrawOperation,
} from "../../oxide/withdrawal/plainWithdrawal.js"
import { computePublishDaLogEmittedLengths } from "../../oxide/token/publishDaLogs.js"
import {
  type SpendMetadataResolver,
  type DepositSpendMetadataResolver,
  collectAccountingEffects,
  type L2SubmitContext,
  type Operation,
} from "../../oxide/index.js"
import {
  priceDeclaredEffectDeltas,
  type FinalizedPayload,
  type PayloadFinalizer,
} from "../../obsidion/stagedExecution.js"
import { benchmarkRegistry } from "../../obsidion/benchmark/benchmarkRegistry.js"
import { benchNow } from "../../obsidion/benchmark/proveTimingExtract.js"
import { readTimingBenchFlag } from "../../obsidion/proving-progress-helpers.js"

export type { RegisteredTeeSigner }

export const ACCOUNT_MAX_CALLS = 5

const teeOpLogger = createLogger("sdk:tee-op")

export interface LoadTeeSignerOptions {
  timeouts?: Partial<Timeouts>
  maxAttempts?: number
}

export async function loadTeeSigner(
  url: string,
  portalAddress: Hex | EthAddress,
  viemClient: ViemClient,
  opts?: LoadTeeSignerOptions,
): Promise<RegisteredTeeSigner> {
  const portal = new OxidePortalContract(viemClient, portalAddress)
  return FleetSigner.connect(url, portal, {
    ...(opts?.timeouts ? { timeouts: opts.timeouts } : {}),
    ...(opts?.maxAttempts !== undefined ? { maxAttempts: opts.maxAttempts } : {}),
  })
}

export function dedupeByAddressString(addrs: AztecAddress[]): AztecAddress[] {
  return Array.from(new Map(addrs.map((a) => [a.toString(), a])).values())
}

export interface BuildTeeOperationSendOpts {
  fee?: { paymentMethod: FeePaymentMethod }
  additionalScopes?: AztecAddress[]
  finalize: PayloadFinalizer
}

export interface BuildTeeOperationResult {
  batchCall: BatchCall
  sendOpts: BuildTeeOperationSendOpts
}

export function requireSpendMetadataResolver(
  options: { resolveSpendMetadata?: SpendMetadataResolver },
  callerLabel: string,
): SpendMetadataResolver {
  const resolver = options.resolveSpendMetadata
  if (!resolver) {
    throw new Error(
      `[${callerLabel}] \`resolveSpendMetadata\` is required: the TEE dispatch helper needs a resolver to hydrate nullified notes for signing. Pass \`accountManager.makeSpendMetadataResolver()\` (ObsidionAccount) or \`buildSpendMetadata\`-backed resolver (Schnorr fixtures).`,
    )
  }
  return resolver
}

export type OperationCallBuilder = (
  op: Operation,
  capsules: Capsule[],
) => ContractFunctionInteraction

export async function buildTeeBatchCalls(args: {
  tokenContract: Contract
  operations: Operation[]
  buildOperationCall: OperationCallBuilder
  capsules: Capsule[]
  teeUnsignedInteractions: ContractFunctionInteraction[]
  declared: WithdrawOperation[]
  finalizationData: WithdrawalFinalizationData[]
}): Promise<{
  operationCalls: ContractFunctionInteraction[]
  tail: ContractFunctionInteraction[]
}> {
  const { buildOperationCall, declared, finalizationData } = args
  const capsules = [
    ...args.capsules,
    ...(await buildRecoveryChunkCapsules(
      args.tokenContract.address,
      buildRecoveryData(declared, finalizationData),
    )),
  ]
  const operationCalls = args.operations.map((op) => buildOperationCall(op, capsules))
  const finalizationRequests = declared.flatMap((withdrawal, k) =>
    withdrawal.buildFinalizationRequestCall
      ? [withdrawal.buildFinalizationRequestCall(finalizationData[k]!)]
      : [],
  )
  return { operationCalls, tail: [...args.teeUnsignedInteractions, ...finalizationRequests] }
}

export function assertTeeBatchWithdrawals(
  operations: Operation[],
  plainWithdrawal: PlainWithdrawalContext | undefined,
): WithdrawOperation[] {
  const declared = declaredWithdrawals(operations)
  assertWalletWithdrawals(declared, plainWithdrawal)
  assertRecoveryChunksFitInTx(declared)
  return declared
}

export function simulationFinalizationData(
  declared: WithdrawOperation[],
): WithdrawalFinalizationData[] {
  return declared.map(buildSimulationFinalizationData)
}

export interface SignedTeeBatch {
  collected: CollectedAccountingEffects
  capsules: Capsule[]
  finalizationData: WithdrawalFinalizationData[]
  publishDa: ContractFunctionInteraction
  gasDelta: ReturnType<typeof priceDeclaredEffectDeltas>
  verifyProven: NonNullable<FinalizedPayload["verifyProven"]>
  enclaveMs: number
}

export async function signTeeBatch(args: {
  node: AztecNode
  tokenContract: Contract
  signer: RegisteredTeeSigner
  simResult: Parameters<PayloadFinalizer>[0]
  seedCapsule: Capsule
  declared: WithdrawOperation[]
  resolveSpendMetadata?: SpendMetadataResolver
  resolveDepositSpendMetadata?: DepositSpendMetadataResolver
  expectedWithdrawalAmount?: bigint
  timingBench: boolean
  logLabel: string
}): Promise<SignedTeeBatch> {
  const { tokenContract, signer, simResult, declared } = args
  const anchorBlockHeader = simResult.publicInputs.constants.anchorBlockHeader
  const collected = collectAccountingEffects(tokenContract.address, simResult.offchainEffects)

  if (args.expectedWithdrawalAmount !== undefined) {
    const burned = collected.withdrawals.reduce((sum, w) => sum + w.amount, 0n)
    if (burned !== args.expectedWithdrawalAmount) {
      throw new Error(`${args.logLabel}: withdrawal amount does not match the expected amount`)
    }
  }

  const tokenOperation = await hydrateTokenOperation(args.node, {
    tokenAddress: tokenContract.address,
    teeRegistry: signer.teeRegistry,
    anchorBlockHeader,
    collected,
    resolveSpendMetadata: args.resolveSpendMetadata,
    resolveDepositSpendMetadata: args.resolveDepositSpendMetadata,
  })
  teeOpLogger.info(`${args.logLabel}: requesting TEE signature`, {
    tokenContract: tokenContract.address.toString(),
    createdNotes: tokenOperation.createdNotes.length,
    nullifiedNotes: collected.nullifiedNotes.length,
    deposits: tokenOperation.deposits.length,
    withdrawals: tokenOperation.withdrawals.length,
  })
  const enclaveStart = args.timingBench ? benchNow() : 0
  const signOutput = await signer.signTokenOperation(tokenOperation)
  const enclaveMs = args.timingBench ? benchNow() - enclaveStart : 0

  const anchorBlockHash = await anchorBlockHeader.hash()
  const capsules = [
    args.seedCapsule,
    buildStrictModeCapsule(tokenContract.address),
    ...(await buildNoteSignatureCapsules(tokenContract.address, collected, signOutput.signatures)),
  ]
  const publishDa = tokenContract.methods.publish_da!().with({
    capsules: buildPublishDaCapsules(tokenContract.address, signOutput, anchorBlockHash),
  })
  const teeMetadata = TEEMetadata.fromPublicKey(
    signOutput.publicKey,
    anchorBlockHash,
    new Fr(signOutput.registrationLeafIndex),
  )
  const gasDelta = priceDeclaredEffectDeltas({
    privateLogEmittedLengths: computePublishDaLogEmittedLengths({
      teeNotes: signOutput.teeNotes.length,
      requiredNullifiers: signOutput.requiredNullifiers.length,
      withdrawalMessageHashes: signOutput.withdrawalMessageHashes.length,
      metadataFields: teeMetadata.toFields().length,
    }),
  })
  return {
    collected,
    capsules,
    finalizationData: buildSignedFinalizationData(declared, tokenOperation, signOutput),
    publishDa,
    gasDelta,
    verifyProven: (provenTx) => assertProvenTxCarriesSignOutput(provenTx.publicInputs, signOutput),
    enclaveMs,
  }
}

export function encodeFinalizationRequests(data: WithdrawalFinalizationData[]): Hex[] {
  return data.map((withdrawal) => `0x${encodeFinalizationData(withdrawal).toString("hex")}` as Hex)
}

export async function buildTeeOperation(
  ctx: L2SubmitContext,
  batchSender: AztecAddress,
  args: {
    tokenContract: Contract
    signer: RegisteredTeeSigner
    operations: Operation[]
    buildOperationCall: OperationCallBuilder
    resolveSpendMetadata?: SpendMetadataResolver
    resolveDepositSpendMetadata?: DepositSpendMetadataResolver
    additionalScopes?: AztecAddress[]
    teeUnsignedInteractions?: ContractFunctionInteraction[]
    plainWithdrawal?: PlainWithdrawalContext
  },
): Promise<BuildTeeOperationResult> {
  const { tokenContract, signer, operations, buildOperationCall } = args
  if (operations.length === 0) {
    throw new Error("buildTeeOperation called with no operations")
  }
  const declared = assertTeeBatchWithdrawals(operations, args.plainWithdrawal)
  const teeUnsignedInteractions = args.teeUnsignedInteractions ?? []

  const { wallet, node, paymentMethod } = ctx
  const fee = paymentMethod ? { paymentMethod } : undefined

  const timingBench = readTimingBenchFlag() && ctx.operationId !== undefined

  const additionalScopes = dedupeByAddressString([
    ...(args.additionalScopes ?? []),
    ...operations.flatMap((op) =>
      op.kind === "outerCall" && op.additionalScopes ? op.additionalScopes : [],
    ),
  ])

  const batchCalls = async (
    capsules: Capsule[],
    finalizationData: WithdrawalFinalizationData[],
  ) => {
    const { operationCalls, tail } = await buildTeeBatchCalls({
      tokenContract,
      operations,
      buildOperationCall,
      capsules,
      teeUnsignedInteractions,
      declared,
      finalizationData,
    })
    return [...operationCalls, ...tail]
  }

  const seedCapsule = buildSeedCapsule(tokenContract.address)
  const simBatchCalls = await batchCalls([seedCapsule], simulationFinalizationData(declared))
  if (simBatchCalls.length + 2 > ACCOUNT_MAX_CALLS) {
    throw new Error(
      `TEE batch of ${operations.length} operation(s) needs ${
        simBatchCalls.length + 1
      } entrypoint calls ` +
        `(operations, broadcasts and publish_da) plus the fee call, exceeding ` +
        `ACCOUNT_MAX_CALLS = ${ACCOUNT_MAX_CALLS}. Split the operations across transactions.`,
    )
  }

  const finalize: PayloadFinalizer = async (simResult): Promise<FinalizedPayload> => {
    const signed = await signTeeBatch({
      node,
      tokenContract,
      signer,
      simResult,
      seedCapsule,
      declared,
      resolveSpendMetadata: args.resolveSpendMetadata,
      resolveDepositSpendMetadata: args.resolveDepositSpendMetadata,
      timingBench,
      logLabel: "buildTeeOperation",
    })
    const realBatchCalls = [
      ...(await batchCalls(signed.capsules, signed.finalizationData)),
      signed.publishDa,
    ]

    teeOpLogger.info("assembled exec payload", {
      tokenContract: tokenContract.address.toString(),
      batchSender: batchSender.toString(),
      callLayout: [...operations.map((op) => `op:${op.kind}`), "publish_da"],
      totalCalls: realBatchCalls.length,
      gasDelta: { daGas: signed.gasDelta.daGas, l2Gas: signed.gasDelta.l2Gas },
    })

    const payload = await new BatchCall(wallet, realBatchCalls).request({ fee })

    if (timingBench && ctx.operationId) {
      benchmarkRegistry.contributeTee(ctx.operationId, {
        flow: ctx.benchmarkFlow ?? "send",
        enclave: signed.enclaveMs,
        notesUsed: signed.collected.nullifiedNotes.length,
      })
    }

    return {
      payload,
      gasDelta: signed.gasDelta,
      finalizationRequests: encodeFinalizationRequests(signed.finalizationData),
      verifyProven: signed.verifyProven,
    }
  }

  return {
    batchCall: new BatchCall(wallet, simBatchCalls),
    sendOpts: { fee, additionalScopes, finalize },
  }
}

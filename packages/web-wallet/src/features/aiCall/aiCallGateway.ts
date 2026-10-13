/**
 * The wallet side of an assistant call: the deployment it runs against, the burn through the
 * existing sponsored withdraw pipeline, and the L1 outcome. Sandbox only: the executor, the router,
 * the toggle and the vaults come from the sandbox manifest.
 */
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { nextOperationId, readPortalWithdrawalState } from "@obsidion/sdk"
import { buildCallPayload, type CallPayload } from "@oxide/experiments/ai_call/call_payload.js"
import { rpcSimulation } from "@oxide/experiments/ai_call/verifier.js"
import { AiCallCuratorVaultAbi } from "@oxide/l1-contracts/abis/AiCallCuratorVault.js"
import { CallExecutorAbi } from "@oxide/l1-contracts/abis/CallExecutor.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  decodeErrorResult,
  formatUnits,
  getAddress,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { assertWithinWithdrawalLimit } from "../limits/withdrawalLimit"
import { runOperation } from "../operations/operations"
import {
  burnContext,
  runSponsoredBurn,
  type WithdrawDeps,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"
import {
  sandboxAbiSources,
  sandboxRegistry,
  type AiCallDemoContracts,
  type PlanEnvironment,
} from "./aiCallPlan"
import { aiCallStore, type AiCallEntry } from "./aiCallStore"

/** The gas the executor forwards to the call. A mock router swap takes about 100k. */
const MIN_GAS = 400_000n
/** How long the call may wait for its relay. The sandbox chain clock runs ahead of the wall clock. */
const DEADLINE_SECONDS = 7n * 24n * 60n * 60n

export const LLM_ENDPOINT = {
  baseUrl: import.meta.env.VITE_AI_CALL_LLM_URL || "/svc/llm/v1",
  model: import.meta.env.VITE_AI_CALL_LLM_MODEL || "gpt-oss:20b",
}

/** The deployment pieces a plan needs, plus a fresh fallback commitment for this plan. */
export interface AiCallSetup {
  l1: PublicClient
  portal: Address
  dai: Address
  demo: AiCallDemoContracts
  environment: Omit<PlanEnvironment, "planner">
  fallbackSalt: Fr
}

export async function aiCallSetup(deps: Pick<WithdrawDeps, "account">): Promise<AiCallSetup> {
  const config = getConfig()
  const tuple = await getOxideTuple(config)
  const executor = getAddress(requireTupleField(tuple, "callExecutor"))
  const portal = getAddress(requireTupleField(tuple, "portal"))
  const dai = getAddress(requireTupleField(tuple, "token"))
  const demo = await readDemoContracts(config.oxideProfile.manifestUrl, portal)
  const l1 = l1PublicClient(config)
  const [{ fpcFundingCut }, block, apyBps] = await Promise.all([
    readPortalWithdrawalState(l1, portal),
    l1.getBlock({ blockTag: "latest" }),
    readVaultApys(l1, demo),
  ])
  const fallbackSalt = Fr.random()
  const commitment = await computeRecipientCommitment(fallbackSalt, deps.account.getAddress())
  return {
    l1,
    portal,
    dai,
    demo,
    fallbackSalt,
    environment: {
      registry: sandboxRegistry(dai, demo, apyBps),
      abiSources: sandboxAbiSources(demo),
      executor,
      asset: { address: dai, symbol: "DAI", decimals: DEFAULT_DECIMALS },
      fpcFundingCut,
      relayerTip: WITHDRAW_RELAYER_TIP,
      fallbackRelayerTip: WITHDRAW_RELAYER_TIP / 2n,
      fallbackRecipientCommitment: commitment.toString() as Hex,
      deadline: block.timestamp + DEADLINE_SECONDS,
      minGas: MIN_GAS,
      simulate: rpcSimulation(l1),
      quoteShares: (vault, shares) =>
        l1.readContract({
          address: vault,
          abi: AiCallCuratorVaultAbi,
          functionName: "convertToAssets",
          args: [shares],
        }),
    },
  }
}

/** Each demo vault's current APY, read from its market on chain. The model never supplies it. */
async function readVaultApys(
  l1: PublicClient,
  demo: AiCallDemoContracts,
): Promise<Record<string, bigint>> {
  const vaults = demo.vaults ?? []
  const apys = await Promise.all(
    vaults.map((v) =>
      l1.readContract({ address: v.vault, abi: AiCallCuratorVaultAbi, functionName: "apyBps" }),
    ),
  )
  return Object.fromEntries(vaults.map((v, i) => [v.id, apys[i]]))
}

/** The demo contracts on the raw manifest entry; the typed tuple does not carry them. */
async function readDemoContracts(
  manifestUrl: string,
  portal: Address,
): Promise<AiCallDemoContracts> {
  const manifest = await (await fetch(manifestUrl)).json()
  const entry = (manifest?.deployments ?? []).find(
    (d: { portal?: string }) => d.portal?.toLowerCase() === portal.toLowerCase(),
  )
  const demo = entry?.aiCallDemo
  if (!demo?.router || !demo?.toggle || !demo?.usdc || !demo?.usdt) {
    throw new Error("This deployment has no AI call demo. Run pnpm sandbox:up on this branch.")
  }
  return demo as AiCallDemoContracts
}

export interface AiCallSubmission {
  request: string
  amount: bigint
  executorAmount: bigint
  fpcFundingCut: bigint
  payload: CallPayload
  executor: Address
  tier?: string
  outputSymbol: string
  fallbackSalt: Fr
}

/**
 * Burns `amount` into the `CallExecutor` under the approved payload, through the same sponsored
 * pipeline as a plain withdrawal. The record then tracks the release to L1 as any withdrawal does.
 */
export function submitAiCall(
  deps: WithdrawDeps,
  submission: AiCallSubmission,
  onStage: (stage: WithdrawStage) => void,
): Promise<WithdrawalRecord> {
  const { payload, amount } = submission
  const check = payload.outputChecks[0]
  const recipient = getAddress(check.account)
  const summary = `AI call: ${formatUnits(amount, DEFAULT_DECIMALS)} DAI to ${
    submission.outputSymbol
  }`
  return runOperation(
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary },
    async (op) => {
      onStage("building")
      assertWithinWithdrawalLimit(amount)
      const ctx = await burnContext(deps, recipient)
      const { fpcFundingCut } = await readPortalWithdrawalState(
        l1PublicClient(getConfig()),
        getAddress(requireTupleField(ctx.tuple, "portal")),
      )
      if (fpcFundingCut !== submission.fpcFundingCut) {
        throw new Error("The portal's funding cut changed since the review. Plan the call again.")
      }
      const { userPayload } = buildCallPayload(payload, submission.executorAmount)
      aiCallStore.put({
        operationId: op.operationId,
        createdAt: Date.now(),
        request: submission.request,
        summary,
        tier: submission.tier,
        target: payload.target,
        recipient,
        outputSymbol: submission.outputSymbol,
        minOut: check.minDelta.toString(),
        fallbackSalt: submission.fallbackSalt.toString(),
        fallbackCommitment: payload.fallbackRecipientCommitment,
      })
      const { record } = await runSponsoredBurn(
        op,
        deps,
        ctx,
        {
          recipient,
          recipientAlias: "AI call",
          amount,
          record: { relayerTip: payload.relayerTip.toString() },
          options: {
            call: { executor: EthAddress.fromString(submission.executor), userPayload },
          },
        },
        onStage,
      )
      aiCallStore.patch(op.operationId, { localId: record.localId })
      return record
    },
  )
}

const DEPOSIT_EVENT = parseAbi([
  "event Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)",
])
const FALLBACK_REASONS = ["invalid payload", "not a withdrawal", "deadline passed", "call failed"]

export type AiCallOutcome =
  | { kind: "settled"; spent: bigint; leftover: bigint; txHash: Hex }
  | {
      kind: "fell-back"
      reason: string
      detail?: string
      txHash: Hex
      /** The redeposit under the fallback commitment, absent when it paid L1 instead. */
      deposit?: { index: bigint; amount: bigint }
    }

/** What the executor did in the withdrawal's L1 transaction. */
export async function readAiCallOutcome(
  l1: PublicClient,
  executor: Address,
  txHash: Hex,
  commitment: Hex,
): Promise<AiCallOutcome | undefined> {
  const receipt = await l1.getTransactionReceipt({ hash: txHash })
  const own = receipt.logs.filter((log) => log.address.toLowerCase() === executor.toLowerCase())
  const events = parseEventLogs({ abi: CallExecutorAbi, logs: own })
  const settled = events.find((e) => e.eventName === "CallSettled")
  if (settled?.eventName === "CallSettled") {
    return { kind: "settled", spent: settled.args.spent, leftover: settled.args.leftover, txHash }
  }
  const fellBack = events.find((e) => e.eventName === "FellBack")
  if (fellBack?.eventName !== "FellBack") return undefined
  const deposit = parseEventLogs({ abi: DEPOSIT_EVENT, logs: receipt.logs }).find(
    (e) => e.args.recipientCommitment.toLowerCase() === commitment.toLowerCase(),
  )
  return {
    kind: "fell-back",
    reason: FALLBACK_REASONS[fellBack.args.reason] ?? "unknown",
    detail: describeExecutorRevert(fellBack.args.revertData),
    txHash,
    deposit: deposit && { index: deposit.args.index, amount: deposit.args.amount },
  }
}

function describeExecutorRevert(data: Hex): string | undefined {
  if (data === "0x") return undefined
  try {
    const error = decodeErrorResult({ abi: CallExecutorAbi, data })
    return `${error.errorName}(${(error.args ?? []).join(", ")})`
  } catch {
    return data.slice(0, 74)
  }
}

/** Records the fallback redeposit in this PXE, so the next spend consumes it. Fails until the message is on L2. */
export async function claimFallback(
  deps: Pick<WithdrawDeps, "tokenService" | "account">,
  entry: AiCallEntry,
  deposit: { index: bigint; amount: bigint },
): Promise<void> {
  await deps.tokenService.claimSweptDeposit({
    inboxIndex: deposit.index,
    amount: deposit.amount,
    recipient: deps.account.getAddress(),
    sharedSecretSalt: Fr.fromHexString(entry.fallbackSalt),
  })
  aiCallStore.patch(entry.operationId, { claimed: true })
}

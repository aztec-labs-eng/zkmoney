/**
 * The wallet side of an assistant call: the deployment it runs against, the burn through the
 * existing sponsored withdraw pipeline, and the L1 outcome. Sandbox only: the executor, the toggle,
 * the vaults and the DeFi contracts come from the sandbox manifest.
 */
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { oxideManifestEntries } from "@obsidion/core/oxide"
import { nextOperationId } from "@obsidion/sdk"
import { buildCallPayload, type CallPayload } from "@oxide/experiments/ai_call/call_payload.js"
import { readSandboxLive } from "@oxide/experiments/ai_call/sandbox_interactions.js"
import { sandboxRequestData } from "@oxide/experiments/ai_call/sandbox_registry.js"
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
import { currentTxAmountCap } from "../token/oxideToken"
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

/** The gas the executor forwards to the call. A curated protocol can ask for more (a v3 mint takes about 500k). */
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
  const [block, live] = await Promise.all([
    l1.getBlock({ blockTag: "latest" }),
    readSandboxLive(l1, dai, demo),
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
      registry: sandboxRegistry(dai, demo, live),
      abiSources: sandboxAbiSources(demo),
      executor,
      asset: { address: dai, symbol: "DAI", decimals: DEFAULT_DECIMALS },
      relayerTip: WITHDRAW_RELAYER_TIP,
      fallbackRelayerTip: WITHDRAW_RELAYER_TIP / 2n,
      fallbackRecipientCommitment: commitment.toString() as Hex,
      deadline: block.timestamp + DEADLINE_SECONDS,
      minGas: MIN_GAS,
      simulate: rpcSimulation(l1),
      requestData: (protocolId, recipient) => sandboxRequestData(demo, protocolId, recipient),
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

/** The demo contracts on the raw manifest entry; the typed tuple does not carry them. */
async function readDemoContracts(
  manifestUrl: string,
  portal: Address,
): Promise<AiCallDemoContracts> {
  const manifest = await (await fetch(manifestUrl)).json()
  const entry = oxideManifestEntries(manifest).find(
    (d) => typeof d.portal === "string" && d.portal.toLowerCase() === portal.toLowerCase(),
  ) as { aiCallDemo?: Partial<AiCallDemoContracts> } | undefined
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
  payload: CallPayload
  executor: Address
  tier?: string
  outputSymbol: string
  outputDecimals: number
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
      assertWithinWithdrawalLimit(amount, await currentTxAmountCap())
      const ctx = await burnContext(deps, recipient)
      const { userPayload } = buildCallPayload(payload, submission.executorAmount)
      aiCallStore.put({
        operationId: op.operationId,
        account: deps.account.getAddress().toString(),
        executor: submission.executor,
        createdAt: Date.now(),
        request: submission.request,
        summary,
        tier: submission.tier,
        target: payload.target,
        recipient,
        outputSymbol: submission.outputSymbol,
        outputDecimals: submission.outputDecimals,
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
          // The CallExecutor takes no withdrawal fee.
          record: { relayerTip: payload.relayerTip.toString(), withdrawalFee: undefined },
          options: {
            call: { executor: EthAddress.fromString(submission.executor), userPayload },
          },
        },
        onStage,
      )
      return record
    },
  )
}

const DEPOSIT_EVENT = parseAbi([
  "event Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index)",
])
const FALLBACK_REASONS = ["invalid payload", "not a withdrawal", "deadline passed", "call failed"]

/** The redeposit under the fallback commitment, absent when nothing was left or the executor paid L1 instead. */
type Redeposit = { deposit?: { index: bigint; amount: bigint } }

export type AiCallOutcome = (
  | { kind: "settled"; spent: bigint; leftover: bigint; txHash: Hex }
  | { kind: "fell-back"; reason: string; detail?: string; txHash: Hex }
) &
  Redeposit

/** The L1 transaction that redeposited under `commitment`, for a release whose record has no transaction hash. */
export async function findRedepositTx(
  l1: PublicClient,
  portal: Address,
  commitment: Hex,
): Promise<Hex | undefined> {
  const [log] = await l1.getLogs({
    address: portal,
    event: DEPOSIT_EVENT[0],
    args: { recipientCommitment: commitment },
    fromBlock: "earliest",
  })
  return log?.transactionHash ?? undefined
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
  const redeposit = parseEventLogs({ abi: DEPOSIT_EVENT, logs: receipt.logs }).find(
    (e) => e.args.recipientCommitment.toLowerCase() === commitment.toLowerCase(),
  )
  const deposit = redeposit && { index: redeposit.args.index, amount: redeposit.args.amount }
  const settled = events.find((e) => e.eventName === "CallSettled")
  if (settled?.eventName === "CallSettled") {
    const { spent, leftover } = settled.args
    return { kind: "settled", spent, leftover, txHash, deposit }
  }
  const fellBack = events.find((e) => e.eventName === "FellBack")
  if (fellBack?.eventName !== "FellBack") return undefined
  return {
    kind: "fell-back",
    reason: FALLBACK_REASONS[fellBack.args.reason] ?? "unknown",
    detail: describeExecutorRevert(fellBack.args.revertData),
    txHash,
    deposit,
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

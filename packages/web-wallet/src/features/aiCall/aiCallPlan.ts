/**
 * The assistant's plan step for a withdraw-and-execute call (oxide's `ai_call` experiment). The model
 * only proposes; the experiment's verifier decides. Everything here is deterministic except the
 * planner call.
 */
import { getAddress, isAddress, type Abi, type Address, type Hex } from "viem"
import type { AbiSource } from "@oxide/experiments/ai_call/abi_source.js"
import {
  OpenAiCompatiblePlanner,
  PLACEHOLDERS,
  type CallProposal,
  type Planner,
} from "@oxide/experiments/ai_call/planner.js"
import type { CuratedToken, Registry } from "@oxide/experiments/ai_call/registry.js"
import {
  verifyProposal,
  type SimulateExecute,
  type Verdict,
  type VerifyContext,
} from "@oxide/experiments/ai_call/verifier.js"
import { AiCallMockRouterAbi } from "@oxide/l1-contracts/abis/AiCallMockRouter.js"
import { AiCallToggleSwapAbi } from "@oxide/l1-contracts/abis/AiCallToggleSwap.js"
import { plainWithdrawalExecutorAmount } from "@oxide/oxide-lib/plain_withdrawal.js"

/** What the sandbox deploy writes on the DAI manifest entry as `aiCallDemo`. */
export interface AiCallDemoContracts {
  router: Address
  toggle: Address
  usdc: Address
  usdt: Address
}

export const ROUTER_SWAP = "swapExactTokensForTokens(uint256,uint256,address[],address,uint256)"

/** The sandbox's curated list. Mock USDC and USDT have 18 decimals there. */
export function sandboxRegistry(dai: Address, demo: AiCallDemoContracts): Registry {
  return {
    tokens: [
      { symbol: "DAI", address: getAddress(dai), decimals: 18 },
      { symbol: "USDC", address: getAddress(demo.usdc), decimals: 18 },
      { symbol: "USDT", address: getAddress(demo.usdt), decimals: 18 },
    ],
    protocols: [
      {
        id: "uniswap-v2",
        name: "Uniswap V2 router (sandbox mock)",
        address: getAddress(demo.router),
        abi: AiCallMockRouterAbi as Abi,
        actions: [ROUTER_SWAP],
      },
    ],
  }
}

/** A stand-in for Sourcify, which does not serve chain 31337: the sandbox contracts with a known ABI. */
export function sandboxAbiSources(demo: AiCallDemoContracts): AbiSource[] {
  return [
    {
      address: getAddress(demo.toggle),
      abi: AiCallToggleSwapAbi as Abi,
      origin: "verified source (sandbox stand-in for Sourcify)",
    },
  ]
}

/** What the request text names, read without the model. The user confirms each field. */
export interface ParsedRequest {
  amount?: string
  outputSymbol?: string
  recipient?: Address
  contract?: Address
}

const ADDRESS = /0x[0-9a-fA-F]{40}/g
const CONTRACT_CUE = /(using|via|with|through|contract|at|on)\s*$/i

export function parseRequest(text: string, outputSymbols: string[]): ParsedRequest {
  const parsed: ParsedRequest = {}
  for (const match of text.matchAll(ADDRESS)) {
    const before = text.slice(Math.max(0, match.index - 24), match.index)
    if (CONTRACT_CUE.test(before)) parsed.contract = getAddress(match[0])
    else parsed.recipient = getAddress(match[0])
  }
  const amount = /(?:^|\s)(\d+(?:\.\d+)?)(?=\s|$|[a-zA-Z])/.exec(text.replace(ADDRESS, " "))
  if (amount) parsed.amount = amount[1]
  const words = new Set(text.toUpperCase().split(/[^A-Z0-9]+/))
  parsed.outputSymbol = outputSymbols.find((symbol) => words.has(symbol.toUpperCase()))
  return parsed
}

/** The request the model sees: the user's addresses are replaced by the words the planner knows. */
export function modelRequest(text: string, inputs: { recipient: Address; contract?: Address }) {
  return text.replace(ADDRESS, (address) => {
    if (inputs.contract && address.toLowerCase() === inputs.contract.toLowerCase())
      return "the EXTERNAL contract"
    if (address.toLowerCase() === inputs.recipient.toLowerCase()) return PLACEHOLDERS.recipient
    return address
  })
}

/** The fields the user confirmed in the panel. None comes from the model. */
export interface ConfirmedInputs {
  request: string
  /** Atomic units of the wallet asset the burn removes. */
  amount: bigint
  output: CuratedToken
  recipient: Address
  /** A contract the user named (Tier B), or a registry protocol address. */
  contract?: Address
}

/** What the wallet knows about the deployment and the fallback. None comes from the model. */
export interface PlanEnvironment {
  registry: Registry
  abiSources: AbiSource[]
  executor: Address
  asset: { address: Address; symbol: string; decimals: number }
  fpcFundingCut: bigint
  relayerTip: bigint
  fallbackRelayerTip: bigint
  fallbackRecipientCommitment: Hex
  deadline: bigint
  minGas: bigint
  planner: Planner
  simulate: SimulateExecute
}

export interface PlanResult {
  /** The amount the portal pays the executor. */
  executorAmount: bigint
  proposal?: CallProposal
  verdict?: Verdict
  context?: VerifyContext
  /** Why the plan stopped before the verifier ran. */
  error?: string
}

export async function planAndVerify(
  inputs: ConfirmedInputs,
  env: PlanEnvironment,
): Promise<PlanResult> {
  const executorAmount = plainWithdrawalExecutorAmount(inputs.amount, 0n, env.fpcFundingCut, false)
  if (executorAmount <= env.relayerTip) {
    return {
      executorAmount,
      error: "The amount does not cover the funding cut and the relayer tip.",
    }
  }
  if (!isAddress(inputs.recipient)) return { executorAmount, error: "Enter your L1 address." }

  const isProtocol = (address: Address) =>
    env.registry.protocols.some((p) => p.address.toLowerCase() === address.toLowerCase())
  let external: AbiSource | undefined
  if (inputs.contract && !isProtocol(inputs.contract)) {
    external = env.abiSources.find(
      (source) => source.address.toLowerCase() === inputs.contract!.toLowerCase(),
    )
    if (!external) {
      return {
        executorAmount,
        error: `${inputs.contract} has no verified source on this chain, so the assistant cannot use it.`,
      }
    }
  }

  const proposal = await env.planner.plan({
    request: modelRequest(inputs.request, inputs),
    registry: env.registry,
    external: external && { address: external.address, abi: external.abi },
    asset: env.asset,
    spendable: executorAmount - env.relayerTip,
  })
  const context: VerifyContext = {
    registry: env.registry,
    external,
    executor: env.executor,
    asset: env.asset,
    executorAmount,
    fpcFundingCut: env.fpcFundingCut,
    outcome: { token: inputs.output, recipient: inputs.recipient },
    relayerTip: env.relayerTip,
    fallbackRelayerTip: env.fallbackRelayerTip,
    fallbackRecipientCommitment: env.fallbackRecipientCommitment,
    postFreezeFallbackRecipient: inputs.recipient,
    deadline: env.deadline,
    minGas: env.minGas,
  }
  const verdict = await verifyProposal(env.simulate, proposal, context)
  return { executorAmount, proposal, verdict, context }
}

/** A planner on an OpenAI-compatible endpoint that hands each raw reply body to `onReply`. */
export function llmPlanner(
  options: { baseUrl: string; model: string },
  onReply: (body: string) => void,
): Planner {
  return new OpenAiCompatiblePlanner({
    ...options,
    fetch: async (input, init) => {
      const response = await globalThis.fetch(input, init)
      onReply(await response.clone().text())
      return response
    },
  })
}

/** The message content of a raw chat-completion body, for the review. */
export function replyContent(body: string): { content?: string; reasoning?: string } {
  try {
    const message = JSON.parse(body)?.choices?.[0]?.message
    return {
      content: typeof message?.content === "string" ? message.content : undefined,
      reasoning: typeof message?.reasoning === "string" ? message.reasoning : undefined,
    }
  } catch {
    return {}
  }
}

/** Copy for a planner that failed before it proposed anything. */
export function plannerErrorCopy(
  err: unknown,
  endpoint: { baseUrl: string; model: string },
): string {
  const message = err instanceof Error ? err.message : String(err)
  const status = /answered (\d+)/.exec(message)?.[1]
  if (status === "404") {
    return `The model ${endpoint.model} is not available. Run: ollama pull ${endpoint.model}`
  }
  if (err instanceof TypeError || (status && Number(status) >= 500)) {
    return (
      `The assistant model does not answer at ${endpoint.baseUrl}. ` +
      `Start Ollama (ollama serve) on 127.0.0.1:11434, or set VITE_AI_CALL_LLM_URL.`
    )
  }
  if (/JSON|reply|message/.test(message)) {
    return `The model gave no usable proposal (${message}) Try again, or say it another way.`
  }
  return `The assistant failed: ${message}`
}

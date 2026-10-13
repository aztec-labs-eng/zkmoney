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
import { AiCallCuratorVaultAbi } from "@oxide/l1-contracts/abis/AiCallCuratorVault.js"
import { AiCallMockRouterAbi } from "@oxide/l1-contracts/abis/AiCallMockRouter.js"
import { AiCallToggleSwapAbi } from "@oxide/l1-contracts/abis/AiCallToggleSwap.js"
import { plainWithdrawalExecutorAmount } from "@oxide/oxide-lib/plain_withdrawal.js"

/** A Morpho-style ERC-4626 vault over DAI. The vault contract is also its share token. */
export interface AiCallDemoVault {
  id: string
  name: string
  symbol: string
  vault: Address
  market: Address
}

/** What the sandbox deploy writes on the DAI manifest entry as `aiCallDemo`. */
export interface AiCallDemoContracts {
  router: Address
  toggle: Address
  usdc: Address
  usdt: Address
  vaults?: AiCallDemoVault[]
}

export const ROUTER_SWAP = "swapExactTokensForTokens(uint256,uint256,address[],address,uint256)"
export const VAULT_DEPOSIT = "deposit(uint256,address)"

/** The "Receive" choice that lets the model pick one of the curated vaults. */
export const ANY_VAULT = "Vault shares"

function percent(bps: bigint): string {
  return `${(Number(bps) / 100).toFixed(2)}%`
}

/**
 * The sandbox's curated list. Mock USDC and USDT have 18 decimals there. Each vault's share token is curated, so the
 * output check of a deposit is a share balance delta. `apyBps` holds each vault's current APY, which the wallet reads
 * from the chain. The model sees it in the vault's name, so it can pick the highest-yield vault.
 */
export function sandboxRegistry(
  dai: Address,
  demo: AiCallDemoContracts,
  apyBps: Record<string, bigint> = {},
): Registry {
  const vaults = demo.vaults ?? []
  return {
    tokens: [
      { symbol: "DAI", address: getAddress(dai), decimals: 18 },
      { symbol: "USDC", address: getAddress(demo.usdc), decimals: 18 },
      { symbol: "USDT", address: getAddress(demo.usdt), decimals: 18 },
      ...vaults.map((v) => ({ symbol: v.symbol, address: getAddress(v.vault), decimals: 18 })),
    ],
    protocols: [
      {
        id: "uniswap-v2",
        name: "Uniswap V2 router (sandbox mock)",
        address: getAddress(demo.router),
        abi: AiCallMockRouterAbi as Abi,
        actions: [ROUTER_SWAP],
      },
      ...vaults.map((v) => ({
        id: v.id,
        name:
          `${v.name} (ERC-4626 vault for DAI, shares ${v.symbol}` +
          (apyBps[v.id] === undefined ? ")" : `, current APY ${percent(apyBps[v.id])})`),
        address: getAddress(v.vault),
        abi: AiCallCuratorVaultAbi as Abi,
        actions: [VAULT_DEPOSIT],
      })),
    ],
  }
}

/** The share token of a registry protocol that is a curated vault: a protocol whose address is a curated token. */
export function vaultShareToken(registry: Registry, protocolId: string): CuratedToken | undefined {
  const protocol = registry.protocols.find((p) => p.id === protocolId)
  return (
    protocol &&
    registry.tokens.find((t) => t.address.toLowerCase() === protocol.address.toLowerCase())
  )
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
  if (!parsed.outputSymbol && words.has("VAULT") && outputSymbols.includes(ANY_VAULT)) {
    parsed.outputSymbol = ANY_VAULT
  }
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
  /** A curated token, or `ANY_VAULT` for the share token of the curated vault that the model picks. */
  output: CuratedToken | typeof ANY_VAULT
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
  /** The asset value of `shares` of a curated vault, for the review. */
  quoteShares?: (vault: Address, shares: bigint) => Promise<bigint>
}

export interface PlanResult {
  /** The amount the portal pays the executor. */
  executorAmount: bigint
  proposal?: CallProposal
  verdict?: Verdict
  context?: VerifyContext
  /** The output token of the check. For `ANY_VAULT`, the share token of the vault the model picked. */
  output?: CuratedToken
  /** For vault shares: the asset value of the minimum and of the simulated shares, for the review. */
  outputValue?: { min: bigint; simulated?: bigint }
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
  const share = vaultShareToken(env.registry, proposal.protocol)
  let output: CuratedToken
  if (inputs.output === ANY_VAULT) {
    if (!share) {
      const problem = `You asked for vault shares, but "${proposal.protocol}" is not a curated vault.`
      return {
        executorAmount,
        proposal,
        verdict: { approved: false, problems: [problem], review: [] },
      }
    }
    output = share
  } else {
    output = inputs.output
  }
  const context: VerifyContext = {
    registry: env.registry,
    external,
    executor: env.executor,
    asset: env.asset,
    executorAmount,
    fpcFundingCut: env.fpcFundingCut,
    outcome: { token: output, recipient: inputs.recipient },
    relayerTip: env.relayerTip,
    fallbackRelayerTip: env.fallbackRelayerTip,
    fallbackRecipientCommitment: env.fallbackRecipientCommitment,
    postFreezeFallbackRecipient: inputs.recipient,
    deadline: env.deadline,
    minGas: env.minGas,
  }
  const verdict = await verifyProposal(env.simulate, proposal, context)
  let outputValue: PlanResult["outputValue"]
  const minShares = verdict.payload?.outputChecks[0]?.minDelta
  if (share && share.address === output.address && env.quoteShares && minShares !== undefined) {
    const simulated = verdict.simulation?.deltas[0]
    outputValue = {
      min: await env.quoteShares(output.address, minShares),
      simulated:
        simulated === undefined ? undefined : await env.quoteShares(output.address, simulated),
    }
  }
  return { executorAmount, proposal, verdict, context, output, outputValue }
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

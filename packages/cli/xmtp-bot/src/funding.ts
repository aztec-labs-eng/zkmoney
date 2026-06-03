import {
  createPublicClient,
  createWalletClient,
  defineChain,
  erc20Abi,
  getAddress,
  http,
  parseUnits,
  type Address,
  type Chain,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry, sepolia } from "viem/chains"

import type { ResolvedConfig } from "./config.ts"
import { getDepositStatus, requestDepositAddress } from "./ens.ts"
import { log } from "./log.ts"

const DEFAULT_DEPOSIT_TIMEOUT_MS = 600_000
const DEFAULT_DEPOSIT_POLL_MS = 3_000

export interface EnsureCreate2FundingOptions {
  tag: string
  amount: string
  tokenDecimals: number
  getBalance: () => Promise<bigint>
  config: ResolvedConfig
  timeoutMs?: number
  pollMs?: number
}

export interface EnsureCreate2FundingResult {
  funded: boolean
  balance: bigint
  topUpAmount: bigint
  depositAddress?: Address
  fundingTxHash?: `0x${string}`
  claimTxHash?: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function chainForConfig(config: ResolvedConfig): Chain {
  if (config.l1ChainId === foundry.id) return foundry
  if (config.l1ChainId === sepolia.id) return sepolia

  return defineChain({
    id: config.l1ChainId,
    name: `L1 ${config.l1ChainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: {
      default: { http: [config.l1RpcUrl] },
    },
  })
}

async function resolveL1TokenAddress(config: ResolvedConfig): Promise<Address> {
  if (config.l1TokenAddress) return getAddress(config.l1TokenAddress)

  const res = await fetch(config.addressRegistryUrl.replace(/\/$/, ""))
  if (!res.ok) {
    const body = await res.text().catch(() => res.statusText)
    throw new Error(`address-registry lookup failed (${res.status}): ${body}`)
  }

  const registry = (await res.json()) as {
    l1Addresses?: Record<string, { token?: string }>
  }
  const token = registry.l1Addresses?.[config.network]?.token
  if (!token) {
    throw new Error(
      `address-registry has no l1Addresses.${config.network}.token; set L1_TOKEN_ADDRESS`,
    )
  }
  return getAddress(token)
}

async function waitForCreate2Deposit(opts: {
  tag: string
  depositAddress: Address
  getBalance: () => Promise<bigint>
  requiredBalance: bigint
  config: ResolvedConfig
  timeoutMs: number
  pollMs: number
}): Promise<{ balance: bigint; claimTxHash?: string }> {
  const deadline = Date.now() + opts.timeoutMs
  let lastStatusKey = ""

  while (Date.now() < deadline) {
    const status = await getDepositStatus({
      gatewayUrl: opts.config.ensGatewayUrl,
      depositAddress: opts.depositAddress,
    })

    const statusKey = `${status.phase}:${status.jobId ?? ""}:${status.error ?? ""}`
    if (statusKey !== lastStatusKey) {
      lastStatusKey = statusKey
      log.info("CREATE2 funding status", {
        tag: opts.tag,
        depositAddress: opts.depositAddress,
        phase: status.phase,
        jobId: status.jobId,
        error: status.error,
      })
    }

    if (status.phase === "failed") {
      throw new Error(`CREATE2 deposit failed: ${status.error ?? "gateway retries exhausted"}`)
    }

    const balance = await opts.getBalance()
    if (balance >= opts.requiredBalance) {
      return { balance, claimTxHash: status.claimTxHash }
    }

    await sleep(opts.pollMs)
  }

  throw new Error(
    `Timed out waiting for CREATE2 deposit ${opts.depositAddress} to fund ${opts.tag}`,
  )
}

export async function ensureCreate2Funded(
  opts: EnsureCreate2FundingOptions,
): Promise<EnsureCreate2FundingResult> {
  const requiredAmount = parseUnits(opts.amount, opts.tokenDecimals)
  if (requiredAmount <= 0n) {
    throw new Error(
      `amount must be at least one atomic unit for ${opts.tokenDecimals} decimals, got "${opts.amount}"`,
    )
  }

  const currentBalance = await opts.getBalance()
  if (currentBalance >= requiredAmount) {
    log.info("bot already funded", {
      balance: currentBalance.toString(),
      required: requiredAmount.toString(),
    })
    return { funded: false, balance: currentBalance, topUpAmount: 0n }
  }

  const topUpAmount = requiredAmount - currentBalance
  if (!opts.config.l1DepositorPrivateKey) {
    throw new Error(
      `bot private balance is ${currentBalance}, needs ${requiredAmount}, and no L1 depositor key ` +
        `is configured. Set L1_DEPOSITOR_PRIVATE_KEY or pre-fund ${opts.tag}.`,
    )
  }

  const [{ depositAddress }, tokenAddress] = await Promise.all([
    requestDepositAddress({ tag: opts.tag, gatewayUrl: opts.config.ensGatewayUrl }),
    resolveL1TokenAddress(opts.config),
  ])

  const chain = chainForConfig(opts.config)
  const account = privateKeyToAccount(opts.config.l1DepositorPrivateKey)
  const publicClient = createPublicClient({
    chain,
    transport: http(opts.config.l1RpcUrl),
  })
  const walletClient = createWalletClient({
    account,
    chain,
    transport: http(opts.config.l1RpcUrl),
  })

  const l1Balance = await publicClient.readContract({
    address: tokenAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  })
  if (l1Balance < topUpAmount) {
    throw new Error(
      `L1 depositor ${account.address} has ${l1Balance} USDC atomic units, needs ${topUpAmount}`,
    )
  }

  log.info("funding bot via CREATE2 deposit", {
    tag: opts.tag,
    depositAddress,
    tokenAddress,
    topUpAmount: topUpAmount.toString(),
    l1Depositor: account.address,
  })

  const fundingTxHash = await walletClient.writeContract({
    address: tokenAddress,
    abi: erc20Abi,
    functionName: "transfer",
    args: [depositAddress, topUpAmount],
  })
  await publicClient.waitForTransactionReceipt({ hash: fundingTxHash })
  log.info("L1 funding transfer confirmed", { fundingTxHash, depositAddress })

  const funded = await waitForCreate2Deposit({
    tag: opts.tag,
    depositAddress,
    getBalance: opts.getBalance,
    requiredBalance: requiredAmount,
    config: opts.config,
    timeoutMs: opts.timeoutMs ?? DEFAULT_DEPOSIT_TIMEOUT_MS,
    pollMs: opts.pollMs ?? DEFAULT_DEPOSIT_POLL_MS,
  })

  log.info("CREATE2 funding complete", {
    balance: funded.balance.toString(),
    claimTxHash: funded.claimTxHash,
  })

  return {
    funded: true,
    balance: funded.balance,
    topUpAmount,
    depositAddress,
    fundingTxHash,
    claimTxHash: funded.claimTxHash,
  }
}

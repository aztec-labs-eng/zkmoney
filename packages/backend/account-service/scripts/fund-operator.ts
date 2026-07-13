/**
 * fund-operator — operator tool: report and optionally fund the paymaster's two liveness balances
 * (EntryPoint deposit + bundler EOA native float) plus its EntryPoint stake, sized `N × perOpMaxCost`.
 *
 * Ordering is verify-before-fund (R8, R11): the deposit drains per op and the stake is time-locked, so
 * a wrong immutable `signer` bake or an untransferred owner must never receive real ETH. Before any
 * broadcast this asserts `signer()`==our signer, `$allowedBundler(bundler)`==true, and `owner()`==the
 * gated owner (the R11 ownership transfer must already have completed), then all-or-nothing preflights
 * every source balance + gas so a live paymaster is never left partially funded.
 *
 * Funding actions:
 *   deposit  EntryPoint.depositTo(paymaster)      — permissionless, signed by the funding wallet
 *   float    ETH transfer to the bundler EOA      — signed by the funding wallet
 *   stake    OxidePaymaster.addStake(delay)       — onlyOwner, signed by the GATED owner
 *
 * addStake reverts on a DECREASING unstakeDelaySec, so a top-up uses max(currentDelay, targetDelay).
 * All actions are additive/idempotent: a re-run with the targets already met is a no-op.
 *
 * Config comes from account-service/.env:
 *   OXIDE_ACCOUNT_L1_RPC_URL, OXIDE_ACCOUNT_CHAIN_ID, OXIDE_ACCOUNT_PAYMASTER, OXIDE_ACCOUNT_PER_OP_MAX_COST_WEI
 *   OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN | _PRIVATE_KEY   — expected sponsor signer (gate)
 *   OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN          | _PRIVATE_KEY   — bundler EOA (float recipient + gate)
 *   OXIDE_ACCOUNT_PAYMASTER_OWNER_KMS_KEY_ARN  | _PRIVATE_KEY   — gated owner; signs addStake (CLI-prefixed)
 *   OXIDE_ACCOUNT_FUNDING_KMS_KEY_ARN          | _PRIVATE_KEY   — funding wallet; signs deposit + float
 *
 *   tsx scripts/fund-operator.ts [--execute] [--deposit-ops N] [--float-ops N] [--stake-wei W] [--unstake-delay S]
 *     default is report-only (read-only; no keys signed). --execute funds toward the targets.
 */

import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { config as loadEnv } from "dotenv"
import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  createWalletClient,
  formatEther,
  getAddress,
  http,
} from "viem"
import { EntryPointAbi, OxidePaymasterAbi } from "@oxide/l1-contracts"

import { chainFor, createL1PublicClient, ENTRYPOINT } from "../src/clients.js"
import { OperatorSigner } from "../src/signers/OperatorSigner.js"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
loadEnv({ path: resolve(SCRIPT_DIR, "../.env") })

// Conservative per-action gas ceilings for the all-or-nothing source check. Fixed (not live
// estimateGas, which reverts when the source is short — exactly the case we must report cleanly).
const GAS = { deposit: 90_000n, transfer: 21_000n, stake: 120_000n } as const

export interface FundTargets {
  perOpMaxCost: bigint
  depositOps: bigint
  floatOps: bigint
  stakeWei: bigint
  unstakeDelaySec: number
}

export interface FundingState {
  deposit: bigint
  stake: bigint
  unstakeDelaySec: number
  bundlerBalance: bigint
}

export interface FundPlan {
  depositShortfall: bigint
  floatShortfall: bigint
  stakeShortfall: bigint
  stakeDelaySec: number
}

export const depositTarget = (t: FundTargets): bigint => t.perOpMaxCost * t.depositOps
export const floatTarget = (t: FundTargets): bigint => t.perOpMaxCost * t.floatOps
export const shortfall = (current: bigint, target: bigint): bigint =>
  current < target ? target - current : 0n
export const stakeDelayFor = (currentDelay: number, targetDelay: number): number =>
  Math.max(currentDelay, targetDelay)

export function computeFundPlan(state: FundingState, t: FundTargets): FundPlan {
  return {
    depositShortfall: shortfall(state.deposit, depositTarget(t)),
    floatShortfall: shortfall(state.bundlerBalance, floatTarget(t)),
    stakeShortfall: shortfall(state.stake, t.stakeWei),
    stakeDelaySec: stakeDelayFor(state.unstakeDelaySec, t.unstakeDelaySec),
  }
}

export async function readFundingState(
  publicClient: PublicClient,
  entryPoint: Address,
  paymaster: Address,
  bundler: Address,
): Promise<FundingState> {
  const [deposit, info, bundlerBalance] = await Promise.all([
    publicClient.readContract({
      address: entryPoint,
      abi: EntryPointAbi,
      functionName: "balanceOf",
      args: [paymaster],
    } as any) as Promise<bigint>,
    publicClient.readContract({
      address: entryPoint,
      abi: EntryPointAbi,
      functionName: "getDepositInfo",
      args: [paymaster],
    } as any) as Promise<{ stake: bigint; unstakeDelaySec: number }>,
    publicClient.getBalance({ address: bundler }),
  ])
  return {
    deposit,
    stake: info.stake,
    unstakeDelaySec: Number(info.unstakeDelaySec),
    bundlerBalance,
  }
}

export interface GateExpectations {
  signer: Address
  bundler: Address
  owner: Address
}

export interface GateResult {
  signerOk: boolean
  bundlerOk: boolean
  ownerOk: boolean
  onChain: { signer: Address; owner: Address; bundlerAllowed: boolean }
}

const eq = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase()

export async function readGate(
  publicClient: PublicClient,
  paymaster: Address,
  exp: GateExpectations,
): Promise<GateResult> {
  const read = (functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({
      address: paymaster,
      abi: OxidePaymasterAbi,
      functionName,
      args,
    } as any)
  const [onSigner, onOwner, bundlerAllowed] = (await Promise.all([
    read("signer"),
    read("owner"),
    read("$allowedBundler", [exp.bundler]),
  ])) as [Address, Address, boolean]
  return {
    signerOk: eq(onSigner, exp.signer),
    bundlerOk: bundlerAllowed,
    ownerOk: eq(onOwner, exp.owner),
    onChain: { signer: onSigner, owner: onOwner, bundlerAllowed },
  }
}

/** Fails closed on any pre-fund mismatch — a mis-baked or untransferred paymaster must not get funds. */
export function assertGate(gate: GateResult, exp: GateExpectations): void {
  const problems: string[] = []
  if (!gate.signerOk)
    problems.push(`paymaster.signer() is ${gate.onChain.signer}, expected ${exp.signer}`)
  if (!gate.bundlerOk) problems.push(`bundler ${exp.bundler} is not allowlisted`)
  if (!gate.ownerOk)
    problems.push(
      `paymaster.owner() is ${gate.onChain.owner}, expected the gated owner ${exp.owner} ` +
        "(the R11 ownership transfer must complete before funding)",
    )
  if (problems.length) throw new Error(`pre-fund gate failed:\n  - ${problems.join("\n  - ")}`)
}

export interface FundInputs {
  publicClient: PublicClient
  entryPoint: Address
  paymaster: Address
  targets: FundTargets
  expected: GateExpectations
  execute: boolean
  /** Signs deposit + float (required for --execute). */
  fundingWallet?: WalletClient
  fundingAddress?: Address
  /** Signs addStake — the gated owner (required for --execute when a stake top-up is due). */
  ownerWallet?: WalletClient
}

export interface FundReport {
  state: FundingState
  plan: FundPlan
  gate: GateResult
  targets: FundTargets
  actions: string[]
}

/** The wei a source must hold to cover its value transfers plus gas (2× gasPrice buffer). */
async function requiredWith(
  publicClient: PublicClient,
  value: bigint,
  gas: bigint,
): Promise<bigint> {
  const gasPrice = await publicClient.getGasPrice()
  return value + gas * gasPrice * 2n
}

/**
 * Read state, compute the plan, and (when execute) fund toward the targets. Fails closed on the
 * pre-fund gate and on an all-or-nothing source shortfall — no partial funding of a live paymaster.
 */
export async function fundOperator(input: FundInputs): Promise<FundReport> {
  const { publicClient, entryPoint, paymaster, targets, expected } = input
  const gate = await readGate(publicClient, paymaster, expected)
  const state = await readFundingState(publicClient, entryPoint, paymaster, expected.bundler)
  const plan = computeFundPlan(state, targets)
  const actions: string[] = []
  if (!input.execute) return { state, plan, gate, targets, actions }

  assertGate(gate, expected)

  // All-or-nothing preflight: precompute every source's requirement and abort before the first
  // broadcast if any is short.
  const fundingValue = plan.depositShortfall + plan.floatShortfall
  const fundingGas =
    (plan.depositShortfall > 0n ? GAS.deposit : 0n) + (plan.floatShortfall > 0n ? GAS.transfer : 0n)
  if (fundingValue > 0n) {
    if (!input.fundingWallet || !input.fundingAddress)
      throw new Error("funding wallet required to --execute deposit/float")
    const need = await requiredWith(publicClient, fundingValue, fundingGas)
    const have = await publicClient.getBalance({ address: input.fundingAddress })
    if (have < need)
      throw new Error(
        `funding wallet ${input.fundingAddress} short: has ${formatEther(
          have,
        )} ETH, needs ~${formatEther(need)} ` +
          "(deposit + float + gas) — aborting before any broadcast",
      )
  }
  if (plan.stakeShortfall > 0n) {
    if (!input.ownerWallet?.account)
      throw new Error("gated owner wallet required to --execute a stake top-up")
    const need = await requiredWith(publicClient, plan.stakeShortfall, GAS.stake)
    const have = await publicClient.getBalance({ address: input.ownerWallet.account.address })
    if (have < need)
      throw new Error(
        `gated owner ${input.ownerWallet.account.address} short: has ${formatEther(
          have,
        )} ETH, needs ` + `~${formatEther(need)} (stake + gas) — aborting before any broadcast`,
      )
  }

  if (plan.depositShortfall > 0n) {
    const hash = await input.fundingWallet!.writeContract({
      address: entryPoint,
      abi: EntryPointAbi,
      functionName: "depositTo",
      args: [paymaster],
      value: plan.depositShortfall,
    } as any)
    await publicClient.waitForTransactionReceipt({ hash })
    actions.push(`deposit +${formatEther(plan.depositShortfall)} ETH (${hash})`)
  }
  if (plan.floatShortfall > 0n) {
    const hash = await input.fundingWallet!.sendTransaction({
      to: expected.bundler,
      value: plan.floatShortfall,
    } as any)
    await publicClient.waitForTransactionReceipt({ hash })
    actions.push(`float +${formatEther(plan.floatShortfall)} ETH → bundler (${hash})`)
  }
  if (plan.stakeShortfall > 0n) {
    const hash = await input.ownerWallet!.writeContract({
      address: paymaster,
      abi: OxidePaymasterAbi,
      functionName: "addStake",
      args: [plan.stakeDelaySec],
      value: plan.stakeShortfall,
    } as any)
    await publicClient.waitForTransactionReceipt({ hash })
    actions.push(
      `stake +${formatEther(plan.stakeShortfall)} ETH, delay ${plan.stakeDelaySec}s (${hash})`,
    )
  }

  return { state, plan, gate, targets, actions }
}

// ─── env / cli wiring (main only) ─────────────────────────────────────────────────────────────

function reqEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required (set it in account-service/.env)`)
  return v
}

function optionalKey(name: string): Hex | undefined {
  const v = process.env[name]
  if (!v) return undefined
  if (!/^0x[0-9a-fA-F]{64}$/.test(v))
    throw new Error(`${name} must be a 0x-prefixed 32-byte private key`)
  return v as Hex
}

function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function roleSigner(label: string, kmsEnv: string, keyEnv: string): Promise<OperatorSigner> {
  return OperatorSigner.fromKeyMaterial({
    label,
    kmsKeyArn: process.env[kmsEnv],
    privateKey: optionalKey(keyEnv),
  })
}

async function main() {
  const execute = process.argv.includes("--execute")
  const rpcUrl = reqEnv("OXIDE_ACCOUNT_L1_RPC_URL")
  const chainId = BigInt(process.env.OXIDE_ACCOUNT_CHAIN_ID ?? "11155111")
  const paymaster = getAddress(reqEnv("OXIDE_ACCOUNT_PAYMASTER"))
  const publicClient = createL1PublicClient(rpcUrl, chainId)
  const chain = chainFor(chainId)

  const perOpMaxCost = BigInt(process.env.OXIDE_ACCOUNT_PER_OP_MAX_COST_WEI ?? "430000000000000000")
  const targets: FundTargets = {
    perOpMaxCost,
    depositOps: BigInt(flagValue("--deposit-ops") ?? "20"),
    floatOps: BigInt(flagValue("--float-ops") ?? "20"),
    stakeWei: BigInt(flagValue("--stake-wei") ?? "0"),
    unstakeDelaySec: Number(flagValue("--unstake-delay") ?? "86400"),
  }

  const signer = await roleSigner(
    "paymaster-signer",
    "OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN",
    "OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY",
  )
  const bundler = await roleSigner(
    "bundler",
    "OXIDE_ACCOUNT_BUNDLER_KMS_KEY_ARN",
    "OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY",
  )
  const owner = await roleSigner(
    "owner",
    "OXIDE_ACCOUNT_PAYMASTER_OWNER_KMS_KEY_ARN",
    "OXIDE_ACCOUNT_PAYMASTER_OWNER_PRIVATE_KEY",
  )
  const expected: GateExpectations = {
    signer: signer.address,
    bundler: bundler.address,
    owner: owner.address,
  }

  let fundingWallet: WalletClient | undefined
  let fundingAddress: Address | undefined
  let ownerWallet: WalletClient | undefined
  if (execute) {
    const funding = await roleSigner(
      "funding",
      "OXIDE_ACCOUNT_FUNDING_KMS_KEY_ARN",
      "OXIDE_ACCOUNT_FUNDING_PRIVATE_KEY",
    )
    fundingAddress = funding.address
    fundingWallet = createWalletClient({
      account: funding.localAccount,
      chain,
      transport: http(rpcUrl),
    })
    ownerWallet = createWalletClient({
      account: owner.localAccount,
      chain,
      transport: http(rpcUrl),
    })
  }

  const report = await fundOperator({
    publicClient,
    entryPoint: ENTRYPOINT,
    paymaster,
    targets,
    expected,
    execute,
    fundingWallet,
    fundingAddress,
    ownerWallet,
  })

  const { state, plan, gate } = report
  console.log(`paymaster         ${paymaster}`)
  console.log(`perOpMaxCost      ${formatEther(perOpMaxCost)} ETH`)
  console.log(
    `signer            ${gate.onChain.signer}  ${
      gate.signerOk ? "✓" : "✗ MISMATCH (expected " + expected.signer + ")"
    }`,
  )
  console.log(`bundler           ${expected.bundler}  allowlisted=${gate.onChain.bundlerAllowed}`)
  console.log(
    `owner             ${gate.onChain.owner}  ${
      gate.ownerOk ? "✓ gated" : "✗ not the gated owner (expected " + expected.owner + ")"
    }`,
  )
  const row = (label: string, current: bigint, target: bigint, short: bigint) =>
    console.log(
      `${label.padEnd(10)} ${formatEther(current)} / ${formatEther(
        target,
      )}  shortfall ${formatEther(short)}`,
    )
  row("deposit", state.deposit, depositTarget(targets), plan.depositShortfall)
  row("float", state.bundlerBalance, floatTarget(targets), plan.floatShortfall)
  row("stake", state.stake, targets.stakeWei, plan.stakeShortfall)
  console.log(
    `stake delay       current ${state.unstakeDelaySec}s / target ${targets.unstakeDelaySec}s`,
  )

  if (!execute) {
    console.log("\n[report] read-only — pass --execute to fund toward the targets.")
    return
  }
  if (report.actions.length === 0) {
    console.log("\nTargets already met — nothing to fund.")
    return
  }
  console.log(`\nfunded:\n  - ${report.actions.join("\n  - ")}`)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error(`\nfund-operator failed: ${err?.message ?? err}`)
    process.exit(1)
  })
}

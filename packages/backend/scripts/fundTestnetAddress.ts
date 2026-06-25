#!/usr/bin/env tsx

import { mkdir, readFile, rename, rm, chmod, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { createInterface } from "node:readline/promises"
import { parseArgs } from "node:util"
import { stdin as input, stdout as output } from "node:process"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { FetchFunction } from "@obsidion/core/types"
import { L1_RPC_URL } from "@obsidion/core/constants"
import type { Address, Hex } from "viem"
import dotenv from "dotenv"
import {
  assertFundingDepositMatchesFactory,
  deriveFundingDeposit,
  deriveNonceFromSeed,
  hasL1Bytecode,
  localBytecodeDepositAddress,
  mintL1Usdc,
  randomSeed,
  readL1UsdcBalance,
  resolveFundingL1Addresses,
  scrubSecrets,
  SEPOLIA_CHAIN_ID,
  sweepAndAwait,
  toSweepRequestBody,
  USDC_DECIMALS,
  type FundingDeposit,
  type SweepAndAwaitOptions,
} from "./lib/funding.js"

dotenv.config()

const DEFAULT_MAX_MINT_USDC = "10000"
const DEFAULT_RELAYER_URL = "http://127.0.0.1:3457"
const DEFAULT_RELAYER_BALANCE_TIMEOUT_SECONDS = "120"
const RUN_STATE_FILE = "fund-testnet-address.json"
const HEX_PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/

export interface FundRunState {
  seed: Hex
  nonce: string
  recipient: string
  amountAtomic: string
  jobId?: string
  createdAt: string
}

export interface FundTestnetAddressDeps {
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
  error?: (line: string) => void
  confirm?: (summary: string) => Promise<boolean>
  fetchFunction?: FetchFunction
  randomSeed?: () => Hex
  resolveL1Addresses?: typeof resolveFundingL1Addresses
  deriveFundingDeposit?: typeof deriveFundingDeposit
  assertFundingDepositMatchesFactory?: typeof assertFundingDepositMatchesFactory
  localBytecodeDepositAddress?: typeof localBytecodeDepositAddress
  hasL1Bytecode?: typeof hasL1Bytecode
  readL1UsdcBalance?: typeof readL1UsdcBalance
  mintL1Usdc?: typeof mintL1Usdc
  sweepAndAwait?: typeof sweepAndAwait
  checkRelayerHealth?: typeof checkRelayerHealth
  readRelayerDepositBalance?: typeof readRelayerDepositBalance
  sleep?: (ms: number) => Promise<void>
}

export interface FundCommandConfig {
  recipient: string
  amountAtomic: bigint
  amountInput: string
  maxMintAtomic: bigint
  nonce?: bigint
  relayerUrl: string
  relayerHeaders: Record<string, string>
  l1RpcUrl: string
  funderPrivateKey: Hex
  stateDir: string
  timeoutMs: number
  pollIntervalMs: number
  relayerBalanceTimeoutMs: number
  yes: boolean
  addressRegistryUrl?: string
}

export async function fundTestnetAddress(
  argv: string[] = process.argv.slice(2),
  deps: FundTestnetAddressDeps = {},
): Promise<void> {
  const env = deps.env ?? process.env
  const log = deps.log ?? console.log
  const config = parseFundCommand(argv, env)

  log("")
  log("Testnet asserted-token funder")
  log("────────────────────────────")
  log(`Recipient: ${config.recipient}`)
  log(`Amount:    ${formatUsdc(config.amountAtomic)} USDC`)
  if (config.nonce !== undefined) {
    log(`Nonce:     ${config.nonce.toString()}`)
  }
  log(`Relayer:   ${config.relayerUrl}`)
  log(`L1 RPC:    ${config.l1RpcUrl}`)

  log("")
  log("Resolving live testnet L1 addresses...")
  const addresses = await (deps.resolveL1Addresses ?? resolveFundingL1Addresses)({
    addressRegistryUrl: config.addressRegistryUrl,
  })
  log(`Token:     ${addresses.token}`)
  log(`Portal:    ${addresses.portal}`)
  log(`Factory:   ${addresses.factory}`)

  const existingState = await readRunState(config.stateDir)
  if (existingState) {
    assertStateMatches(existingState, config)
    log(`Resuming run state from ${runStatePath(config.stateDir)}`)
  }

  await confirmOrThrow(config, deps.confirm, log)

  log("")
  log("Checking relayer reachability...")
  await (deps.checkRelayerHealth ?? checkRelayerHealth)(
    config.relayerUrl,
    deps.fetchFunction,
    config.relayerHeaders,
  )

  const state =
    existingState ??
    (await createRunState(config, deps.randomSeed ?? randomSeed, (state) =>
      writeRunState(config.stateDir, state),
    ))
  const deposit = (deps.deriveFundingDeposit ?? deriveFundingDeposit)({
    recipient: config.recipient,
    seed: state.seed,
    nonce: BigInt(state.nonce),
    addresses,
    l1ChainId: BigInt(SEPOLIA_CHAIN_ID),
  })
  const factoryDepositAddress = await (
    deps.assertFundingDepositMatchesFactory ?? assertFundingDepositMatchesFactory
  )({
    addresses,
    deposit,
    l1RpcUrl: config.l1RpcUrl,
  })

  log("")
  log(`Factory deposit address: ${factoryDepositAddress}`)
  log(`Salt:          ${deposit.salt}`)
  log(`Recipient hash: ${deposit.recipientHash}`)
  log(`Refund address: ${deposit.refundAddress}`)
  const localPrediction = (deps.localBytecodeDepositAddress ?? localBytecodeDepositAddress)({
    addresses,
    deposit,
  })
  if (localPrediction !== factoryDepositAddress) {
    log(
      `Note: current-repo bytecode predicts ${localPrediction}; mint/sweep use factory ${factoryDepositAddress}`,
    )
  }
  const alreadyDeployed = await (deps.hasL1Bytecode ?? hasL1Bytecode)({
    address: factoryDepositAddress,
    l1RpcUrl: config.l1RpcUrl,
  })
  if (alreadyDeployed) {
    throw new Error(
      `Factory deposit address ${factoryDepositAddress} already has bytecode. ` +
        "Stealth deposit addresses are one-shot; use a fresh stateDir/nonce and do not fund this address again.",
    )
  }
  log("Reading L1 deposit balance...")
  const balance = await (deps.readL1UsdcBalance ?? readL1UsdcBalance)({
    token: addresses.token,
    owner: factoryDepositAddress,
    l1RpcUrl: config.l1RpcUrl,
  })
  log(`L1 deposit balance: ${formatUsdc(balance)} USDC`)

  if (balance < config.amountAtomic) {
    const shortfall = config.amountAtomic - balance
    log(`Minting shortfall: ${formatUsdc(shortfall)} USDC`)
    const { txHash } = await (deps.mintL1Usdc ?? mintL1Usdc)({
      token: addresses.token,
      to: factoryDepositAddress,
      amountAtomic: shortfall,
      privateKey: config.funderPrivateKey,
      l1RpcUrl: config.l1RpcUrl,
    })
    log(`Mint tx: ${txHash}`)
  } else {
    log("Mint skipped: deposit address is already funded")
  }

  log("")
  log("Checking relayer-visible deposit balance...")
  const relayerBalance = await waitForRelayerDepositBalance({
    config,
    depositAddress: factoryDepositAddress,
    minBalance: config.amountAtomic,
    readBalance: deps.readRelayerDepositBalance ?? readRelayerDepositBalance,
    fetchFunction: deps.fetchFunction,
    sleep: deps.sleep,
    log,
  })
  log(`Relayer deposit balance: ${formatUsdc(relayerBalance)} USDC`)
  if (relayerBalance < config.amountAtomic) {
    throw new Error(
      `Relayer reports ${formatUsdc(relayerBalance)} USDC at ${factoryDepositAddress}, ` +
        `but the funder expects at least ${formatUsdc(config.amountAtomic)} USDC. ` +
        "The funder and relayer are likely using different L1 token/portal/factory configuration.",
    )
  }

  log("")
  log("Submitting sweep to relayer...")
  await sweepWithState({
    config,
    state,
    deposit,
    factoryDepositAddress,
    sweepAndAwaitImpl: deps.sweepAndAwait ?? sweepAndAwait,
    fetchFunction: deps.fetchFunction,
    log,
  })

  await deleteRunState(config.stateDir)
  log("")
  log("Done: relayer job completed")
}

export async function runFundTestnetAddress(
  argv: string[] = process.argv.slice(2),
  deps: FundTestnetAddressDeps = {},
): Promise<number> {
  const logError = deps.error ?? console.error
  try {
    if (argv.includes("--help") || argv.includes("-h")) {
      ;(deps.log ?? console.log)(usage())
      return 0
    }
    await fundTestnetAddress(argv, deps)
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logError(`Error: ${scrubSecrets(message)}`)
    return 1
  }
}

export function parseFundCommand(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): FundCommandConfig {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      yes: { type: "boolean", short: "y", default: false },
      relayerUrl: { type: "string" },
      allowRemoteRelayer: { type: "boolean" },
      relayerClientSecret: { type: "string" },
      l1RpcUrl: { type: "string" },
      funderPrivateKey: { type: "string" },
      maxMintUsdc: { type: "string" },
      nonce: { type: "string" },
      timeout: { type: "string", default: "1800" },
      pollInterval: { type: "string", default: "5" },
      relayerBalanceTimeout: {
        type: "string",
        default: DEFAULT_RELAYER_BALANCE_TIMEOUT_SECONDS,
      },
      stateDir: { type: "string" },
      addressRegistryUrl: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (parsed.values.help) {
    throw new Error(usage())
  }
  if (parsed.positionals.length !== 2) {
    throw new Error("Usage: pnpm fund:testnet <aztec-address> <amount-usdc> [--yes]")
  }

  const recipient = normalizeRecipient(parsed.positionals[0]!)
  const amountInput = parsed.positionals[1]!
  const amountAtomic = parseUsdcAmount(amountInput, "amount")
  const maxMintAtomic = parseUsdcAmount(
    parsed.values.maxMintUsdc ?? env.MAX_MINT_USDC ?? DEFAULT_MAX_MINT_USDC,
    "MAX_MINT_USDC",
  )
  if (amountAtomic > maxMintAtomic) {
    throw new Error(
      `Amount ${formatUsdc(amountAtomic)} exceeds MAX_MINT_USDC ${formatUsdc(maxMintAtomic)}`,
    )
  }

  const allowRemoteRelayer =
    parsed.values.allowRemoteRelayer ?? isTruthyEnv(env.ALLOW_REMOTE_RELAYER)
  const relayerUrl = assertRelayerUrl(
    parsed.values.relayerUrl ?? env.BRIDGE_RELAYER_URL ?? env.RELAYER_URL ?? DEFAULT_RELAYER_URL,
    allowRemoteRelayer,
  )
  const relayerHeaders = relayerHeadersFromSecret(
    parsed.values.relayerClientSecret ??
      env.RELAYER_CLIENT_SECRET ??
      env.EXPO_PUBLIC_RELAYER_CLIENT_SECRET,
    relayerUrl,
  )
  const l1RpcUrl =
    parsed.values.l1RpcUrl ?? env.L1_RPC_URL_TESTNET ?? env.L1_RPC_URL ?? L1_RPC_URL.SEPOLIA
  const privateKey = normalizePrivateKey(
    parsed.values.funderPrivateKey ?? env.FUNDER_MINTER_PRIVATE_KEY,
  )

  return {
    recipient,
    amountAtomic,
    amountInput,
    maxMintAtomic,
    nonce: parsed.values.nonce ? parseNonce(parsed.values.nonce) : undefined,
    relayerUrl,
    relayerHeaders,
    l1RpcUrl,
    funderPrivateKey: privateKey,
    stateDir: parsed.values.stateDir ?? defaultStateDir(env),
    timeoutMs: parsePositiveSeconds(parsed.values.timeout!, "timeout") * 1000,
    pollIntervalMs: parsePositiveSeconds(parsed.values.pollInterval!, "pollInterval") * 1000,
    relayerBalanceTimeoutMs:
      parsePositiveSeconds(parsed.values.relayerBalanceTimeout!, "relayerBalanceTimeout") * 1000,
    yes: parsed.values.yes ?? false,
    addressRegistryUrl: parsed.values.addressRegistryUrl ?? env.ADDRESS_REGISTRY_URL,
  }
}

export function parseUsdcAmount(value: string, label: string): bigint {
  if (!/^\d+(\.\d{1,6})?$/.test(value)) {
    throw new Error(`${label} must be a positive decimal with at most ${USDC_DECIMALS} places`)
  }
  const [whole, fractional = ""] = value.split(".")
  const atomic =
    BigInt(whole) * 10n ** BigInt(USDC_DECIMALS) +
    BigInt(fractional.padEnd(USDC_DECIMALS, "0") || "0")
  if (atomic <= 0n) {
    throw new Error(`${label} must be positive`)
  }
  return atomic
}

export function formatUsdc(amountAtomic: bigint): string {
  const scale = 10n ** BigInt(USDC_DECIMALS)
  const whole = amountAtomic / scale
  const fractional = (amountAtomic % scale).toString().padStart(USDC_DECIMALS, "0")
  const trimmed = fractional.replace(/0+$/, "")
  return trimmed.length > 0 ? `${whole}.${trimmed}` : whole.toString()
}

export function parseNonce(value: string): bigint {
  if (!/^\d+$/.test(value)) {
    throw new Error("nonce must be a non-negative decimal integer")
  }
  const nonce = BigInt(value)
  const maxNonce = (1n << 59n) - 1n
  if (nonce > maxNonce) {
    throw new Error(`nonce must be less than or equal to ${maxNonce.toString()}`)
  }
  return nonce
}

export function defaultStateDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.XDG_STATE_HOME) return join(env.XDG_STATE_HOME, "obsidion-funder")
  return join(homedir(), ".obsidion", "funder")
}

export function runStatePath(stateDir: string): string {
  return join(stateDir, RUN_STATE_FILE)
}

export async function readRunState(stateDir: string): Promise<FundRunState | null> {
  try {
    const raw = await readFile(runStatePath(stateDir), "utf-8")
    return validateRunState(JSON.parse(raw))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

export async function writeRunState(stateDir: string, state: FundRunState): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  await chmod(stateDir, 0o700).catch(() => undefined)
  const path = runStatePath(stateDir)
  const tmpPath = join(dirname(path), `.${RUN_STATE_FILE}.${process.pid}.${Date.now()}.tmp`)
  await writeFile(tmpPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: "wx" })
  await chmod(tmpPath, 0o600).catch(() => undefined)
  await rename(tmpPath, path)
  await chmod(path, 0o600).catch(() => undefined)
}

export async function deleteRunState(stateDir: string): Promise<void> {
  await rm(runStatePath(stateDir), { force: true })
}

export async function checkRelayerHealth(
  relayerUrl: string,
  fetchFunction?: FetchFunction,
  relayerHeaders: Record<string, string> = {},
): Promise<void> {
  const fetchImpl = fetchFunction ?? globalThis.fetch?.bind(globalThis)
  if (!fetchImpl) throw new Error("global fetch is not available")
  const healthUrl = joinRelayerUrl(relayerUrl, "/health")
  let response: Response
  try {
    response = await fetchImpl(healthUrl, {
      method: "GET",
      ...(Object.keys(relayerHeaders).length ? { headers: relayerHeaders } : {}),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Relayer is not reachable at ${healthUrl}: ${message}`)
  }
  if (!response.ok) {
    throw new Error(`Relayer health check failed at ${healthUrl}: HTTP ${response.status}`)
  }
}

export async function readRelayerDepositBalance(
  relayerUrl: string,
  depositAddress: Address,
  fetchFunction?: FetchFunction,
  relayerHeaders: Record<string, string> = {},
): Promise<bigint> {
  const fetchImpl = fetchFunction ?? globalThis.fetch?.bind(globalThis)
  if (!fetchImpl) throw new Error("global fetch is not available")
  const balanceUrl = joinRelayerUrl(relayerUrl, `/balance/${depositAddress}`)
  let response: Response
  try {
    response = await fetchImpl(balanceUrl, {
      method: "GET",
      ...(Object.keys(relayerHeaders).length ? { headers: relayerHeaders } : {}),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Relayer balance check failed at ${balanceUrl}: ${message}`)
  }
  if (!response.ok) {
    throw new Error(`Relayer balance check failed at ${balanceUrl}: HTTP ${response.status}`)
  }
  const body = (await response.json()) as { balance?: unknown }
  if (typeof body.balance !== "string" || !/^\d+$/.test(body.balance)) {
    throw new Error(`Relayer balance check returned malformed balance for ${depositAddress}`)
  }
  return BigInt(body.balance)
}

async function waitForRelayerDepositBalance(input: {
  config: FundCommandConfig
  depositAddress: Address
  minBalance: bigint
  readBalance: typeof readRelayerDepositBalance
  fetchFunction?: FetchFunction
  sleep?: (ms: number) => Promise<void>
  log: (line: string) => void
}): Promise<bigint> {
  const { config, depositAddress, minBalance, readBalance, fetchFunction, sleep, log } = input
  const sleepImpl =
    sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const deadline = Date.now() + config.relayerBalanceTimeoutMs
  let lastBalance = 0n

  while (true) {
    lastBalance = await readBalance(
      config.relayerUrl,
      depositAddress,
      fetchFunction,
      config.relayerHeaders,
    )
    if (lastBalance >= minBalance) return lastBalance

    if (Date.now() >= deadline) return lastBalance
    log(
      `Relayer sees ${formatUsdc(
        lastBalance,
      )} USDC at ${depositAddress}; waiting for funding visibility...`,
    )
    await sleepImpl(Math.min(config.pollIntervalMs, Math.max(0, deadline - Date.now())))
  }
}

async function createRunState(
  config: FundCommandConfig,
  seedFactory: () => Hex,
  write: (state: FundRunState) => Promise<void>,
): Promise<FundRunState> {
  const seed = seedFactory()
  const state: FundRunState = {
    seed,
    nonce: (config.nonce ?? deriveNonceFromSeed(seed)).toString(),
    recipient: config.recipient,
    amountAtomic: config.amountAtomic.toString(),
    createdAt: new Date().toISOString(),
  }
  await write(state)
  return state
}

async function sweepWithState(input: {
  config: FundCommandConfig
  state: FundRunState
  deposit: FundingDeposit
  factoryDepositAddress: Address
  sweepAndAwaitImpl: typeof sweepAndAwait
  fetchFunction?: FetchFunction
  log: (line: string) => void
}): Promise<void> {
  const { config, state, deposit, factoryDepositAddress, sweepAndAwaitImpl, fetchFunction, log } =
    input
  await sweepAndAwaitImpl({
    relayerUrl: config.relayerUrl,
    relayerHeaders: config.relayerHeaders,
    body: toSweepRequestBody(deposit, factoryDepositAddress),
    existingJobId: state.jobId,
    timeoutMs: config.timeoutMs,
    pollIntervalMs: config.pollIntervalMs,
    fetchFunction,
    onJobId: async (jobId) => {
      state.jobId = jobId
      await writeRunState(config.stateDir, state)
      log(`Sweep job: ${jobId}`)
    },
    onProgress: (job) => {
      log(`Sweep status: ${job.status}${job.phase ? ` (${job.phase})` : ""}`)
    },
  } satisfies SweepAndAwaitOptions)
}

async function confirmOrThrow(
  config: FundCommandConfig,
  confirm: FundTestnetAddressDeps["confirm"],
  log: (line: string) => void,
): Promise<void> {
  const summary =
    `Fund ${config.recipient} with ${formatUsdc(config.amountAtomic)} USDC on Aztec testnet ` +
    `using ${isLoopbackUrl(config.relayerUrl) ? "local" : "remote"} relayer ${config.relayerUrl}`

  if (config.yes) {
    log("Confirmation: --yes")
    return
  }

  const approved = confirm ? await confirm(summary) : await promptConfirmation(summary)
  if (!approved) {
    throw new Error("Aborted before minting")
  }
}

async function promptConfirmation(summary: string): Promise<boolean> {
  if (!input.isTTY) {
    throw new Error("Confirmation required; rerun with --yes in non-interactive shells")
  }
  const rl = createInterface({ input, output })
  try {
    const answer = await rl.question(`${summary}\nType "yes" to continue: `)
    return answer.trim().toLowerCase() === "yes"
  } finally {
    rl.close()
  }
}

function assertStateMatches(state: FundRunState, config: FundCommandConfig): void {
  if (
    state.recipient !== config.recipient ||
    state.amountAtomic !== config.amountAtomic.toString() ||
    (config.nonce !== undefined && state.nonce !== config.nonce.toString())
  ) {
    throw new Error(
      `Existing run state at ${runStatePath(config.stateDir)} is for ${state.recipient} / ` +
        `${formatUsdc(BigInt(state.amountAtomic))} USDC / nonce ${
          state.nonce
        }; finish or remove it before starting another run`,
    )
  }
}

function validateRunState(value: unknown): FundRunState {
  if (!value || typeof value !== "object") throw new Error("Run state is not an object")
  const record = value as Partial<FundRunState>
  if (!record.seed || !/^0x[0-9a-fA-F]{64}$/.test(record.seed)) {
    throw new Error("Run state seed is missing or malformed")
  }
  if (!record.recipient || !/^0x[0-9a-fA-F]{64}$/.test(record.recipient)) {
    throw new Error("Run state recipient is missing or malformed")
  }
  if (!record.nonce || !/^\d+$/.test(record.nonce)) {
    throw new Error("Run state nonce is missing or malformed")
  }
  if (!record.amountAtomic || !/^\d+$/.test(record.amountAtomic)) {
    throw new Error("Run state amountAtomic is missing or malformed")
  }
  if (record.jobId !== undefined && typeof record.jobId !== "string") {
    throw new Error("Run state jobId is malformed")
  }
  return {
    seed: record.seed as Hex,
    nonce: record.nonce,
    recipient: record.recipient,
    amountAtomic: record.amountAtomic,
    ...(record.jobId ? { jobId: record.jobId } : {}),
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
  }
}

function normalizeRecipient(value: string): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error("Recipient must be an Aztec address in 0x-prefixed 32-byte hex form")
  }
  return AztecAddress.fromString(value).toString()
}

function normalizePrivateKey(value: string | undefined): Hex {
  const normalized = value?.startsWith("0x") ? value : value ? `0x${value}` : undefined
  if (!normalized || !HEX_PRIVATE_KEY.test(normalized)) {
    throw new Error("FUNDER_MINTER_PRIVATE_KEY is required and must be a 0x-prefixed 32-byte hex")
  }
  return normalized as Hex
}

function assertRelayerUrl(value: string, allowRemoteRelayer: boolean): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`Invalid relayer URL: ${value}`)
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Relayer URL must be an http(s) URL")
  }
  if (!isLoopbackHostname(hostname)) {
    if (!allowRemoteRelayer) {
      throw new Error("Relayer URL must be loopback unless --allowRemoteRelayer is set")
    }
    if (url.protocol !== "https:") {
      throw new Error("Remote relayer URL must use https")
    }
  }
  return url.toString().replace(/\/$/, "")
}

function relayerHeadersFromSecret(
  secret: string | undefined,
  relayerUrl: string,
): Record<string, string> {
  const trimmed = secret?.trim()
  if (trimmed) {
    return { "X-Obsidion-Client": trimmed }
  }
  if (!isLoopbackUrl(relayerUrl)) {
    throw new Error("RELAYER_CLIENT_SECRET is required for a remote relayer")
  }
  return {}
}

function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return isLoopbackHostname(url.hostname.toLowerCase().replace(/^\[|\]$/g, ""))
  } catch {
    return false
  }
}

function isLoopbackHostname(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "::1" || hostname === "0:0:0:0:0:0:0:1") {
    return true
  }

  const parts = hostname.split(".")
  return (
    parts.length === 4 &&
    parts[0] === "127" &&
    parts.every((part) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
  )
}

function isTruthyEnv(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes"
}

function parsePositiveSeconds(value: string, label: string): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive number of seconds`)
  }
  return parsed
}

function joinRelayerUrl(base: string, path: string): string {
  const url = new URL(base)
  url.pathname = `${url.pathname.replace(/\/$/, "")}${path}`
  url.search = ""
  url.hash = ""
  return url.toString()
}

function usage(): string {
  return `
Usage:
  pnpm fund:testnet <aztec-address> <amount-usdc> [options]

Required:
  FUNDER_MINTER_PRIVATE_KEY     Dedicated oxide token minter private key

Options:
  --yes, -y                     Skip interactive confirmation
  --relayerUrl <url>            Bridge-relayer URL (default ${DEFAULT_RELAYER_URL})
  --allowRemoteRelayer          Permit non-loopback HTTPS relayer URLs
  --relayerClientSecret <value> X-Obsidion-Client header for remote relayers
  --l1RpcUrl <url>              Sepolia RPC URL
  --maxMintUsdc <amount>        Per-run cap (default ${DEFAULT_MAX_MINT_USDC})
  --nonce <integer>             Override the stealth deposit nonce
  --timeout <seconds>           Sweep wait timeout (default 1800)
  --pollInterval <seconds>      Sweep poll interval (default 5)
  --relayerBalanceTimeout <sec> Wait for relayer-visible funding (default ${DEFAULT_RELAYER_BALANCE_TIMEOUT_SECONDS})
  --stateDir <path>             Resume-state directory
  --addressRegistryUrl <url>    Override address registry URL
  --help, -h                    Show this help
`.trim()
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runFundTestnetAddress().then((code) => process.exit(code))
}

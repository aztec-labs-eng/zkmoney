import { createHash, randomBytes } from "node:crypto"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  CONTRACT_SERVICE_VERSION,
  ContractService,
  Network,
  NodeContractServiceStorage,
} from "@obsidion/contracts"
import type { FetchFunction, OxideEnvProfile } from "@obsidion/core/types"
import { L1_CHAIN_ID, L1_RPC_URL } from "@obsidion/core/constants"
import {
  computeDepositAddress,
  computeSalt,
  deriveRefundBaseKeys,
  deriveStealthDepositAddress,
  deriveStealthKeys,
  extractViewingKeyNode,
  loadStealthDepositBytecode,
  StealthDepositFactoryAbi,
} from "@obsidion/l1-bridge"
import { createPublicClient, createWalletClient, getAddress, http } from "viem"
import type { Address, Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"

export const SEPOLIA_CHAIN_ID = L1_CHAIN_ID.SEPOLIA
export const USDC_DECIMALS = 6

export const assertedTokenAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "minters",
    stateMutability: "view",
    inputs: [{ name: "", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const

export interface FundingL1Addresses {
  token: Address
  portal: Address
  factory: Address
}

export interface ResolveFundingL1AddressesOptions {
  addressRegistryUrl?: string
  fetchFunction?: FetchFunction
  oxideEnvProfile?: OxideEnvProfile | null
}

export async function resolveFundingL1Addresses(
  options: ResolveFundingL1AddressesOptions = {},
): Promise<FundingL1Addresses> {
  ContractService.resetInstance()
  try {
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.TESTNET)
    const service = ContractService.getInstance(
      storage,
      undefined,
      undefined,
      Network.TESTNET,
      {
        useHardcodedArtifact: false,
        useLocalArtifactForToken: false,
        ...(options.fetchFunction ? { fetchFunction: options.fetchFunction } : {}),
        ...(options.oxideEnvProfile !== undefined
          ? { oxideEnvProfile: options.oxideEnvProfile }
          : {}),
      },
      options.addressRegistryUrl,
    )
    const oxideClient = service.getOxideClient()
    await oxideClient?.initialize()
    const tuple = oxideClient?.getCurrentTuple()
    const state = oxideClient?.getResolutionState()

    if (!oxideClient || !tuple || state?.source !== "live") {
      throw new Error(
        "Live oxide manifest did not resolve for testnet token/portal; refusing to use registry fallback",
      )
    }

    const l1 = await service.getL1Addresses()
    if (!l1.factory) {
      throw new Error("No L1 stealth deposit factory found for testnet in registry")
    }

    return {
      token: getAddress(l1.token),
      portal: getAddress(l1.portal),
      factory: getAddress(l1.factory),
    }
  } finally {
    ContractService.resetInstance()
  }
}

export interface FundingDepositInput {
  recipient: string
  seed: Hex
  addresses: FundingL1Addresses
  nonce?: bigint
  l1ChainId?: bigint
  bytecode?: Hex
}

export interface FundingDeposit {
  depositAddress: Address
  salt: Hex
  recipientHash: Hex
  refundAddress: Address
  ephemeralPublicKey: Hex
  recipient: Hex
  sharedSecret: Hex
  nonce: bigint
}

export type SweepRequestBody = Pick<
  FundingDeposit,
  "salt" | "recipientHash" | "refundAddress" | "recipient" | "sharedSecret"
> & {
  expectedDepositAddress?: Address
}

export function randomSeed(): Hex {
  return `0x${randomBytes(32).toString("hex")}` as Hex
}

export function deriveNonceFromSeed(seed: Hex): bigint {
  const digest = hashSeed(seed, "nonce")
  return BigInt(`0x${digest.subarray(0, 4).toString("hex")}`) & ((1n << 28n) - 1n)
}

export function deriveFundingDeposit(input: FundingDepositInput): FundingDeposit {
  const seed = normalizeBytes32(input.seed, "seed")
  const recipient = normalizeAztecAddress(input.recipient)
  const nonce = input.nonce ?? deriveNonceFromSeed(seed)
  const secretKey = `0x${hashSeed(seed, "keys").toString("hex")}` as Hex
  const stealthKeys = deriveStealthKeys(secretKey)
  const refundBaseKeys = deriveRefundBaseKeys(secretKey)
  const viewingKeyNodeXpriv = extractViewingKeyNode(
    stealthKeys.viewingPrivateKey,
  ).privateExtendedKey

  if (!viewingKeyNodeXpriv) {
    throw new Error("Could not derive funding viewing-key node")
  }

  const derived = deriveStealthDepositAddress({
    spendingPublicKey: stealthKeys.spendingPublicKey,
    l2Address: recipient,
    viewingKeyNodeXpriv,
    refundBasePublicKey: refundBaseKeys.refundBasePublicKey,
    nonce,
    chainId: input.l1ChainId ?? BigInt(SEPOLIA_CHAIN_ID),
    factory: input.addresses.factory,
    token: input.addresses.token,
    portal: input.addresses.portal,
    bytecode: input.bytecode ?? loadStealthDepositBytecode(),
  })

  return {
    depositAddress: getAddress(derived.depositAddress),
    salt: normalizeBytes32(derived.salt, "salt"),
    recipientHash: normalizeBytes32(derived.recipientHash, "recipientHash"),
    refundAddress: getAddress(derived.refundAddress),
    ephemeralPublicKey: derived.ephemeralPublicKey,
    recipient: recipient as Hex,
    sharedSecret: formatSharedSecretHex(derived.sharedSecret),
    nonce,
  }
}

export function toSweepRequestBody(
  deposit: FundingDeposit,
  expectedDepositAddress?: Address,
): SweepRequestBody {
  return {
    ...(expectedDepositAddress ? { expectedDepositAddress } : {}),
    salt: deposit.salt,
    recipientHash: deposit.recipientHash,
    refundAddress: deposit.refundAddress,
    recipient: deposit.recipient,
    sharedSecret: deposit.sharedSecret,
  }
}

export function independentDepositAddress(input: {
  factory: Address
  token: Address
  portal: Address
  salt: Hex
  recipientHash: Hex
  refundAddress: Address
  bytecode?: Hex
}): Address {
  return computeDepositAddress(
    input.factory,
    input.salt,
    input.recipientHash,
    input.refundAddress,
    input.token,
    input.portal,
    input.bytecode ?? loadStealthDepositBytecode(),
  )
}

export interface FundingPublicClient {
  getChainId(): Promise<number>
  getCode(args: { address: Address }): Promise<Hex | undefined>
  readContract(
    args:
      | {
          address: Address
          abi: typeof assertedTokenAbi
          functionName: "balanceOf" | "minters"
          args: readonly [Address]
        }
      | {
          address: Address
          abi: typeof StealthDepositFactoryAbi
          functionName: "computeAddress" | "computeSalt"
          args: readonly [Hex, Hex, Address, Address, Address] | readonly [Hex, Address, Address]
        },
  ): Promise<bigint | boolean | Address | Hex>
  waitForTransactionReceipt(args: { hash: Hex }): Promise<unknown>
}

export interface FundingWalletClient {
  account: { address: Address }
  writeContract(args: {
    address: Address
    abi: typeof assertedTokenAbi
    functionName: "mint"
    args: readonly [Address, bigint]
  }): Promise<Hex>
}

export interface L1ClientOptions {
  l1RpcUrl?: string
  publicClient?: FundingPublicClient
}

export interface MintL1UsdcOptions extends L1ClientOptions {
  token: Address
  to: Address
  amountAtomic: bigint
  privateKey: Hex
  walletClient?: FundingWalletClient
}

export async function readL1UsdcBalance(options: {
  token: Address
  owner: Address
  l1RpcUrl?: string
  publicClient?: FundingPublicClient
}): Promise<bigint> {
  const publicClient = options.publicClient ?? createFundingPublicClient(options.l1RpcUrl)
  await assertSepoliaChain(publicClient)
  const balance = await publicClient.readContract({
    address: options.token,
    abi: assertedTokenAbi,
    functionName: "balanceOf",
    args: [options.owner],
  })
  return balance as bigint
}

export async function resolveFactoryDepositAddress(options: {
  addresses: FundingL1Addresses
  deposit: Pick<FundingDeposit, "salt" | "recipientHash" | "refundAddress">
  l1RpcUrl?: string
  publicClient?: FundingPublicClient
}): Promise<Address> {
  const publicClient = options.publicClient ?? createFundingPublicClient(options.l1RpcUrl)
  await assertSepoliaChain(publicClient)
  const address = await publicClient.readContract({
    address: options.addresses.factory,
    abi: StealthDepositFactoryAbi,
    functionName: "computeAddress",
    args: [
      options.deposit.salt,
      options.deposit.recipientHash,
      options.deposit.refundAddress,
      options.addresses.token,
      options.addresses.portal,
    ],
  })
  return getAddress(address as Address)
}

export async function resolveFactorySalt(options: {
  addresses: FundingL1Addresses
  deposit: Pick<FundingDeposit, "recipientHash" | "refundAddress">
  l1RpcUrl?: string
  publicClient?: FundingPublicClient
}): Promise<Hex> {
  const publicClient = options.publicClient ?? createFundingPublicClient(options.l1RpcUrl)
  await assertSepoliaChain(publicClient)
  const salt = await publicClient.readContract({
    address: options.addresses.factory,
    abi: StealthDepositFactoryAbi,
    functionName: "computeSalt",
    args: [
      options.deposit.recipientHash,
      options.deposit.refundAddress,
      options.addresses.token,
    ],
  })
  return normalizeBytes32(salt as Hex, "salt")
}

/**
 * Resolve the deployable deposit address from the live factory and verify
 * sweep salts. The factory's computeAddress/computeSalt are what the relayer
 * uses on-chain; local StealthDeposit bytecode may differ from the factory's
 * baked-in version without breaking funding.
 */
export async function assertFundingDepositMatchesFactory(options: {
  addresses: FundingL1Addresses
  deposit: FundingDeposit
  l1RpcUrl?: string
  publicClient?: FundingPublicClient
}): Promise<Address> {
  const publicClient = options.publicClient ?? createFundingPublicClient(options.l1RpcUrl)
  await assertSepoliaChain(publicClient)

  const localSalt = normalizeBytes32(
    computeSalt(
      options.deposit.recipientHash,
      options.deposit.refundAddress,
      options.addresses.token,
    ),
    "salt",
  )
  if (localSalt !== options.deposit.salt) {
    throw new Error(
      "Derived salt does not match computeSalt(recipientHash, refundAddress, token)",
    )
  }

  const factorySalt = await resolveFactorySalt({
    addresses: options.addresses,
    deposit: options.deposit,
    publicClient,
  })
  if (factorySalt !== options.deposit.salt) {
    throw new Error("Derived salt does not match factory.computeSalt on Sepolia")
  }

  return resolveFactoryDepositAddress({
    addresses: options.addresses,
    deposit: options.deposit,
    publicClient,
  })
}

export function localBytecodeDepositAddress(options: {
  addresses: FundingL1Addresses
  deposit: Pick<FundingDeposit, "salt" | "recipientHash" | "refundAddress">
}): Address {
  return getAddress(
    computeDepositAddress(
      options.addresses.factory,
      options.deposit.salt,
      options.deposit.recipientHash,
      options.deposit.refundAddress,
      options.addresses.token,
      options.addresses.portal,
      loadStealthDepositBytecode(),
    ),
  )
}

export async function hasL1Bytecode(options: {
  address: Address
  l1RpcUrl?: string
  publicClient?: FundingPublicClient
}): Promise<boolean> {
  const publicClient = options.publicClient ?? createFundingPublicClient(options.l1RpcUrl)
  await assertSepoliaChain(publicClient)
  const code = await publicClient.getCode({ address: options.address })
  return code !== undefined && code !== "0x"
}

export async function mintL1Usdc(options: MintL1UsdcOptions): Promise<{ txHash: Hex }> {
  if (options.amountAtomic <= 0n) {
    throw new Error("Mint amount must be positive")
  }

  const publicClient = options.publicClient ?? createFundingPublicClient(options.l1RpcUrl)
  const walletClient =
    options.walletClient ?? createFundingWalletClient(options.privateKey, options.l1RpcUrl)

  await assertSepoliaChain(publicClient)

  const minterAllowed = await publicClient.readContract({
    address: options.token,
    abi: assertedTokenAbi,
    functionName: "minters",
    args: [walletClient.account.address],
  })
  if (!minterAllowed) {
    throw new Error(
      `Funder ${walletClient.account.address} is not registered as an oxide token minter; ask the token owner to run addMinter first`,
    )
  }

  try {
    const txHash = await walletClient.writeContract({
      address: options.token,
      abi: assertedTokenAbi,
      functionName: "mint",
      args: [options.to, options.amountAtomic],
    })
    await publicClient.waitForTransactionReceipt({ hash: txHash })
    return { txHash }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes("NotMinter")) {
      throw new Error(
        `Funder ${walletClient.account.address} is not registered as an oxide token minter; ask the token owner to run addMinter first`,
      )
    }
    throw error
  }
}

export type SweepJobStatus = "pending" | "running" | "done" | "failed"

export interface SweepJobResponse {
  id?: string
  status: SweepJobStatus
  phase?: string
  result?: unknown
  error?: string
}

export interface SweepAndAwaitOptions {
  relayerUrl: string
  relayerHeaders?: Record<string, string>
  body: SweepRequestBody
  existingJobId?: string
  timeoutMs?: number
  pollIntervalMs?: number
  fetchFunction?: FetchFunction
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  onJobId?: (jobId: string) => Promise<void> | void
  onProgress?: (job: SweepJobResponse & { jobId: string }) => Promise<void> | void
}

export interface SweepAndAwaitResult {
  jobId: string
  result?: unknown
}

export class RelayerHttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message)
  }
}

export async function sweepAndAwait(options: SweepAndAwaitOptions): Promise<SweepAndAwaitResult> {
  const fetchImpl = options.fetchFunction ?? globalThis.fetch?.bind(globalThis)
  if (!fetchImpl) throw new Error("global fetch is not available")

  const timeoutMs = options.timeoutMs ?? 30 * 60 * 1000
  const pollIntervalMs = options.pollIntervalMs ?? 5_000
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = options.now ?? (() => Date.now())
  const deadline = now() + timeoutMs

  let jobId = options.existingJobId
  if (jobId) {
    const existing = await getSweepJob(
      fetchImpl,
      options.relayerUrl,
      jobId,
      true,
      options.relayerHeaders,
    )
    if (!existing || existing.status === "failed") {
      jobId = undefined
    }
  }

  if (!jobId) {
    jobId = await postSweep(fetchImpl, options.relayerUrl, options.body, options.relayerHeaders)
    await options.onJobId?.(jobId)
  }

  let lastPhase: string | undefined
  while (now() <= deadline) {
    const job = await getSweepJob(
      fetchImpl,
      options.relayerUrl,
      jobId,
      false,
      options.relayerHeaders,
    )
    if (!job) {
      throw new RelayerHttpError(404, `Relayer sweep job ${jobId} was not found`)
    }
    const phaseKey = `${job.status}:${job.phase ?? ""}`
    if (phaseKey !== lastPhase) {
      lastPhase = phaseKey
      await options.onProgress?.({ ...job, jobId })
    }

    if (job.status === "done") {
      return { jobId, result: job.result }
    }
    if (job.status === "failed") {
      throw new Error(`Relayer sweep job ${jobId} failed: ${scrubSecrets(job.error ?? "unknown")}`)
    }
    await sleep(pollIntervalMs)
  }

  throw new Error(`Timed out waiting for relayer sweep job ${jobId}`)
}

export function scrubSecrets(value: unknown): string {
  return String(value)
    .replace(/0x[a-fA-F0-9]{64,}/g, "0x[redacted]")
    .replace(/\b[a-fA-F0-9]{64,}\b/g, "[redacted-hex]")
}

function createFundingPublicClient(l1RpcUrl = L1_RPC_URL.SEPOLIA): FundingPublicClient {
  return createPublicClient({
    chain: sepolia,
    transport: http(l1RpcUrl),
  }) as unknown as FundingPublicClient
}

function createFundingWalletClient(
  privateKey: Hex,
  l1RpcUrl = L1_RPC_URL.SEPOLIA,
): FundingWalletClient {
  const account = privateKeyToAccount(normalizePrivateKey(privateKey))
  return createWalletClient({
    account,
    chain: sepolia,
    transport: http(l1RpcUrl),
  }) as unknown as FundingWalletClient
}

async function assertSepoliaChain(publicClient: FundingPublicClient): Promise<void> {
  const chainId = await publicClient.getChainId()
  if (chainId !== SEPOLIA_CHAIN_ID) {
    throw new Error(`Expected Sepolia chainId ${SEPOLIA_CHAIN_ID}, got ${chainId}`)
  }
}

async function postSweep(
  fetchImpl: FetchFunction,
  relayerUrl: string,
  body: SweepRequestBody,
  relayerHeaders: Record<string, string> = {},
): Promise<string> {
  const response = await fetchImpl(joinRelayerUrl(relayerUrl, "/sweep"), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...relayerHeaders },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const text = await responseText(response)
    throw new RelayerHttpError(
      response.status,
      response.status === 503
        ? `Relayer is draining or unavailable: ${scrubSecrets(text)}`
        : `Relayer /sweep returned HTTP ${response.status}: ${scrubSecrets(text)}`,
    )
  }
  const json = (await response.json()) as { jobId?: unknown }
  if (typeof json.jobId !== "string" || json.jobId.length === 0) {
    throw new Error("Relayer /sweep did not return a jobId")
  }
  return json.jobId
}

async function getSweepJob(
  fetchImpl: FetchFunction,
  relayerUrl: string,
  jobId: string,
  allowMissing: boolean,
  relayerHeaders: Record<string, string> = {},
): Promise<SweepJobResponse | null> {
  const response = await fetchImpl(joinRelayerUrl(relayerUrl, `/sweep/${jobId}`), {
    method: "GET",
    ...(Object.keys(relayerHeaders).length ? { headers: relayerHeaders } : {}),
  })
  if (response.status === 404 && allowMissing) return null
  if (!response.ok) {
    const text = await responseText(response)
    throw new RelayerHttpError(
      response.status,
      response.status === 404
        ? `Relayer sweep job ${jobId} was not found`
        : `Relayer job poll returned HTTP ${response.status}: ${scrubSecrets(text)}`,
    )
  }
  const json = (await response.json()) as SweepJobResponse
  if (!["pending", "running", "done", "failed"].includes(json.status)) {
    throw new Error(`Relayer sweep job ${jobId} returned unknown status ${String(json.status)}`)
  }
  return json
}

async function responseText(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return response.statusText
  }
}

function joinRelayerUrl(base: string, path: string): string {
  const url = new URL(base)
  url.pathname = `${url.pathname.replace(/\/$/, "")}${path}`
  url.search = ""
  url.hash = ""
  return url.toString()
}

function normalizeAztecAddress(value: string): string {
  try {
    return AztecAddress.fromString(value).toString()
  } catch {
    throw new Error("Recipient must be an Aztec address in 0x-prefixed 32-byte hex form")
  }
}

function normalizePrivateKey(value: Hex): Hex {
  const normalized = value.startsWith("0x") ? value : (`0x${value}` as Hex)
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    throw new Error("FUNDER_MINTER_PRIVATE_KEY must be a 0x-prefixed 32-byte hex string")
  }
  return normalized as Hex
}

function normalizeBytes32(value: Hex, label: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`${label} must be a 0x-prefixed 32-byte hex string`)
  }
  return value.toLowerCase() as Hex
}

function hashSeed(seed: Hex, label: string): Buffer {
  const bytes = Buffer.from(seed.slice(2), "hex")
  return createHash("sha256")
    .update("obsidion:testnet-funder:")
    .update(label)
    .update(bytes)
    .digest()
}

function formatSharedSecretHex(value: bigint): Hex {
  if (value < 0n || value >= 1n << 256n) {
    throw new Error("sharedSecret is outside the 32-byte range")
  }
  return `0x${value.toString(16)}` as Hex
}

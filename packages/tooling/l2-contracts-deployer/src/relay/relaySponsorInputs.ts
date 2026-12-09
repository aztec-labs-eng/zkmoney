/**
 * The inputs of the RelaySponsor step, from the environment. The step is off unless `RELAY_LEDGER` is set.
 *
 * aztec-relay's tooling deploys the relay's own contracts: the L2 RelayLedger and the L1 RelayVault and
 * RelayExecutor. This deployer takes their addresses and deploys the sponsor that pays for the wallet's requests.
 */
import { L1_CHAIN_ID, Network } from "@obsidion/core/constants"
import { requireNonZeroL1Address, requireNonZeroL2Address } from "@obsidion/core/oxide"
import { parseAbi, type Hex, type PublicClient } from "viem"

/** A sponsored target that runs calls of its caller's choice. The operator names each one to sponsor. */
export const OPEN_TARGETS = ["entryPoint"] as const
export type OpenTarget = (typeof OPEN_TARGETS)[number]

export interface RelaySponsorInputs {
  /** The L2 RelayLedger that holds the sponsor's balance. */
  ledger: string
  /** The L1 RelayVault that the ledger is paired with. */
  vault: string
  /** The L1 RelayExecutor that runs each requested call. */
  executor: string
  /** The sponsor's admin. Absent: the deployer's admin account. */
  admin?: string
  /** The AZTEC that a full allowance holds. */
  allowance: bigint
  /** The seconds after which a spent allowance is full again. Zero never refills. */
  refillPeriod: bigint
  maxRelayTip: bigint
  maxLatencyTip: bigint
  /** The RelayWithdrawalAdapter, when the oxide manifest does not list it yet. */
  exitAdapter?: string
  openTargets: readonly OpenTarget[]
}

const AZTEC = 10n ** 18n

/**
 * What a testnet sponsor gets when the environment gives no value: an allowance of 100 AZTEC a day per user, a relay
 * tip of up to 50 AZTEC and no latency tip. Mainnet has no defaults.
 *
 * A relay tip pays for the whole gas limit of its request (`relayTipGas` of the SDK), so it is up to about half of
 * what the request takes from the allowance. A cap of half the allowance lowers no tip of a request that the
 * allowance can pay for: a lowered tip is below the relayer's cost, and the request stays unrun.
 */
export const TESTNET_RELAY_DEFAULTS = {
  allowance: 100n * AZTEC,
  refillPeriod: 86_400n,
  maxRelayTip: 50n * AZTEC,
  maxLatencyTip: 0n,
} as const

const U128_MAX = 2n ** 128n - 1n
const U64_MAX = 2n ** 64n - 1n

const VALUES = {
  allowance: { name: "RELAY_SPONSOR_ALLOWANCE", max: U128_MAX },
  refillPeriod: { name: "RELAY_SPONSOR_REFILL_PERIOD", max: U64_MAX },
  maxRelayTip: { name: "RELAY_SPONSOR_MAX_RELAY_TIP", max: U128_MAX },
  maxLatencyTip: { name: "RELAY_SPONSOR_MAX_LATENCY_TIP", max: U128_MAX },
} as const

const OTHER_NAMES = [
  "RELAY_VAULT",
  "RELAY_EXECUTOR",
  "RELAY_SPONSOR_ADMIN",
  "RELAY_EXIT_ADAPTER",
  "RELAY_SPONSOR_OPEN_TARGETS",
] as const

type Env = Record<string, string | undefined>

function address(env: Env, name: string, layer: "L1" | "L2"): string {
  try {
    return (layer === "L1" ? requireNonZeroL1Address : requireNonZeroL2Address)(env[name], name)
  } catch {
    throw new Error(`${name} must be a non-zero ${layer} address`)
  }
}

function amount(env: Env, network: Network, key: keyof typeof VALUES): bigint {
  const { name, max } = VALUES[key]
  const raw = env[name]
  if (!raw) {
    if (network === Network.MAINNET) {
      throw new Error(`${name} is required on mainnet: the relay sponsor has no mainnet defaults`)
    }
    return TESTNET_RELAY_DEFAULTS[key]
  }
  if (!/^(0|[1-9][0-9]*)$/.test(raw) || BigInt(raw) > max) {
    throw new Error(`${name} must be a decimal integer of at most ${max}`)
  }
  return BigInt(raw)
}

/** The relay inputs of a run, or undefined when the run deploys no sponsor. A partial set fails. */
export function resolveRelaySponsorInputs(
  network: Network,
  env: Env = process.env,
): RelaySponsorInputs | undefined {
  if (!env.RELAY_LEDGER) {
    const stray = [...Object.values(VALUES).map((v) => v.name), ...OTHER_NAMES].filter(
      (name) => env[name],
    )
    if (stray.length) {
      throw new Error(`${stray.join(", ")} set without RELAY_LEDGER: set it, or unset them`)
    }
    return undefined
  }
  const openTargets = (env.RELAY_SPONSOR_OPEN_TARGETS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
  const unknown = openTargets.filter((name) => !(OPEN_TARGETS as readonly string[]).includes(name))
  if (unknown.length) {
    throw new Error(
      `RELAY_SPONSOR_OPEN_TARGETS names ${unknown.join(", ")}; it takes ${OPEN_TARGETS.join(", ")}`,
    )
  }
  return {
    ledger: address(env, "RELAY_LEDGER", "L2"),
    vault: address(env, "RELAY_VAULT", "L1"),
    executor: address(env, "RELAY_EXECUTOR", "L1"),
    ...(env.RELAY_SPONSOR_ADMIN ? { admin: address(env, "RELAY_SPONSOR_ADMIN", "L2") } : {}),
    allowance: amount(env, network, "allowance"),
    refillPeriod: amount(env, network, "refillPeriod"),
    maxRelayTip: amount(env, network, "maxRelayTip"),
    maxLatencyTip: amount(env, network, "maxLatencyTip"),
    ...(env.RELAY_EXIT_ADAPTER ? { exitAdapter: address(env, "RELAY_EXIT_ADAPTER", "L1") } : {}),
    openTargets: [...new Set(openTargets)] as OpenTarget[],
  }
}

const relayVaultAbi = parseAbi([
  "function LEDGER() view returns (bytes32)",
  "function EXECUTOR() view returns (address)",
])

const same = (a: string, b: string) => BigInt(a) === BigInt(b)

/**
 * Checks on L1 that the vault is paired with the ledger and runs calls through the executor. A sponsor's ledger is
 * fixed at its deployment, so a wrong address would strand whatever is deposited for it.
 */
export async function assertRelayVault(
  l1: Pick<PublicClient, "readContract" | "getChainId">,
  inputs: Pick<RelaySponsorInputs, "ledger" | "vault" | "executor">,
  l1ChainId: number,
): Promise<void> {
  const chainId = await l1.getChainId()
  if (chainId !== l1ChainId) {
    throw new Error(
      `the L1 RPC serves chain ${chainId}, and the relay sponsor's run is on ${l1ChainId}`,
    )
  }
  const vault = inputs.vault as Hex
  const [ledger, executor] = await Promise.all([
    l1.readContract({ address: vault, abi: relayVaultAbi, functionName: "LEDGER" }),
    l1.readContract({ address: vault, abi: relayVaultAbi, functionName: "EXECUTOR" }),
  ])
  if (!same(ledger, inputs.ledger)) {
    throw new Error(`RELAY_VAULT ${inputs.vault} is paired with ledger ${ledger}, not RELAY_LEDGER`)
  }
  if (!same(executor, inputs.executor)) {
    throw new Error(
      `RELAY_VAULT ${inputs.vault} runs calls through ${executor}, not RELAY_EXECUTOR`,
    )
  }
}

/** Whether a chain is Ethereum mainnet, where the relay scripts act only when told to. */
export const isMainnetChain = (chainId: number): boolean => chainId === L1_CHAIN_ID.MAINNET

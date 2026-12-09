import { predictLegacySIPA, type LegacySipaDeployArgs } from "@obsidion/l1-contracts/legacy_sipa.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
/**
 * SIPA intent builders — the wallet-side wrappers over the vendored intent codec.
 *
 * Every SIPA commits to one word, `intentHash = keccak256(intentData)`, and its CREATE2
 * address commits to `(implementation, intentHash, plumbing)` where the implementation IS
 * the intent type (a `DepositSIPA` / `RegistrationSIPA` clone) and the plumbing names the
 * forwarding table that routes its sweeps. `intentData` and any
 * `proofs` are revealed at sweep. The record encoders, the deploy/sweep/predict encoders,
 * and the payload frame all live in `@obsidion/l1-contracts`; these builders assemble the
 * `(implementation, intentHash, intentData, proofs)` tuple one intent at a time and pack it
 * for the L2 broadcast.
 */

import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { encodeDepositIntentData, type RegistrationIntent } from "@obsidion/l1-contracts/intent.js"
import {
  buildSipaDeployAndSweepOperation,
  buildSipaSweepOperation,
} from "@obsidion/l1-contracts/sipa_sweep_operation.js"
import { depositPayoutTokenFor } from "@obsidion/l1-contracts/deposit_tokens.js"
import { DepositSubsidyAbi, SIPAAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  predictSIPA,
  readIsSIPA,
  type SipaDeployArgs,
  readSIPAImplementation,
} from "@obsidion/l1-contracts/sipa_factory.js"
import {
  IntentDepositSubsidyAbi,
  IntentSIPAAbi,
  IntentSIPAFactoryAbi,
  type IntentSipaDeployArgs,
  predictIntentSIPA,
  readIntentSIPAImplementation,
  SipaIntent as OxideSipaIntent,
} from "@obsidion/l1-contracts/intent_sipa.js"
import { sipaFactoryFor } from "@obsidion/core/oxide"
import type { SipaGeneration } from "@obsidion/core/types"
import {
  INTENT_NAMES,
  isIntentDeployArgs,
  sipaFactoryOf,
  type TypedIntent,
} from "./sipaGeneration.js"
import {
  readForwardingTableRow,
  type ForwardingTableRow,
} from "@obsidion/l1-contracts/forwarding_table.js"
import type { DomainAuthArg } from "@obsidion/l1-contracts/name_registry.js"
import {
  broadcastL1Operation,
  broadcastL1OperationPair,
  type L1OperationBroadcaster,
  type L1OperationPairBroadcaster,
} from "@obsidion/app-client/broadcaster_calls.js"
import { notifySipaRecipient, type SipaNotifier } from "@obsidion/app-client/sipa_event_calls.js"
import {
  encodeL1OperationCalldata,
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@obsidion/l1-contracts/l1_operation_calldata.js"
import {
  BaseError,
  ContractFunctionRevertedError,
  InternalRpcError,
  erc20Abi,
  keccak256,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { toRelayL1Operation } from "@obsidion/app-client/relay_calls.js"
import { chunkedContractEvents } from "../helpers/l1Logs.js"
import type { RelayOperationKind } from "../relay/relayQuote.js"
import {
  sponsoredRelayInteractions,
  type SentRelayRequest,
  type SponsoredRelay,
} from "../relay/sponsoredRelay.js"

/**
 * An unset pointer reads as the zero address rather than reverting. Deriving over it yields an
 * address whose clone can never run code, so a deposit sent there is unreachable. Fail closed.
 */
function requireBlessedImplementation(implementation: Address, family: string): Address {
  if (/^0x0+$/i.test(implementation)) {
    throw new Error(`SIPAFactory has no ${family} implementation`)
  }
  return implementation
}

/** The implementation new SIPAs of `intent` clone in `generation`. */
async function readImplementation(
  publicClient: PublicClient,
  generation: SipaGeneration,
  intent: TypedIntent,
): Promise<Address> {
  const implementation = generation.sipaFactory
    ? await readIntentSIPAImplementation(publicClient, generation.sipaFactory as Address, intent)
    : await readSIPAImplementation(publicClient, sipaFactoryOf(generation, intent))
  return requireBlessedImplementation(implementation, INTENT_NAMES[intent])
}

export const readDepositSIPAImplementation = (
  publicClient: PublicClient,
  generation: SipaGeneration,
): Promise<Address> => readImplementation(publicClient, generation, OxideSipaIntent.Deposit)

export const readRegistrationSIPAImplementation = (
  publicClient: PublicClient,
  generation: SipaGeneration,
): Promise<Address> => readImplementation(publicClient, generation, OxideSipaIntent.Registration)

export const readAddPasskeySIPAImplementation = (
  publicClient: PublicClient,
  generation: SipaGeneration,
): Promise<Address> => readImplementation(publicClient, generation, OxideSipaIntent.AddPasskey)

/**
 * An intent factory built without the `AddPasskey` intent rejects the argument in its ABI decoder:
 * a bare revert, no data. For that intent, such a revert reads as an unset pointer. A revert with
 * data, an internal RPC error, or any other failure propagates.
 */
async function readImplementationOrUnset(
  publicClient: PublicClient,
  sipaFactory: Address,
  intent: OxideSipaIntent,
): Promise<Address> {
  try {
    return await readIntentSIPAImplementation(publicClient, sipaFactory, intent)
  } catch (err) {
    if (intent === OxideSipaIntent.AddPasskey && isBareRevert(err)) return ZERO_ADDRESS
    throw err
  }
}

function isBareRevert(err: unknown): boolean {
  if (!(err instanceof BaseError)) return false
  if (err.walk((e) => e instanceof InternalRpcError)) return false
  const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError)
  return (
    reverted instanceof ContractFunctionRevertedError &&
    reverted.reason === "execution reverted" &&
    (reverted.raw === undefined || reverted.raw === "0x") &&
    reverted.data === undefined
  )
}

const ZERO_ADDRESS: Address = `0x${"00".repeat(20)}`

/**
 * Every implementation `generation` has for `intent`, the one new SIPAs clone first. A factory of one type has one.
 * The intent factory's bless replaces the current one and keeps the earlier ones blessed, so a SIPA predicted on an
 * earlier implementation still has code and still sweeps. Blesses are few and indexed, so the factory's
 * whole history is one request where the RPC allows it. Where it does not, the read covers
 * `fromBlock` to the head and misses an implementation blessed earlier and since replaced.
 */
export async function readBlessedImplementations(
  publicClient: PublicClient,
  generation: SipaGeneration,
  intent: TypedIntent,
  fromBlock = 0n,
): Promise<Address[]> {
  if (!generation.sipaFactory) {
    return [await readSIPAImplementation(publicClient, sipaFactoryOf(generation, intent))]
  }
  const sipaFactory = generation.sipaFactory as Address
  const [current, head] = await Promise.all([
    readImplementationOrUnset(publicClient, sipaFactory, intent),
    publicClient.getBlockNumber(),
  ])
  const request = {
    address: sipaFactory,
    abi: IntentSIPAFactoryAbi,
    eventName: "ImplementationBlessed",
    args: { intent },
  }
  const logs = (await publicClient
    .getContractEvents({ ...request, fromBlock: 0n, toBlock: head } as never)
    .catch(() => chunkedContractEvents(publicClient, request, fromBlock, head))) as {
    args: { implementation: Address; intent: number | bigint }
  }[]
  const seen = new Set<string>()
  const blessed: Address[] = []
  const add = (implementation: Address) => {
    if (/^0x0+$/i.test(implementation) || seen.has(implementation.toLowerCase())) return
    seen.add(implementation.toLowerCase())
    blessed.push(implementation)
  }
  add(current)
  for (const { args } of logs) if (Number(args.intent) === intent) add(args.implementation)
  return blessed
}

const TYPED_INTENTS = [
  OxideSipaIntent.Deposit,
  OxideSipaIntent.Registration,
  OxideSipaIntent.AddPasskey,
] as const

/**
 * The intent a deployed clone was cloned for, as `generation`'s factories derive it from the clone's
 * own code and arguments: `None` for an address that is not one of their clones.
 */
export async function readSipaIntent(
  publicClient: PublicClient,
  generation: SipaGeneration,
  clone: Address,
): Promise<OxideSipaIntent> {
  if (generation.sipaFactory) {
    return Number(
      await publicClient.readContract({
        address: generation.sipaFactory as Address,
        abi: IntentSIPAFactoryAbi,
        functionName: "sipaIntentOf",
        args: [clone],
      }),
    ) as OxideSipaIntent
  }
  for (const intent of TYPED_INTENTS) {
    const factory = sipaFactoryFor(generation, INTENT_NAMES[intent])
    if (factory && (await readIsSIPA(publicClient, factory as Address, clone))) return intent
  }
  return OxideSipaIntent.None
}

/**
 * The implementation a deployed clone delegates to, read from the clone's own code. The zero address
 * for an address without a clone's code.
 */
export async function readSipaCloneImplementation(
  publicClient: PublicClient,
  generation: SipaGeneration,
  clone: Address,
): Promise<Address> {
  if (generation.sipaFactory) {
    return (await publicClient.readContract({
      address: generation.sipaFactory as Address,
      abi: IntentSIPAFactoryAbi,
      functionName: "cloneImplementation",
      args: [clone],
    })) as Address
  }
  const intent = await readSipaIntent(publicClient, generation, clone)
  if (intent === OxideSipaIntent.None) return ZERO_ADDRESS
  return readSIPAImplementation(publicClient, sipaFactoryOf(generation, intent as TypedIntent))
}

/** The arguments a deployed clone was cloned with, as the clone reports them. */
export interface SipaCloneArgs {
  intentHash: Hex
  recoveryCommitment: Hex
  forwardingTable: Address
  resweepable: boolean
}

/** Reads the arguments of a deployed clone of `generation`. */
export async function readSipaCloneArgs(
  publicClient: PublicClient,
  generation: SipaGeneration,
  clone: Address,
): Promise<SipaCloneArgs> {
  const read = (functionName: "intentHash" | "recoveryCommitment" | "resweepable") =>
    publicClient.readContract({ address: clone, abi: SIPAAbi, functionName })
  const table = generation.sipaFactory
    ? publicClient.readContract({
        address: clone,
        abi: IntentSIPAAbi,
        functionName: "forwardingTable",
      })
    : publicClient.readContract({ address: clone, abi: SIPAAbi, functionName: "FORWARDING_TABLE" })
  const [intentHash, recoveryCommitment, forwardingTable, resweepable] = await Promise.all([
    read("intentHash"),
    read("recoveryCommitment"),
    table,
    read("resweepable"),
  ])
  return {
    intentHash: intentHash as Hex,
    recoveryCommitment: recoveryCommitment as Hex,
    forwardingTable: forwardingTable as Address,
    resweepable: resweepable as boolean,
  }
}

/** The address `sipaFactory.predictSIPA` returns for `args`, by the factory generation the args belong to. */
export function predictSipaAddress(
  publicClient: PublicClient,
  sipaFactory: Address,
  args: SipaDeployArgs | IntentSipaDeployArgs | LegacySipaDeployArgs,
): Promise<Address> {
  if ("recoveryAddress" in args) return predictLegacySIPA(publicClient, sipaFactory, args)
  return isIntentDeployArgs(args)
    ? predictIntentSIPA(publicClient, sipaFactory, args)
    : predictSIPA(publicClient, sipaFactory, args)
}

/**
 * `DepositSubsidy.$depositConfig()`: the profit the subsidy pays a relayer on top of the gas it
 * prices (the sweep fee caps it), the most it pays for one sweep, and the least a sweep must credit
 * on L2 to be paid at all.
 */
export interface DepositSubsidyConfig {
  targetRelayerProfit: bigint
  maxSubsidyPerOperation: bigint
  minCreditedAmount: bigint
}

export async function readDepositSubsidyConfig(
  publicClient: PublicClient,
  depositSubsidy: Address,
): Promise<DepositSubsidyConfig> {
  const [targetRelayerProfit, maxSubsidyPerOperation, minCreditedAmount] =
    (await publicClient.readContract({
      address: depositSubsidy,
      abi: DepositSubsidyAbi,
      functionName: "$depositConfig",
    })) as readonly [bigint, bigint, bigint]
  return { targetRelayerProfit, maxSubsidyPerOperation, minCreditedAmount }
}

export type SweepRouteDeadReason =
  | "the forwarding table has no row for the token and intent"
  | "the subsidy pays no relayer profit"
  | "the row's tip is zero, so the subsidy pays no relayer profit"
  | "the row's tip is zero, so no relayer is paid"
  | "the subsidy's cap is zero"
  | "the subsidy holds none of the token"

export type SweepRouteLiveness =
  | { live: true; row: ForwardingTableRow; config: DepositSubsidyConfig; balance: bigint }
  | { live: false; reason: SweepRouteDeadReason }

/**
 * Whether a sweep of `token` for `intent` is configured to pay a relayer: the row exists, the
 * subsidy pays a profit on top of the gas, and it can pay. An add-passkey sweep is paid by the
 * row's tip alone (the subsidy's ceiling for it is 0), so only the row and its tip gate it.
 * Configuration only; a quote says whether it pays enough.
 */
export async function readSweepRouteLiveness(
  publicClient: PublicClient,
  args: {
    forwardingTable: Address
    token: Address
    depositSubsidy: Address
    intent: OxideSipaIntent
    /** What the table keys the intent's rows by; see `sipaRowKey`. */
    rowKey: Address | OxideSipaIntent
  },
): Promise<SweepRouteLiveness> {
  const [row, config, balance] = await Promise.all([
    readForwardingTableRow(publicClient, args.forwardingTable, args.token, args.rowKey),
    readDepositSubsidyConfig(publicClient, args.depositSubsidy),
    publicClient.readContract({
      address: args.token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [args.depositSubsidy],
    }),
  ])
  if (!row)
    return { live: false, reason: "the forwarding table has no row for the token and intent" }
  if (args.intent === OxideSipaIntent.AddPasskey) {
    if (row.sweepTip === 0n) {
      return { live: false, reason: "the row's tip is zero, so no relayer is paid" }
    }
    return { live: true, row, config, balance }
  }
  if (config.targetRelayerProfit === 0n) {
    return { live: false, reason: "the subsidy pays no relayer profit" }
  }
  if (row.sweepTip === 0n) {
    return { live: false, reason: "the row's tip is zero, so the subsidy pays no relayer profit" }
  }
  if (config.maxSubsidyPerOperation === 0n) {
    return { live: false, reason: "the subsidy's cap is zero" }
  }
  if (balance === 0n) return { live: false, reason: "the subsidy holds none of the token" }
  return { live: true, row, config, balance }
}

/** A built intent: what a SIPA commits to plus what the sweep reveals. */
export interface SipaIntent {
  /** The intent-type implementation each SIPA clones (`DepositSIPA` / `RegistrationSIPA`). */
  implementation: Address
  /** `keccak256(intentData)` — the single committed word, baked into the clone. */
  intentHash: Hex
  /** The abi-encoded intent record, re-hashed against `intentHash` at sweep. */
  intentData: Hex
  /** Non-committed data the intent's `_execute` consumes; `0x` for a deposit. */
  proofs: Hex
}

/**
 * The deposit intent: forward the whole balance to an L2 recipient, no fee, no side effect.
 * `implementation` is the factory's `implementationFor(Deposit)`.
 */
export function buildDepositIntent(params: {
  implementation: Address
  recipientCommitment: Hex
}): SipaIntent {
  const intentData = encodeDepositIntentData(params.recipientCommitment)
  return {
    implementation: params.implementation,
    intentHash: keccak256(intentData),
    intentData,
    proofs: "0x",
  }
}

/** Split a `bytes32` intentHash into the two big-endian u128 limbs the `SIPA` event carries. */
export function splitIntentHash(intentHash: Hex): { hi: bigint; lo: bigint } {
  const value = BigInt(intentHash)
  return { hi: value >> 128n, lo: value & ((1n << 128n) - 1n) }
}

/** What the recipient of a SIPA learns from its `SIPA` event. */
export interface SipaNotification {
  recipient: AztecAddress
  sharedSecretSalt: Fr
  resweepable: boolean
  /** `keccak256(intentData)`, the word the SIPA address commits to. */
  intentHash: Hex
}

/** The Broadcaster calls a SIPA broadcast makes: one operation per call, or two in the pair tier. */
export type SipaOperationBroadcaster = L1OperationBroadcaster & L1OperationPairBroadcaster

const fitsPairTier = (operation: BroadcastL1Operation) =>
  encodeL1OperationCalldata(operation.calldata).tier.method === "broadcast_l1_operation_2k"

/**
 * Publish a SIPA: the token's `SIPA` event to its recipient, then the L1 operations that sweep it. The calls must ride
 * one L2 tx, and a sponsored tx carries at most `MAX_SPONSORED_CALLS`, so operations that fit the 2k tier ride two per
 * call.
 */
export function buildSipaBroadcast(
  token: SipaNotifier,
  broadcaster: SipaOperationBroadcaster,
  notification: SipaNotification,
  operations: BroadcastL1Operation[],
): ContractFunctionInteraction[] {
  const { recipient, ...event } = notification
  const pairable = operations.filter(fitsPairTier)
  const pairs = Array.from({ length: Math.floor(pairable.length / 2) }, (_, i) =>
    broadcastL1OperationPair(broadcaster, [pairable[2 * i]!, pairable[2 * i + 1]!]),
  )
  const singles = [
    ...operations.filter((operation) => !fitsPairTier(operation)),
    ...pairable.slice(pairs.length * 2),
  ].map((operation) => broadcastL1Operation(broadcaster, operation))
  return [notifySipaRecipient(token, recipient, event), ...pairs, ...singles]
}

/** Re-exported so a caller names the intent/auth shapes the builders take from one import site. */
export type { RegistrationIntent, DomainAuthArg }
export type { RegistrationProofs, R1InstallArg } from "@obsidion/l1-contracts/intent.js"
export type { K1PointArg } from "@obsidion/l1-contracts/account_metadata_registry.js"
/** Re-exported so an out-of-workspace caller (the web wallet's registration broadcast) can assemble a
 *  registration intent's `proofs` without importing the vendored package directly. */
export { encodeRegistrationProofs } from "@obsidion/l1-contracts/intent.js"

export { buildSipaDeployAndSweepOperation } from "@obsidion/l1-contracts/sipa_sweep_operation.js"
export {
  predictAccountAddress,
  predictAccountAddressLocally,
  encodeAccountInitCode,
} from "@obsidion/l1-contracts/account.js"
export { depositPayoutTokenFor } from "@obsidion/l1-contracts/deposit_tokens.js"
export { SipaIntent as OxideSipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
export {
  isIntentGeneration,
  sipaFactoryOf,
  isIntentDeployArgs,
  sipaRowKey,
  type TypedIntent,
} from "./sipaGeneration.js"
export { L1OperationCondition } from "@obsidion/l1-contracts/l1_operation_calldata.js"
export { predictLegacySIPA } from "@obsidion/l1-contracts/legacy_sipa.js"

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** One token a SIPA broadcast sweeps, through the deposit subsidy of the row the sweep settles on. */
export interface SipaSweepRoute {
  /** The token the SIPA is funded with: the swept token and the balance the relayer waits for. */
  token: Address
  /** The settling row's portal. */
  portal: Address
  /** The settling row's subsidy. It pays the sweep and must serve `portal`. */
  depositSubsidy: Address
}

/** The SIPA a deploy-and-sweep must deploy, and the routes whose subsidies deploy it. */
export interface SubsidySweepTarget {
  routes: readonly Pick<SipaSweepRoute, "portal" | "depositSubsidy">[]
  sipaFactory: Address
  intent: OxideSipaIntent
  deployArgs: SipaDeployArgs | IntentSipaDeployArgs
  intentData: Hex
  sipa: Address
}

/**
 * The factory clones another implementation than the one the SIPA was derived from: a later change
 * superseded it. The subsidy check's other refusals are a deployment or wallet fault instead.
 */
export class SupersededImplementationError extends Error {
  constructor(depositSubsidy: Address, sipa: Address, implementation: Address) {
    super(
      `Deposit subsidy ${depositSubsidy} would not sweep SIPA ${sipa}: the factory's implementation is ${implementation}`,
    )
    this.name = "SupersededImplementationError"
  }
}

/**
 * `DepositSubsidy.deployAndSweepForSubsidy` deploys the SIPA it derives from the factory and sweeps only into its own
 * portal. Refuse to publish unless every route's subsidy deploys `sipa` and serves the route's portal: otherwise a
 * funded address is never swept. A SIPA that has code is swept as is.
 */
export async function assertSubsidySweepsSipa(
  publicClient: PublicClient,
  params: SubsidySweepTarget,
): Promise<void> {
  const portals = new Map<string, Address>()
  for (const { depositSubsidy, portal } of params.routes) {
    const known = portals.get(depositSubsidy.toLowerCase())
    if (known && !sameAddress(known, portal)) {
      throw new Error(
        `Deposit subsidy ${depositSubsidy} is routed for portals ${known} and ${portal}`,
      )
    }
    portals.set(depositSubsidy.toLowerCase(), portal)
  }
  if (!portals.size) throw new Error("A SIPA broadcast needs at least one sweep route")
  await Promise.all(
    [...portals].map(([depositSubsidy, portal]) =>
      assertOneSubsidySweepsSipa(publicClient, {
        ...params,
        depositSubsidy: depositSubsidy as Address,
        portal,
      }),
    ),
  )
}

async function assertOneSubsidySweepsSipa(
  publicClient: PublicClient,
  params: Omit<SubsidySweepTarget, "routes"> & { depositSubsidy: Address; portal: Address },
): Promise<void> {
  const { depositSubsidy, deployArgs } = params
  const refuse = (reason: string): never => {
    throw new Error(
      `Deposit subsidy ${depositSubsidy} would not sweep SIPA ${params.sipa}: ${reason}`,
    )
  }
  const portal = await publicClient.readContract({
    address: depositSubsidy,
    abi: DepositSubsidyAbi,
    functionName: "PORTAL",
  })
  if (!sameAddress(portal, params.portal))
    refuse(`it serves portal ${portal}, not ${params.portal}`)
  const intentHash = keccak256(params.intentData)
  if (intentHash.toLowerCase() !== deployArgs.intentHash.toLowerCase()) {
    refuse(`the intent data hashes to ${intentHash}, not ${deployArgs.intentHash}`)
  }
  const predicted = isIntentDeployArgs(deployArgs)
    ? await predictIntentSipa(publicClient, { ...params, deployArgs }, refuse)
    : await predictTypedSipa(publicClient, { ...params, deployArgs }, refuse)
  if (!sameAddress(predicted, params.sipa)) refuse(`it would deploy ${predicted}`)
}

/** The SIPA an intent factory's subsidy deploys: through its own factory, at its portal's rollup version. */
async function predictIntentSipa(
  publicClient: PublicClient,
  params: {
    depositSubsidy: Address
    sipaFactory: Address
    intent: OxideSipaIntent
    sipa: Address
  } & {
    deployArgs: IntentSipaDeployArgs
  },
  refuse: (reason: string) => never,
): Promise<Address> {
  const { depositSubsidy, deployArgs } = params
  const [sipaFactory, rollupVersion] = await Promise.all([
    publicClient.readContract({
      address: depositSubsidy,
      abi: IntentDepositSubsidyAbi,
      functionName: "SIPA_FACTORY",
    }),
    publicClient.readContract({
      address: depositSubsidy,
      abi: IntentDepositSubsidyAbi,
      functionName: "ROLLUP_VERSION",
    }),
  ])
  if (!sameAddress(sipaFactory, params.sipaFactory)) refuse(`it deploys through ${sipaFactory}`)
  const implementation = await readIntentSIPAImplementation(
    publicClient,
    sipaFactory,
    params.intent,
  )
  if (!sameAddress(implementation, deployArgs.implementation)) {
    throw new SupersededImplementationError(depositSubsidy, params.sipa, implementation)
  }
  return predictIntentSIPA(publicClient, sipaFactory, {
    ...deployArgs,
    implementation,
    rollupVersion,
  })
}

/** The SIPA a subsidy deploys through a factory it lists. */
async function predictTypedSipa(
  publicClient: PublicClient,
  params: { depositSubsidy: Address; sipaFactory: Address } & { deployArgs: SipaDeployArgs },
  refuse: (reason: string) => never,
): Promise<Address> {
  const { depositSubsidy, sipaFactory, deployArgs } = params
  const [[listed], implementation] = await Promise.all([
    publicClient.readContract({
      address: depositSubsidy,
      abi: DepositSubsidyAbi,
      functionName: "$sweepGasCeilings",
      args: [sipaFactory],
    }),
    readSIPAImplementation(publicClient, sipaFactory),
  ])
  if (!listed) refuse(`it does not list factory ${sipaFactory}`)
  if (!sameAddress(implementation, deployArgs.implementation)) {
    refuse(`factory ${sipaFactory} clones ${implementation}`)
  }
  return predictSIPA(publicClient, sipaFactory, deployArgs)
}

/** A SIPA to publish: who learns of it, and what sweeps it. */
export type SipaSweepParams = SipaNotification & {
  sipa: Address
  deployed: boolean
  sipaFactory: Address
  intent: OxideSipaIntent
  deployArgs: SipaDeployArgs | IntentSipaDeployArgs | LegacySipaDeployArgs
  intentData: Hex
  proofs: Hex
  chainId: bigint
  routes: readonly SipaSweepRoute[]
}

/**
 * One sweep operation per route, deploying the SIPA first when it has no code. `relayer` is the address the SIPA
 * pays its sweep tip to.
 */
function sipaSweepOperations(params: SipaSweepParams, relayer: Address): BroadcastL1Operation[] {
  const byToken = new Map<string, SipaSweepRoute>()
  for (const route of params.routes) {
    const known = byToken.get(route.token.toLowerCase())
    if (
      known &&
      (!sameAddress(known.depositSubsidy, route.depositSubsidy) ||
        !sameAddress(known.portal, route.portal))
    ) {
      throw new Error(`Token ${route.token} is routed through two rows`)
    }
    byToken.set(route.token.toLowerCase(), known ?? route)
  }
  const routes = [...byToken.values()]
  if (!routes.length) throw new Error("A SIPA broadcast needs at least one sweep route")
  return routes.map(({ token, depositSubsidy }) => {
    const sweep = {
      sipa: params.sipa,
      sweepArgs: {
        token,
        relayer,
        intentData: params.intentData,
        proofs: params.proofs,
      },
      depositSubsidy,
      payoutToken: depositPayoutTokenFor(
        params.chainId,
        EthAddress.fromString(token),
      ).toString() as Address,
      condition: L1OperationCondition.balance(
        EthAddress.fromString(token),
        EthAddress.fromString(params.sipa),
      ),
    }
    return params.deployed
      ? buildSipaSweepOperation(sweep)
      : buildSipaDeployAndSweepOperation({
          ...sweep,
          sipaFactory: params.sipaFactory,
          deployArgs: isIntentDeployArgs(params.deployArgs)
            ? { ...params.deployArgs, intent: params.intent }
            : params.deployArgs,
        })
  })
}

/**
 * Publish a SIPA with one sweep operation per route, deploying it first when it has no code. A relayer never rewrites
 * an operation, so a token without a route is never swept.
 */
export function buildSipaSweepBroadcasts(
  notifier: SipaNotifier,
  broadcaster: SipaOperationBroadcaster,
  params: SipaSweepParams & { operationExecutor: Address },
): ContractFunctionInteraction[] {
  return buildSipaBroadcast(
    notifier,
    broadcaster,
    params,
    sipaSweepOperations(params, params.operationExecutor),
  )
}

/** The relay sponsor that pays for a SIPA's sweeps, and where the SIPA sends its sweep tip. */
export interface SipaSweepRelay extends SponsoredRelay {
  /**
   * The forwarding table's fee beneficiary. The relay vault pays the relayer, so the tip the SIPA takes off the
   * balance joins the beneficiary's fee.
   */
  tipRecipient: Address
}

const SWEEP_KINDS: Partial<Record<OxideSipaIntent, RelayOperationKind>> = {
  [OxideSipaIntent.Deposit]: "depositSweep",
  [OxideSipaIntent.Registration]: "registrationSweep",
  [OxideSipaIntent.AddPasskey]: "addPasskeySweep",
}

/**
 * Publish a SIPA through the relay sponsor: the token's `SIPA` event to its recipient, `subscribe` when the payer
 * holds no allowance, then one relay request per route. The calls ride one L2 tx.
 *
 * Each request calls the route's deposit subsidy, as a broadcast does, because the sponsor pays for a call by its
 * target and every SIPA has its own address. The subsidy sweeps the SIPA, deploying it first when it has no code, and
 * pays no subsidy to a caller that is not its operation executor. A request runs once a relayer sees it and reverts
 * until the SIPA holds the route's token, so publish it when the funds are due within its deadline.
 */
export async function buildSipaSweepRelays(
  notifier: SipaNotifier,
  relay: SipaSweepRelay,
  params: SipaSweepParams,
): Promise<{ interactions: ContractFunctionInteraction[]; requests: SentRelayRequest[] }> {
  if (/^0x0*$/i.test(relay.tipRecipient)) {
    throw new Error("A relayed sweep needs a tip recipient that is not zero")
  }
  const { recipient, ...event } = params
  const kind = SWEEP_KINDS[params.intent]
  if (!kind) throw new Error(`No relayed sweep for SIPA intent ${params.intent}`)
  const { interactions, requests } = await sponsoredRelayInteractions(
    relay,
    sipaSweepOperations(params, relay.tipRecipient).map((operation) => ({
      operation: toRelayL1Operation(operation),
      kind,
    })),
  )
  return {
    interactions: [notifySipaRecipient(notifier, recipient, event), ...interactions],
    requests,
  }
}

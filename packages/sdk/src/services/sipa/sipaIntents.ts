import type { LegacySipaDeployArgs } from "@oxide/l1-contracts/legacy_sipa.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
/**
 * SIPA intent builders — the wallet-side wrappers over the vendored intent codec.
 *
 * Every SIPA commits to one word, `intentHash = keccak256(intentData)`, and its CREATE2
 * address commits to `(factory, intentHash, recoveryCommitment, resweepable)`. Each intent has its
 * own factory, which clones one implementation (`DepositSIPA` / `RegistrationSIPA` / ...) and pins
 * the forwarding table that routes its sweeps. `intentData` and any `proofs` are revealed at
 * sweep. The record encoders, the deploy/sweep/predict encoders, and the payload frame all live in
 * `@oxide/l1-contracts`; these builders assemble the `(implementation, intentHash, intentData,
 * proofs)` tuple one intent at a time and pack it for the L2 broadcast.
 */

import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  encodeDepositIntentData,
  buildSipaDeployAndSweepOperation,
  buildSipaSweepOperation,
  depositPayoutTokenFor,
  DepositSubsidyAbi,
  predictSIPA,
  type SipaDeployArgs,
  encodeRegistrationIntentData,
  encodeRegistrationProofs,
  readForwardingTableRow,
  readIsSIPA,
  readSIPAImplementation,
  DepositSIPAFactoryAbi,
  SIPAAbi,
  type DomainAuthArg,
  type ForwardingTableRow,
  type R1InstallArg,
  type RegistrationIntent,
  type SignedTermsArg,
} from "@oxide/l1-contracts"
import {
  broadcastL1Operation,
  broadcastL1OperationPair,
  type L1OperationBroadcaster,
  type L1OperationPairBroadcaster,
} from "@oxide/oxide-client/broadcaster_calls.js"
import { notifySipaRecipient, type SipaNotifier } from "@oxide/oxide-client/sipa_event_calls.js"
import {
  encodeL1OperationCalldata,
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import { erc20Abi, keccak256, toHex, type Address, type Hex, type PublicClient } from "viem"
import type { SipaIntentName } from "@obsidion/core/oxide"

/** Fail closed on a factory without an implementation: a deposit sent to its clone is unreachable. */
function requireImplementation(implementation: Address, family: string): Address {
  if (/^0x0+$/i.test(implementation)) {
    throw new Error(`The ${family} SIPA factory has no implementation`)
  }
  return implementation
}

/** The implementation the deposit factory clones. */
export async function readDepositSIPAImplementation(
  publicClient: PublicClient,
  depositSIPAFactory: Address,
): Promise<Address> {
  return requireImplementation(
    await readSIPAImplementation(publicClient, depositSIPAFactory),
    "deposit",
  )
}

/** The implementation the registration factory clones. */
export async function readRegistrationSIPAImplementation(
  publicClient: PublicClient,
  registrationSIPAFactory: Address,
): Promise<Address> {
  return requireImplementation(
    await readSIPAImplementation(publicClient, registrationSIPAFactory),
    "registration",
  )
}

/** The implementation the add-passkey factory clones. */
export async function readAddPasskeySIPAImplementation(
  publicClient: PublicClient,
  addPasskeySIPAFactory: Address,
): Promise<Address> {
  return requireImplementation(
    await readSIPAImplementation(publicClient, addPasskeySIPAFactory),
    "add-passkey",
  )
}

/**
 * The first of `factories` that deployed `clone`, or will deploy it from its implementation. Null for an address that
 * no factory vouches for.
 */
export async function readSipaFactoryOfClone(
  publicClient: PublicClient,
  factories: readonly Address[],
  clone: Address,
): Promise<Address | null> {
  for (const factory of factories) {
    if (await readIsSIPA(publicClient, factory, clone)) return factory
  }
  return null
}

/**
 * The implementation a deployed clone delegates to, read from the clone's own code. The zero address
 * for an address without a clone's code.
 */
export async function readSipaCloneImplementation(
  publicClient: PublicClient,
  sipaFactory: Address,
  clone: Address,
): Promise<Address> {
  return (await publicClient.readContract({
    address: sipaFactory,
    abi: DepositSIPAFactoryAbi,
    functionName: "cloneImplementation",
    args: [clone],
  })) as Address
}

/** The arguments a deployed clone was cloned with, and the table its implementation pins. */
export interface SipaCloneState {
  intentHash: Hex
  recoveryCommitment: Hex
  forwardingTable: Address
  resweepable: boolean
}

/** Reads a deployed clone's arguments and table from the clone. */
export async function readSipaCloneArgs(
  publicClient: PublicClient,
  clone: Address,
): Promise<SipaCloneState> {
  const read = (
    functionName: "intentHash" | "recoveryCommitment" | "FORWARDING_TABLE" | "resweepable",
  ) => publicClient.readContract({ address: clone, abi: SIPAAbi, functionName })
  const [intentHash, recoveryCommitment, forwardingTable, resweepable] = await Promise.all([
    read("intentHash"),
    read("recoveryCommitment"),
    read("FORWARDING_TABLE"),
    read("resweepable"),
  ])
  return {
    intentHash: intentHash as Hex,
    recoveryCommitment: recoveryCommitment as Hex,
    forwardingTable: forwardingTable as Address,
    resweepable: resweepable as boolean,
  }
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
  | "the forwarding table has no row for the token and factory"
  | "the subsidy pays no relayer profit"
  | "the row's tip is zero, so the subsidy pays no relayer profit"
  | "the row's tip is zero, so no relayer is paid"
  | "the subsidy's cap is zero"
  | "the subsidy holds none of the token"

export type SweepRouteLiveness =
  | { live: true; row: ForwardingTableRow; config: DepositSubsidyConfig; balance: bigint }
  | { live: false; reason: SweepRouteDeadReason }

/**
 * Whether a sweep of `token` by a SIPA of `sipaFactory` is configured to pay a relayer: the row
 * exists, the subsidy pays a profit on top of the gas, and it can pay. An add-passkey sweep is paid
 * by the row's tip alone (the subsidy's ceiling for it is 0), so only the row and its tip gate it.
 * Configuration only; a quote says whether it pays enough.
 */
export async function readSweepRouteLiveness(
  publicClient: PublicClient,
  args: {
    forwardingTable: Address
    token: Address
    depositSubsidy: Address
    sipaFactory: Address
    intent: SipaIntentName
  },
): Promise<SweepRouteLiveness> {
  const [row, config, balance] = await Promise.all([
    readForwardingTableRow(publicClient, args.forwardingTable, args.token, args.sipaFactory),
    readDepositSubsidyConfig(publicClient, args.depositSubsidy),
    publicClient.readContract({
      address: args.token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [args.depositSubsidy],
    }),
  ])
  if (!row)
    return { live: false, reason: "the forwarding table has no row for the token and factory" }
  if (args.intent === "add-passkey") {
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
 * `implementation` is the deposit factory's `IMPLEMENTATION`.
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

/**
 * The registration intent: register the identity record, fee to the table's beneficiary, remainder
 * to the owner. `implementation` is the registration factory's `IMPLEMENTATION`.
 */
export function buildRegistrationIntent(params: {
  implementation: Address
  intent: RegistrationIntent
  consentSig: Hex
  bootstrap: Address
  domainAuth: DomainAuthArg
  signedTerms: SignedTermsArg
  r1Install: R1InstallArg
}): SipaIntent {
  const intentData = encodeRegistrationIntentData(params.intent)
  const proofs = encodeRegistrationProofs({
    consentSig: params.consentSig,
    bootstrap: params.bootstrap,
    domainAuth: params.domainAuth,
    signedTerms: params.signedTerms,
    r1Install: params.r1Install,
  })
  return {
    implementation: params.implementation,
    intentHash: keccak256(intentData),
    intentData,
    proofs,
  }
}

/** Split a `bytes32` intentHash into the two big-endian u128 limbs the `SIPA` event carries. */
export function splitIntentHash(intentHash: Hex): { hi: bigint; lo: bigint } {
  const value = BigInt(intentHash)
  return { hi: value >> 128n, lo: value & ((1n << 128n) - 1n) }
}

/** Recombine the event's two big-endian u128 limbs back into the `bytes32` intentHash. */
export function joinIntentHash(hi: bigint, lo: bigint): Hex {
  return toHex((hi << 128n) | lo, { size: 32 })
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
export type { RegistrationProofs, R1InstallArg, K1PointArg } from "@oxide/l1-contracts"
/** Re-exported so an out-of-workspace caller (the web wallet's registration broadcast) can assemble a
 *  registration intent's `proofs` without importing the vendored package directly. */
export { encodeRegistrationProofs } from "@oxide/l1-contracts"

export {
  buildSipaDeployAndSweepOperation,
  predictAccountAddress,
  predictAccountAddressLocally,
  encodeAccountInitCode,
  depositPayoutTokenFor,
} from "@oxide/l1-contracts"
export { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
export { predictLegacySIPA } from "@oxide/l1-contracts/legacy_sipa.js"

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
  deployArgs: SipaDeployArgs
  intentData: Hex
  sipa: Address
}

/**
 * The factory clones another implementation than the one the SIPA was derived from: the SIPA was
 * derived under another factory. The subsidy check's other refusals are a deployment or wallet
 * fault instead.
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
 * `DepositSubsidy.deployAndSweepForSubsidy` deploys the SIPA through the broadcast's factory, when the subsidy lists that
 * factory, and sweeps only into its own portal. Refuse to publish unless every route's subsidy lists the factory, serves
 * the route's portal and deploys `sipa`: otherwise a funded address is never swept. A SIPA that has code is swept as is.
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
  const { depositSubsidy, deployArgs, sipaFactory } = params
  const [portal, [listed]] = await Promise.all([
    publicClient.readContract({
      address: depositSubsidy,
      abi: DepositSubsidyAbi,
      functionName: "PORTAL",
    }),
    publicClient.readContract({
      address: depositSubsidy,
      abi: DepositSubsidyAbi,
      functionName: "$sweepGasCeilings",
      args: [sipaFactory],
    }),
  ])
  const refuse = (reason: string) => {
    throw new Error(
      `Deposit subsidy ${depositSubsidy} would not sweep SIPA ${params.sipa}: ${reason}`,
    )
  }
  if (!sameAddress(portal, params.portal))
    refuse(`it serves portal ${portal}, not ${params.portal}`)
  if (!listed) refuse(`it does not list factory ${sipaFactory}`)
  const intentHash = keccak256(params.intentData)
  if (intentHash.toLowerCase() !== deployArgs.intentHash.toLowerCase()) {
    refuse(`the intent data hashes to ${intentHash}, not ${deployArgs.intentHash}`)
  }
  const implementation = await readSIPAImplementation(publicClient, sipaFactory)
  if (!sameAddress(implementation, deployArgs.implementation)) {
    throw new SupersededImplementationError(depositSubsidy, params.sipa, implementation)
  }
  const predicted = await predictSIPA(publicClient, sipaFactory, deployArgs)
  if (!sameAddress(predicted, params.sipa)) refuse(`it would deploy ${predicted}`)
}

/**
 * Publish a SIPA with one sweep operation per route, deploying it first when it has no code. A relayer never rewrites
 * an operation, so a token without a route is never swept.
 */
export function buildSipaSweepBroadcasts(
  notifier: SipaNotifier,
  broadcaster: SipaOperationBroadcaster,
  params: SipaNotification & {
    sipa: Address
    deployed: boolean
    sipaFactory: Address
    deployArgs: SipaDeployArgs | LegacySipaDeployArgs
    intentData: Hex
    proofs: Hex
    operationExecutor: Address
    chainId: bigint
    routes: readonly SipaSweepRoute[]
  },
): ContractFunctionInteraction[] {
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
  return buildSipaBroadcast(
    notifier,
    broadcaster,
    params,
    routes.map(({ token, depositSubsidy }) => {
      const sweep = {
        sipa: params.sipa,
        sweepArgs: {
          token,
          relayer: params.operationExecutor,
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
            deployArgs: params.deployArgs,
          })
    }),
  )
}

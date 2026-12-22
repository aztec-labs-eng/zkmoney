import { predictLegacySIPA, type LegacySipaDeployArgs } from "@obsidion/l1-contracts/legacy_sipa.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"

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
import { chunkedContractEvents } from "../helpers/l1Logs.js"

function requireBlessedImplementation(implementation: Address, family: string): Address {
  if (/^0x0+$/i.test(implementation)) {
    throw new Error(`SIPAFactory has no ${family} implementation`)
  }
  return implementation
}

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

export interface SipaCloneArgs {
  intentHash: Hex
  recoveryCommitment: Hex
  forwardingTable: Address
  resweepable: boolean
}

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

export async function readSweepRouteLiveness(
  publicClient: PublicClient,
  args: {
    forwardingTable: Address
    token: Address
    depositSubsidy: Address
    intent: OxideSipaIntent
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

export interface SipaIntent {
  implementation: Address
  intentHash: Hex
  intentData: Hex
  proofs: Hex
}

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

export interface SipaNotification {
  recipient: AztecAddress
  sharedSecretSalt: Fr
  resweepable: boolean
  intentHash: Hex
}

export type SipaOperationBroadcaster = L1OperationBroadcaster & L1OperationPairBroadcaster

const fitsPairTier = (operation: BroadcastL1Operation) =>
  encodeL1OperationCalldata(operation.calldata).tier.method === "broadcast_l1_operation_2k"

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

export type { RegistrationIntent, DomainAuthArg }
export type { RegistrationProofs, R1InstallArg } from "@obsidion/l1-contracts/intent.js"
export type { K1PointArg } from "@obsidion/l1-contracts/account_metadata_registry.js"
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

export interface SipaSweepRoute {
  token: Address
  portal: Address
  depositSubsidy: Address
}

export interface SubsidySweepTarget {
  routes: readonly Pick<SipaSweepRoute, "portal" | "depositSubsidy">[]
  sipaFactory: Address
  intent: OxideSipaIntent
  deployArgs: SipaDeployArgs | IntentSipaDeployArgs
  intentData: Hex
  sipa: Address
}

export class SupersededImplementationError extends Error {
  constructor(depositSubsidy: Address, sipa: Address, implementation: Address) {
    super(
      `Deposit subsidy ${depositSubsidy} would not sweep SIPA ${sipa}: the factory's implementation is ${implementation}`,
    )
    this.name = "SupersededImplementationError"
  }
}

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

export function buildSipaSweepBroadcasts(
  notifier: SipaNotifier,
  broadcaster: SipaOperationBroadcaster,
  params: SipaNotification & {
    sipa: Address
    deployed: boolean
    sipaFactory: Address
    intent: OxideSipaIntent
    deployArgs: SipaDeployArgs | IntentSipaDeployArgs | LegacySipaDeployArgs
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
            deployArgs: isIntentDeployArgs(params.deployArgs)
              ? { ...params.deployArgs, intent: params.intent }
              : params.deployArgs,
          })
    }),
  )
}

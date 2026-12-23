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
import { SIPAAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  predictSIPA,
  readIsSIPA,
  type SipaDeployArgs,
  readSIPAImplementation,
} from "@obsidion/l1-contracts/sipa_factory.js"
import {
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
  keccak256,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { chunkedContractEvents } from "../helpers/l1Logs.js"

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

/**
 * Refuse to publish a SIPA that `sipaFactory` would not deploy at `sipa` for `intentData`: a funded address that no
 * sweep deploys keeps its funds. A SIPA that has code is swept as is.
 */
export async function assertFactoryDeploysSipa(
  publicClient: PublicClient,
  params: {
    sipaFactory: Address
    deployArgs: SipaDeployArgs | IntentSipaDeployArgs
    intentData: Hex
    sipa: Address
  },
): Promise<void> {
  const { sipaFactory, deployArgs, sipa } = params
  const intentHash = keccak256(params.intentData)
  if (intentHash.toLowerCase() !== deployArgs.intentHash.toLowerCase()) {
    throw new Error(
      `The intent data of SIPA ${sipa} hashes to ${intentHash}, not ${deployArgs.intentHash}`,
    )
  }
  const predicted = await predictSipaAddress(publicClient, sipaFactory, deployArgs)
  if (!sameAddress(predicted, sipa)) {
    throw new Error(`Factory ${sipaFactory} would deploy ${predicted}, not SIPA ${sipa}`)
  }
}

/**
 * Publish a SIPA with one sweep operation per token, deploying it first when it has no code. A relayer never rewrites
 * an operation, so a token left out is never swept.
 */
export function buildSipaSweepBroadcasts(
  notifier: SipaNotifier,
  broadcaster: SipaOperationBroadcaster,
  params: SipaNotification & {
    sipa: Address
    deployed: boolean
    sipaFactory: Address
    deployArgs: SipaDeployArgs | IntentSipaDeployArgs | LegacySipaDeployArgs
    intentData: Hex
    proofs: Hex
    operationExecutor: Address
    chainId: bigint
    /** The tokens to sweep, each once. */
    tokens: readonly Address[]
  },
): ContractFunctionInteraction[] {
  if (!params.tokens.length) throw new Error("A SIPA broadcast needs at least one token to sweep")
  return buildSipaBroadcast(
    notifier,
    broadcaster,
    params,
    params.tokens.map((token) => {
      const sweep = {
        sipa: params.sipa,
        sweepArgs: {
          token,
          relayer: params.operationExecutor,
          intentData: params.intentData,
          proofs: params.proofs,
        },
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

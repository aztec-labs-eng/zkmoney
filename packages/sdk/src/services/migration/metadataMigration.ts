import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  CANONICAL_ENTRY_POINT_V08,
  computeUserOpHash,
  getAccountNonce,
} from "@obsidion/l1-contracts/entrypoint.js"
import { EntryPointAbi } from "@obsidion/l1-contracts/artifacts.js"
import type { L1Call } from "@obsidion/l1-contracts/l1_call.js"
import {
  encodeExecuteBatch,
  encodeR1UserOpSignature,
  type R1PublicKeyArg,
  type WebAuthnAuthArg,
} from "@obsidion/l1-contracts/account.js"
import {
  encodeSetUserRecord,
  encodeUserRecordMetadata,
  userRecordStateHash,
  type UserRecordArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import {
  readAccountMetadataRegistry,
  readNameOf,
  readRegistrationController,
} from "@obsidion/l1-contracts/name_registry.js"
import { readMetadataStateHash } from "@obsidion/l1-contracts/registration_controller.js"
import {
  buildRecordUpdate,
  intrinsicGas,
  recordUpdateCalls,
  type RecordUpdate,
} from "@obsidion/app-client/record_update.js"
import {
  encodeFunctionData,
  hexToBigInt,
  slice,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { bridgeUnderlying, sipaGenerations } from "@obsidion/core/oxide"
import type { MigrationRelay, OxideEnvTuple, SipaGeneration } from "@obsidion/core/types"
import type { ClaimFpcGateWitness } from "../../feePaymentMethod/claimFpc/claimSponsoredCall.js"
import type { ClaimSponsorContext } from "../claimFpc/claimSponsor.js"

/** A rail of the destination's ClaimFPC, for the account an upgrade pays into. */
export type UpgradeRailContext = ClaimSponsorContext & { user: AztecAddress }

/** The migration gate's witness: the bootstrap key's proof and the account's NameClaim. */
export type MigrationGateWitness = Extract<ClaimFpcGateWitness, { kind: "migration" }>

/** How long past its deadline a request still counts as live: a read of L1 may lag its head. */
export const MIGRATION_RELAY_EXPIRY_MARGIN_MS = 10 * 60_000

/** Whether no relayer can run `relay` at `now`, in ms. */
export function migrationRelayExpired(relay: MigrationRelay, now: number): boolean {
  return now > relay.deadline * 1000 + MIGRATION_RELAY_EXPIRY_MARGIN_MS
}

/**
 * Whether L1 no longer runs `relay`. The device's clock only says when to look and L1's decides,
 * so a device that runs ahead neither asks again nor stops a run for a request that is live.
 */
export async function migrationRelayEnded(
  client: Pick<PublicClient, "getBlock">,
  relay: MigrationRelay,
): Promise<boolean> {
  if (!migrationRelayExpired(relay, Date.now())) return false
  return migrationRelayExpired(relay, Number((await client.getBlock()).timestamp) * 1000)
}

export interface MetadataDestination {
  chainId: bigint
  rollupVersion: bigint
  nameRegistry: Address
  metadataRegistry: Address
  controller: Address
  /** The SIPA contracts new addresses are derived under. */
  generation: SipaGeneration
  /** Routes the SIPA's sweeps; its rows must name `portal`. */
  forwardingTable: Address
  portal: Address
  namePortal: Address
  /** The fee token: the portal's underlying, which the SIPA is funded and swept in. */
  token: Address
}

/**
 * The saved plan no longer matches the chain: its consent, routing or source batch is out of date.
 * Only this error lets the durable flow discard the plan and prepare again; any other failure keeps
 * it, so a retry reuses its saved approvals.
 */
export class StalePlanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "StalePlanError"
  }
}

/**
 * Why a retry soon repeats a stop: a sent transaction reverted or the account update could not
 * run, or a saved transfer's deposit address no longer resolves to the one approved. `account` is
 * an older build's: the account or its deployments changed after its run sent a transaction.
 */
export type MigrationHalt = "account" | "reverted" | "recipient"

/** A stop a blind retry repeats, so the durable flow stops for the user at once. */
export class MigrationHaltedError extends Error {
  constructor(readonly halt: MigrationHalt, message: string) {
    super(message)
    this.name = "MigrationHaltedError"
  }
}

/**
 * A step needs an approval it has not been given, outside a user's own action. The durable flow
 * stops for one press instead of prompting from a background pass.
 */
export class ApprovalNeededError extends Error {
  constructor(message = "This upgrade needs your approval to continue") {
    super(message)
    this.name = "ApprovalNeededError"
  }
}

/** An approval pass stopped a build once its approval was saved, before its proof. */
export class ApprovalSavedError extends Error {
  constructor() {
    super("The approval is saved; the proof is built later")
    this.name = "ApprovalSavedError"
  }
}

function address(value: string | undefined, field: string): Address {
  if (!value || !/^0x[0-9a-f]{40}$/i.test(value) || value.toLowerCase() === zeroAddress) {
    throw new Error(`Metadata migration requires ${field} in the destination manifest`)
  }
  return value as Address
}

/** The fee token's bridge as every sweep on its row sees it. */
export function bridgeDestination(tuple: OxideEnvTuple): MetadataDestination {
  if (!tuple.chainId || !tuple.rollupVersion)
    throw new Error("Destination chain identity is missing")
  const token = bridgeUnderlying(tuple)
  if (tuple.feeToken && !same(tuple.feeToken, token)) {
    throw new Error(
      `Metadata updates settle on the fee token ${tuple.feeToken}; the destination bridge holds ${token}`,
    )
  }
  const [generation] = sipaGenerations(tuple)
  if (!generation) throw new Error("Destination publishes no SIPA factory")
  return {
    chainId: BigInt(tuple.chainId),
    rollupVersion: BigInt(tuple.rollupVersion),
    nameRegistry: address(tuple.registry, "nameRegistry"),
    metadataRegistry: address(tuple.accountMetadataRegistry, "accountMetadataRegistry"),
    controller: address(tuple.registrationController, "registrationController"),
    generation,
    forwardingTable: address(tuple.forwardingTable, "forwardingTable"),
    portal: address(tuple.portal, "portal"),
    namePortal: address(tuple.namePortal, "namePortal"),
    token: address(token, "underlying"),
  }
}

/** The tuple with the settlement token read off the portal. */
async function withPortalToken(client: PublicClient, tuple: OxideEnvTuple): Promise<OxideEnvTuple> {
  const portal = address(tuple.portal, "portal")
  const token = await new OxidePortalContract(client as never, portal).getUnderlying()
  return { ...tuple, token: token.toString() }
}

/** Read the settlement token from the portal before preparing its migration sweeps. */
export async function readBridgeDestination(
  client: PublicClient,
  tuple: OxideEnvTuple,
): Promise<MetadataDestination> {
  return bridgeDestination(await withPortalToken(client, tuple))
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export async function readMetadataDestinationState(
  client: PublicClient,
  destination: MetadataDestination,
  owner: Address,
): Promise<Hex> {
  const [chainId, registry, controller, name] = await Promise.all([
    client.getChainId(),
    readAccountMetadataRegistry(client, destination.nameRegistry),
    readRegistrationController(client, destination.nameRegistry),
    readNameOf(client, destination.nameRegistry, owner),
  ])
  if (BigInt(chainId) !== destination.chainId) throw new Error("Destination L1 chain changed")
  if (!same(registry, destination.metadataRegistry) || !same(controller, destination.controller)) {
    throw new StalePlanError(
      "Destination metadata registry or controller changed; prepare migration again",
    )
  }
  if (name === zeroHash) throw new Error("Metadata migration requires an existing registered name")
  return readMetadataStateHash(client, controller, owner)
}

/** The account's signed record update, with the state it was approved over. */
export interface PreparedRecordUpdate {
  update: RecordUpdate
  expectedStateHash: Hex
  assertion: WebAuthnAuthArg
  /** The EntryPoint's `handleOps` a relayer runs; building it simulated the signed update. */
  call: L1Call
}

export interface RecordUpdateContext {
  client: PublicClient
  destination: MetadataDestination
  owner: Address
  record: UserRecordArg
  /** The deployment's attestation recipient, which the name notification goes to. */
  namePortalRecipient: AztecAddress
}

/**
 * Read the record's current state, build the account's zero-fee record update and have its
 * passkey sign it. An approval holds only over the state it was given for.
 */
export async function prepareRecordUpdate(
  args: RecordUpdateContext & {
    passkey: R1PublicKeyArg
    sign(userOpHash: Hex, expectedStateHash: Hex): Promise<WebAuthnAuthArg>
  },
): Promise<PreparedRecordUpdate> {
  const { client, destination, owner, record } = args
  if (record.rollupVersion !== destination.rollupVersion) {
    throw new Error("Destination metadata and deposit rollup disagree")
  }
  const expectedStateHash = await readMetadataDestinationState(client, destination, owner)
  const update = await buildRecordUpdate(client, {
    owner,
    metadataRegistry: destination.metadataRegistry,
    namePortal: destination.namePortal,
    namePortalRecipient: args.namePortalRecipient,
    rollupVersion: destination.rollupVersion,
    record,
    passkey: args.passkey,
  })
  const assertion = await args.sign(update.userOpHash, expectedStateHash)
  return checkRecordUpdate(client, destination, { update, expectedStateHash, assertion })
}

/**
 * Before each publication: the record and the account's nonce are as approved, and the signed
 * update still runs. A change while unpublished is a stale plan.
 */
export async function checkRecordUpdate(
  client: PublicClient,
  destination: MetadataDestination,
  signed: Omit<PreparedRecordUpdate, "call">,
): Promise<PreparedRecordUpdate> {
  const { update, expectedStateHash } = signed
  const [state, nonce] = await Promise.all([
    readMetadataDestinationState(client, destination, update.owner),
    getAccountNonce(client, CANONICAL_ENTRY_POINT_V08, update.owner),
  ])
  if (!same(state, expectedStateHash))
    throw new StalePlanError("The account's record changed; prepare the upgrade again")
  if (nonce !== update.userOp.nonce)
    throw new StalePlanError("The account sent another operation; prepare the upgrade again")
  return { ...signed, call: await recordUpdateCall(client, update, signed.assertion) }
}

/**
 * The `handleOps` call that runs the signed `update`, once two simulations pass: the account's call
 * with the gas the user operation gives it, and the signed operation, which checks the signature
 * and the nonce.
 */
async function recordUpdateCall(
  client: PublicClient,
  update: RecordUpdate,
  assertion: WebAuthnAuthArg,
): Promise<L1Call> {
  const { owner, userOp } = update
  const simulate = async (label: string, call: Promise<unknown>) => {
    try {
      await call
    } catch (cause) {
      throw new Error(`The record update's ${label} reverts`, { cause })
    }
  }
  // The low 16 bytes of `accountGasLimits` hold the call gas limit.
  const callGasLimit = hexToBigInt(slice(userOp.accountGasLimits, 16))
  await simulate(
    "account call",
    client.call({
      account: CANONICAL_ENTRY_POINT_V08,
      to: owner,
      data: userOp.callData,
      gas: callGasLimit + intrinsicGas(userOp.callData),
    }),
  )
  const data = encodeFunctionData({
    abi: EntryPointAbi,
    functionName: "handleOps",
    args: [[{ ...userOp, signature: encodeR1UserOpSignature(update.keyIndex, assertion) }], owner],
  })
  await simulate("signed operation", client.call({ to: CANONICAL_ENTRY_POINT_V08, data }))
  return { to: CANONICAL_ENTRY_POINT_V08, data }
}

const bigintJson = (_: string, value: unknown) =>
  typeof value === "bigint" ? { bigint: value.toString() } : value
const bigintRevive = (_: string, value: unknown) =>
  value && typeof value === "object" && "bigint" in value && Object.keys(value).length === 1
    ? BigInt((value as { bigint: string }).bigint)
    : value

export function serializeRecordUpdate({
  update,
  expectedStateHash,
  assertion,
}: Omit<PreparedRecordUpdate, "call">): string {
  return JSON.stringify({ update, expectedStateHash, assertion }, bigintJson)
}

/**
 * A saved record update, re-derived from the trusted context: saved calldata never chooses the
 * registry, record, recipient or fees. Any difference is a stale plan.
 */
export async function restoreRecordUpdate(
  raw: string,
  context: RecordUpdateContext,
): Promise<Omit<PreparedRecordUpdate, "call">> {
  const signed = JSON.parse(raw, bigintRevive) as Omit<PreparedRecordUpdate, "call">
  const { update } = signed
  const { destination, owner, record } = context
  const writeData = encodeSetUserRecord(owner, record)
  const namePortalRecipient = context.namePortalRecipient.toString() as Hex
  const op = update.userOp
  const zero32 = `0x${"0".repeat(64)}`
  const expected =
    same(update.owner, owner) &&
    same(op.sender, owner) &&
    same(update.nameRegistry, destination.nameRegistry) &&
    same(update.metadataRegistry, destination.metadataRegistry) &&
    same(update.namePortal, destination.namePortal) &&
    BigInt(update.namePortalRecipient) === BigInt(namePortalRecipient) &&
    update.rollupVersion === destination.rollupVersion &&
    same(encodeUserRecordMetadata(update.record), encodeUserRecordMetadata(record)) &&
    same(update.write.data, writeData) &&
    same(update.write.stateHash, userRecordStateHash(record)) &&
    op.initCode === "0x" &&
    op.paymasterAndData === "0x" &&
    op.preVerificationGas === 0n &&
    same(op.gasFees, zero32) &&
    same(
      op.callData,
      encodeExecuteBatch(
        recordUpdateCalls({
          owner,
          metadataRegistry: destination.metadataRegistry,
          writeData,
          namePortal: destination.namePortal,
          namePortalRecipient,
          rollupVersion: destination.rollupVersion,
        }),
      ),
    )
  if (!expected) throw new StalePlanError("Stored record update does not match the destination")
  const localHash = computeUserOpHash(Number(destination.chainId), CANONICAL_ENTRY_POINT_V08, op)
  if (!same(localHash, update.userOpHash))
    throw new StalePlanError("Stored record update does not match its hash")
  return signed
}

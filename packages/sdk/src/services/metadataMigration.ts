import {
  encodeIntentPayload,
  encodeMetadataUpdateIntentData,
  encodeMetadataUpdateProofs,
  encodeUserRecordMetadata,
  metadataUpdateDigest,
  oxideAccountPersonalSignDigest,
  OxideAccountAbi,
  predictSIPA,
  readAccountMetadataRegistry,
  readMetadataStateHash,
  readNameOf,
  readRegistrationController,
  readSIPAImplementation,
  SipaIntent,
  type MetadataUpdateIntent,
  type SipaDeployArgs,
  type UserRecordArg,
} from "@oxide/l1-contracts"
import { packIntentPayload } from "@oxide/oxide-lib/intent_payload.js"
import { keccak256, zeroAddress, zeroHash, type Address, type Hex, type PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { readDepositFee } from "./sipaClaim.js"

export interface MetadataDestination {
  chainId: bigint
  rollupVersion: bigint
  nameRegistry: Address
  metadataRegistry: Address
  controller: Address
  factory: Address
  pool: Address
  implementation: Address
  namePortal: Address
}

function address(value: string | undefined, field: string): Address {
  if (!value || !/^0x[0-9a-f]{40}$/i.test(value) || value.toLowerCase() === zeroAddress) {
    throw new Error(`Metadata migration requires ${field} in the destination manifest`)
  }
  return value as Address
}

export function metadataDestination(tuple: OxideEnvTuple): MetadataDestination {
  if (!tuple.chainId || !tuple.rollupVersion)
    throw new Error("Destination chain identity is missing")
  return {
    chainId: BigInt(tuple.chainId),
    rollupVersion: BigInt(tuple.rollupVersion),
    nameRegistry: address(tuple.registry, "nameRegistry"),
    metadataRegistry: address(tuple.accountMetadataRegistry, "accountMetadataRegistry"),
    controller: address(tuple.registrationController, "registrationController"),
    factory: address(tuple.sipaFactory, "sipaFactory"),
    pool: address(tuple.pool, "pool"),
    implementation: address(
      tuple.updateMetadataSIPAImplementation,
      "updateMetadataSIPAImplementation",
    ),
    namePortal: address(tuple.namePortal, "namePortal"),
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export async function readMetadataDestinationState(
  client: PublicClient,
  destination: MetadataDestination,
  owner: Address,
) {
  const [chainId, registry, controller, implementation, name] = await Promise.all([
    client.getChainId(),
    readAccountMetadataRegistry(client, destination.nameRegistry),
    readRegistrationController(client, destination.nameRegistry),
    readSIPAImplementation(
      client,
      destination.factory,
      destination.pool,
      SipaIntent.UpdateMetadata,
    ),
    readNameOf(client, destination.nameRegistry, owner),
  ])
  if (BigInt(chainId) !== destination.chainId) throw new Error("Destination L1 chain changed")
  if (!same(registry, destination.metadataRegistry) || !same(controller, destination.controller)) {
    throw new Error("Destination metadata registry or controller changed; prepare migration again")
  }
  if (!same(implementation, destination.implementation)) {
    throw new Error("Destination factory does not serve the requested metadata implementation")
  }
  if (name === zeroHash) throw new Error("Metadata migration requires an existing registered name")
  return readMetadataStateHash(client, controller, owner)
}

export interface PreparedMetadataUpdate {
  destination: MetadataDestination
  intent: MetadataUpdateIntent
  sipa: Address
  deployArgs: SipaDeployArgs
  intentData: Hex
  proofs: Hex
  fee: bigint
  payloadBytes: number
  payloadMethod: string
}

/** Derive the current schema from destination keys; never decode a source registry's record. */
export async function prepareMetadataUpdate(args: {
  client: PublicClient
  destination: MetadataDestination
  owner: Address
  record: UserRecordArg
  fpc: Hex
  recipientCommitment: Hex
  recoveryAddress: Address
  signConsent(digest: Hex): Promise<Hex>
}): Promise<PreparedMetadataUpdate> {
  const { client, destination, owner } = args
  if (args.record.rollupVersion !== destination.rollupVersion) {
    throw new Error("Destination metadata and deposit rollup disagree")
  }
  if (
    args.fpc === zeroHash ||
    args.recipientCommitment === zeroHash ||
    args.recoveryAddress === zeroAddress
  ) {
    throw new Error("Migration requires an FPC, a deposit recipient, and a recovery address")
  }
  const expectedStateHash = await readMetadataDestinationState(client, destination, owner)
  const intent: MetadataUpdateIntent = {
    owner,
    metadataRegistry: destination.metadataRegistry,
    metadata: encodeUserRecordMetadata(args.record),
    expectedStateHash,
    rollupVersion: destination.rollupVersion,
    namePortal: destination.namePortal,
    namePortalRecipient: args.fpc,
    recipientCommitment: args.recipientCommitment,
  }
  const intentData = encodeMetadataUpdateIntentData(intent)
  const deployArgs: SipaDeployArgs = {
    implementation: destination.implementation,
    intentHash: keccak256(intentData),
    recoveryAddress: args.recoveryAddress,
    rollupVersion: destination.rollupVersion,
    resweepable: false,
  }
  const sipa = await predictSIPA(
    client,
    destination.factory,
    deployArgs.implementation,
    deployArgs.intentHash,
    deployArgs.recoveryAddress,
    deployArgs.rollupVersion,
    false,
  )
  const digest = metadataUpdateDigest({
    chainId: destination.chainId,
    nameRegistry: destination.nameRegistry,
    sipa,
    intentData,
  })
  const signature = await args.signConsent(
    oxideAccountPersonalSignDigest({ chainId: destination.chainId, account: owner, digest }),
  )
  const valid = await client.readContract({
    address: owner,
    abi: OxideAccountAbi,
    functionName: "isValidSignature",
    args: [digest, signature],
  })
  if (valid !== "0x1626ba7e") throw new Error("The registered account rejected metadata consent")
  const proofs = encodeMetadataUpdateProofs(signature)
  const payload = packIntentPayload(
    Buffer.from(encodeIntentPayload(intentData, proofs).slice(2), "hex"),
  )
  const prepared = {
    destination,
    intent,
    sipa,
    deployArgs,
    intentData,
    proofs,
    fee: await readDepositFee(client, destination.implementation),
    payloadBytes: payload.bytesLen,
    payloadMethod: payload.tier.method,
  }
  await assertMetadataUpdateFresh(client, prepared)
  return prepared
}

/** Re-check after signing and immediately before spending sponsorship. */
export async function assertMetadataUpdateFresh(
  client: PublicClient,
  prepared: PreparedMetadataUpdate,
): Promise<void> {
  const state = await readMetadataDestinationState(
    client,
    prepared.destination,
    prepared.intent.owner,
  )
  if (!same(state, prepared.intent.expectedStateHash)) {
    throw new Error("Destination metadata changed; prepare migration again before broadcasting")
  }
}

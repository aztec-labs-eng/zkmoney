import { EthAddress, type AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { isContractDeployed } from "@obsidion/l1-contracts/sipa_sweep_operation.js"
import { notifySipaRecipient, type SipaNotifier } from "@obsidion/app-client/sipa_event_calls.js"
import { concat, keccak256, toHex, type Address, type Hex, type PublicClient } from "viem"
import { computeStealthRecipientHash } from "../../oxide/token/contentHash.js"
import type { MetadataDestination } from "./metadataMigration.js"
import {
  assertSubsidySweepsSipa,
  buildSipaSweepBroadcasts,
  OxideSipaIntent,
  sipaFactoryOf,
  type SipaOperationBroadcaster,
} from "../sipa/sipaIntents.js"
import type { SelfResolvedSipa, SipaSelfResolver } from "../sipa/sipaSelfResolve.js"
import { MAX_NONCE } from "../sipa/sipaStealth.js"

export interface MigrationDestinationContext {
  client: PublicClient
  node: AztecNode
  destination: MetadataDestination
  selfResolver: SipaSelfResolver
  token: SipaNotifier
  broadcaster: SipaOperationBroadcaster
  recipient: AztecAddress
  recoveryAccount: Address
}

export function migrationSipaCoordinates(
  now = Date.now(),
  reserved: { day: number; nonce: number }[] = [],
): { day: number; nonce: number } {
  const day = Math.floor(now / 86_400_000)
  let nonce: number
  do {
    const [word] = crypto.getRandomValues(new Uint32Array(1))
    nonce = MAX_NONCE / 4 + (word! % (MAX_NONCE / 2))
  } while (reserved.some((c) => c.day === day && c.nonce === nonce))
  return { day, nonce }
}

export function resolveMigrationDeposit(
  c: MigrationDestinationContext,
  day: number,
  nonce: number,
): Promise<SelfResolvedSipa> {
  return c.selfResolver.resolveAddress({
    user: c.recipient,
    recoveryAccount: c.recoveryAccount,
    day,
    nonce,
    publicClient: c.client,
    generation: c.destination.generation,
    rollupVersion: c.destination.rollupVersion,
  })
}

export async function migrationDirectCommitment(
  c: Pick<MigrationDestinationContext, "selfResolver" | "recipient" | "recoveryAccount">,
  day: number,
  nonce: number,
): Promise<{ recipientCommitment: Hex; sharedSecret: bigint }> {
  const { messageSecret } = await c.selfResolver.resolve(
    c.recipient,
    day,
    nonce,
    EthAddress.fromString(c.recoveryAccount),
  )
  const sharedSecret = messageSecret.toBigInt()
  return {
    recipientCommitment: await computeStealthRecipientHash(sharedSecret, c.recipient),
    sharedSecret,
  }
}

const DIRECT_ANNOUNCEMENT_DOMAIN = keccak256(toHex("oxide.direct-migration"))

export function directAnnouncementIntentHash(recipientCommitment: Hex): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(recipientCommitment))
    throw new Error("A direct deposit commitment is 32 bytes")
  return keccak256(concat([DIRECT_ANNOUNCEMENT_DOMAIN, recipientCommitment]))
}

export async function migrationDirectAnnouncementCalls(
  c: Pick<MigrationDestinationContext, "selfResolver" | "recipient" | "recoveryAccount" | "token">,
  day: number,
  nonce: number,
  recipientCommitment: Hex,
): Promise<FunctionCall[]> {
  const derived = await migrationDirectCommitment(c, day, nonce)
  if (derived.recipientCommitment.toLowerCase() !== recipientCommitment.toLowerCase())
    throw new Error("The direct deposit commitment does not match its coordinates")
  const announcement = notifySipaRecipient(c.token, c.recipient, {
    sharedSecretSalt: new Fr(derived.sharedSecret),
    resweepable: false,
    intentHash: directAnnouncementIntentHash(derived.recipientCommitment),
  })
  return (await announcement.request()).calls
}

export async function migrationDepositCalls(
  c: MigrationDestinationContext,
  resolved: SelfResolvedSipa,
): Promise<FunctionCall[]> {
  const { sipaAddress: sipa, sipaArgs, intent, resolution } = resolved
  if ("recoveryAddress" in sipaArgs) {
    throw new Error("A migration deposit commits to the account's recovery commitment")
  }
  const route = {
    token: c.destination.token,
    portal: c.destination.portal,
    depositSubsidy: c.destination.depositSubsidy,
  }
  const deployed = await isContractDeployed(c.client, sipa)
  if (!deployed) {
    await assertSubsidySweepsSipa(c.client, {
      routes: [route],
      sipaFactory: sipaFactoryOf(c.destination.generation, OxideSipaIntent.Deposit),
      intent: OxideSipaIntent.Deposit,
      deployArgs: sipaArgs,
      intentData: intent.intentData,
      sipa,
    })
  }
  const interactions = buildSipaSweepBroadcasts(c.token, c.broadcaster, {
    recipient: c.recipient,
    sharedSecretSalt: resolution.messageSecret,
    resweepable: sipaArgs.resweepable,
    intentHash: intent.intentHash,
    sipa,
    deployed,
    sipaFactory: sipaFactoryOf(c.destination.generation, OxideSipaIntent.Deposit),
    intent: OxideSipaIntent.Deposit,
    deployArgs: sipaArgs,
    intentData: intent.intentData,
    proofs: intent.proofs,
    operationExecutor: c.destination.operationExecutor,
    chainId: c.destination.chainId,
    routes: [route],
  })
  return (await Promise.all(interactions.map((call) => call.request()))).flatMap(
    (payload) => payload.calls,
  )
}

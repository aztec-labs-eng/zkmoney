import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { FrozenDepositDescriptor, SourceSavingsMove } from "@obsidion/core/types"
import { chunkedContractEvents, type SkyEscrowMove, type VaultMove } from "@obsidion/sdk"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  parseAbi,
  type Address,
  type GetContractEventsReturnType,
  type Hex,
  type PublicClient,
} from "viem"
import { WalletError } from "../engine/errors"
import { deriveMoveSalts, deriveSkyEscrowSalts, type FieldLike } from "./oxideAccountKeys"
import { logger } from "../utils/logger"

const FACTORY_ABI = parseAbi([
  "function DAI_PORTAL() view returns (address)",
  "function SUSDS_PORTAL() view returns (address)",
])

/**
 * A Savings move an upgrade looks for the deposit of. Another Aztec generation's names the factory
 * of its escrow. This generation's names its portal, or only the escrow an older build ran it through.
 */
export type RefundableSavingsMove = SourceSavingsMove | VaultMove | SkyEscrowMove

/** The portals the moves of `factory` deposited into: `base` moving out, `savings` moving in. */
async function factoryPortals(client: Pick<PublicClient, "readContract">, factory: Address) {
  const read = (functionName: "DAI_PORTAL" | "SUSDS_PORTAL") =>
    client.readContract({ address: factory, abi: FACTORY_ABI, functionName })
  const [base, savings] = await Promise.all([read("DAI_PORTAL"), read("SUSDS_PORTAL")])
  return { base, savings }
}

/**
 * Find the deposits Savings moves made into `portal` from their burns' recovery events, without
 * device-local move records.
 */
export async function refundableSavingsDeposits(o: {
  publicClient: PublicClient
  portal: Address
  recipient: string
  masterSecret: FieldLike
  moves: readonly RefundableSavingsMove[]
  fromBlock: bigint
  head: bigint
  /** A move whose commitment this secret and recipient do not reproduce. It is skipped. */
  onUnverified?: (move: RefundableSavingsMove) => void
}): Promise<FrozenDepositDescriptor[]> {
  const factories = new Map<string, ReturnType<typeof factoryPortals>>()
  const descriptors = new Map<string, FrozenDepositDescriptor>()
  /** The portal `move` deposited into. Undefined for one that names only its escrow. */
  const destinationOf = async (move: RefundableSavingsMove): Promise<string | undefined> => {
    if (!("factory" in move)) return move.destination
    let portals = factories.get(move.factory.toLowerCase())
    if (!portals) {
      portals = factoryPortals(o.publicClient, move.factory as Address)
      factories.set(move.factory.toLowerCase(), portals)
    }
    const factory = await portals
    return move.direction === "in" ? factory.savings : factory.base
  }
  for (const move of o.moves) {
    const destination = await destinationOf(move)
    // A move that names no portal is searched for here: its commitment is its own on every portal.
    if (destination && destination.toLowerCase() !== o.portal.toLowerCase()) continue
    const { recipient: salt } =
      "factory" in move
        ? deriveSkyEscrowSalts(o.masterSecret, move.nonce as Hex)
        : deriveMoveSalts(o.masterSecret, move)
    const commitment = await computeRecipientCommitment(
      salt,
      AztecAddress.fromStringUnsafe(o.recipient),
    )
    if (commitment.toString().toLowerCase() !== move.recipientCommitment.toLowerCase()) {
      logger.warn(
        `[migration] Savings move commitment mismatch: nonce ${move.nonce}, memo ${
          move.recipientCommitment
        }, derived ${commitment.toString()}, recipient ${o.recipient}`,
      )
      o.onUnverified?.(move)
      continue
    }
    const logs = (await chunkedContractEvents(
      o.publicClient,
      {
        address: o.portal,
        abi: OxidePortalAbi,
        eventName: "Deposit",
        args: { recipientCommitment: move.recipientCommitment as Hex },
      },
      o.fromBlock,
      o.head,
    )) as GetContractEventsReturnType<typeof OxidePortalAbi, "Deposit">
    for (const log of logs) {
      const { key, index, amount } = log.args
      if (log.removed) continue
      if (
        key === undefined ||
        index === undefined ||
        amount === undefined ||
        log.blockNumber === null
      )
        throw new WalletError(
          "refund.inputsIncomplete",
          "The Savings deposit has incomplete refund inputs",
        )
      descriptors.set(key, {
        messageKey: key,
        messageLeafIndex: index.toString(),
        l1BlockNumber: log.blockNumber.toString(),
        sharedSecretSalt: salt.toString(),
        amount: amount.toString(),
      })
    }
  }
  return [...descriptors.values()]
}

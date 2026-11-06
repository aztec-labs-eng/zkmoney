import { WalletError } from "@obsidion/core/errors"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { FrozenDepositDescriptor, SourceSavingsMove } from "@obsidion/core/types"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { chunkedContractEvents } from "@obsidion/sdk"
import type { MoveBurn } from "@obsidion/sdk"
import { OxidePortalAbi } from "@oxide/l1-contracts"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import type { Address, GetContractEventsReturnType, Hex, PublicClient } from "viem"
import { SkyEscrowFactoryAbi, SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { deriveMoveSalts, deriveSkyEscrowSalts } from "./oxideAccountKeys"
import type { FieldLike } from "./oxideAccountKeys"
import { logger } from "../utils/logger"

/** A retired Sky escrow's direction: a stake moved into Savings. */
export const skyRouteDirection = (route: SkyRoute): "in" | "out" =>
  route === SkyRoute.Stake ? "in" : "out"

/** `factory`'s `DAI_PORTAL()` and `SUSDS_PORTAL()`: where its escrows deposit. */
async function readSkyFactoryPortals(client: Pick<PublicClient, "readContract">, factory: Address) {
  const read = (functionName: "DAI_PORTAL" | "SUSDS_PORTAL") =>
    client.readContract({
      address: factory,
      abi: SkyEscrowFactoryAbi,
      functionName,
    }) as Promise<Address>
  const [daiPortal, sUsdsPortal] = await Promise.all([read("DAI_PORTAL"), read("SUSDS_PORTAL")])
  return { daiPortal, sUsdsPortal }
}

interface DepositSearch {
  publicClient: PublicClient
  portal: Address
  recipient: string
  fromBlock: bigint
  head: bigint
}

/** A route's deposit into `portal`: what its claim secret derives from, and what it commits to. */
interface RouteDeposit {
  salt: Fr
  recipientCommitment: string
}

/**
 * The deposits into `o.portal` of each route whose commitment this salt and recipient reproduce,
 * by message key. `onUnverified` hears a route whose commitment they do not; it is skipped.
 */
async function routeDeposits<T extends RouteDeposit>(
  o: DepositSearch & { routes: readonly T[]; onUnverified?: (route: T) => void },
): Promise<FrozenDepositDescriptor[]> {
  const descriptors = new Map<string, FrozenDepositDescriptor>()
  for (const route of o.routes) {
    const commitment = await computeRecipientCommitment(
      route.salt,
      AztecAddress.fromStringUnsafe(o.recipient),
    )
    if (commitment.toString().toLowerCase() !== route.recipientCommitment.toLowerCase()) {
      logger.warn(
        `[migration] route deposit commitment mismatch: memo ${
          route.recipientCommitment
        }, derived ${commitment.toString()}, recipient ${o.recipient}`,
      )
      o.onUnverified?.(route)
      continue
    }
    const logs = (await chunkedContractEvents(
      o.publicClient,
      {
        address: o.portal,
        abi: OxidePortalAbi,
        eventName: "Deposit",
        args: { recipientCommitment: route.recipientCommitment as Hex },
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
        throw new WalletError("scan.incomplete", "A route deposit log has incomplete refund inputs")
      descriptors.set(key, {
        messageKey: key,
        messageLeafIndex: index.toString(),
        l1BlockNumber: log.blockNumber.toString(),
        sharedSecretSalt: route.salt.toString(),
        amount: amount.toString(),
      })
    }
  }
  return [...descriptors.values()]
}

/** Find Savings deposits from verified withdrawal memos, without device-local move records. */
export async function refundableSavingsDeposits(
  o: DepositSearch & {
    masterSecret: FieldLike
    moves: readonly SourceSavingsMove[]
    /** A move whose commitment this secret and recipient do not reproduce. It is skipped. */
    onUnverified?: (move: SourceSavingsMove) => void
  },
): Promise<FrozenDepositDescriptor[]> {
  const factories = new Map<string, ReturnType<typeof readSkyFactoryPortals>>()
  const routes: (RouteDeposit & { move: SourceSavingsMove })[] = []
  for (const move of o.moves) {
    let portals = factories.get(move.factory.toLowerCase())
    if (!portals) {
      portals = readSkyFactoryPortals(o.publicClient, move.factory as Address)
      factories.set(move.factory.toLowerCase(), portals)
    }
    const factory = await portals
    const destination = move.direction === "in" ? factory.sUsdsPortal : factory.daiPortal
    if (destination.toLowerCase() !== o.portal.toLowerCase()) continue
    const salt = deriveSkyEscrowSalts(o.masterSecret, move.nonce as Hex).recipient
    routes.push({ salt, recipientCommitment: move.recipientCommitment, move })
  }
  return routeDeposits({ ...o, routes, onUnverified: (route) => o.onUnverified?.(route.move) })
}

/** A holding move's burn, as its recovery events give it back. */
export type SourceMoveBurn = Pick<MoveBurn, "destination" | "nonce" | "recipientCommitment">

/** Find the deposits holding moves made into `o.portal`, from their burns alone. */
export function refundableMoveDeposits(
  o: DepositSearch & {
    masterSecret: FieldLike
    burns: readonly SourceMoveBurn[]
    onUnverified?: (burn: SourceMoveBurn) => void
  },
): Promise<FrozenDepositDescriptor[]> {
  const routes = o.burns
    .filter((burn) => burn.destination.toLowerCase() === o.portal.toLowerCase())
    .map((burn) => ({
      salt: deriveMoveSalts(o.masterSecret, burn.nonce).recipient,
      recipientCommitment: burn.recipientCommitment,
      burn,
    }))
  return routeDeposits({ ...o, routes, onUnverified: (route) => o.onUnverified?.(route.burn) })
}

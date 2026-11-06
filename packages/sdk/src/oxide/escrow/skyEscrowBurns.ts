/**
 * The account's Sky escrow moves, read back from the recovery events of their burns: a burn whose
 * memo's escrow args predict the recipient it pays. The route's calls are the factory's one.
 */
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { decodePlainWithdrawalPayload } from "@oxide/oxide-lib/plain_withdrawal_executor.js"
import type { RecoveredWithdrawal } from "@oxide/oxide-client/withdrawal_recovery.js"
import { getAddress } from "viem"
import type { Address, PublicClient } from "viem"
import { recoverBurns } from "../holdings/moveBurns.js"
import type { MoveBurn, ReadBurn, RecoverBurnsArgs } from "../holdings/moveBurns.js"
import { skyMemoForEscrow } from "../../services/withdrawal/withdrawEventSource.js"
import { decodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import { readSkyFactoryPortals } from "./skySavings.js"
import type { SkyFactoryPortals } from "./skySavings.js"

/** The escrow move a recovered burn made; undefined for any burn whose memo does not derive its recipient. */
export function readSkyEscrowBurn(
  recovered: Pick<RecoveredWithdrawal, "finalizationData" | "memo">,
  portals: SkyFactoryPortals,
): Omit<ReadBurn, "withdrawalId"> | undefined {
  const { sky } = decodeWithdrawalMemo(recovered.memo)
  if (!sky) return undefined
  const { userPayload, executor, amount } = recovered.finalizationData
  let recipient: Address
  try {
    recipient = getAddress(decodePlainWithdrawalPayload(userPayload).recipient.toString())
  } catch {
    return undefined
  }
  if (!skyMemoForEscrow(sky, recipient)) return undefined
  const destination = sky.route === SkyRoute.Stake ? portals.sUsdsPortal : portals.daiPortal
  const factory = getAddress(sky.factory)
  return {
    executor: getAddress(executor.toString()),
    amount,
    nonce: sky.nonce,
    calls: [{ target: factory, call: "deployAndExecute" }],
    payloadBytes: userPayload.length,
    destination: getAddress(destination),
    recipientCommitment: sky.recipientCommitment,
    escrow: { factory, address: recipient, tip: sky.relayerTip },
  }
}

/** The account's Sky escrow move burns of `portal`'s token; each factory's portals are read once. */
export async function recoverSkyEscrowBurns(
  args: RecoverBurnsArgs & { l1: Pick<PublicClient, "readContract"> },
): Promise<MoveBurn[]> {
  const portals = new Map<string, Promise<SkyFactoryPortals>>()
  return recoverBurns(args, async (recovered) => {
    const { sky } = decodeWithdrawalMemo(recovered.memo)
    if (!sky) return undefined
    const key = sky.factory.toLowerCase()
    let read = portals.get(key)
    if (!read) {
      read = readSkyFactoryPortals(args.l1, sky.factory)
      portals.set(key, read)
      read.catch(() => portals.delete(key))
    }
    return readSkyEscrowBurn(recovered, await read)
  })
}

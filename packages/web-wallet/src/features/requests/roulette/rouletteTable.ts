import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { findLinkPayloads, LinkKind, type LinkLocatorClasses } from "@obsidion/sdk"
import { formatUnits } from "viem"
import type { RequestInlinePacket } from "@obsidion/front-core"
import { runOperation } from "../../operations/operations"
import { sendToContact, type PayStage } from "../../contacts/contactPay"
import { signerKitOf, type Session } from "../../../session/session"
import { announceCode } from "../shortRequestLink"
import { encodeSeat, lockAtomic, tableKey } from "./roulette"
import copy from "./roulette.copy"

/** Every seat record under the table's key, in chain order. */
export async function findSeatRecords(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  classes: LinkLocatorClasses,
  requestId: string,
): Promise<Uint8Array[]> {
  const found = await findLinkPayloads(node, classes, LinkKind.Request, tableKey(requestId).seed)
  return found.map((f) => f.bytes)
}

/** Lock the whole bill with the requester: a private send that names the request. */
export async function sendLock(
  session: Session,
  args: { packet: RequestInlinePacket; players: number; senderTag: string },
  onStage: (stage: PayStage) => void,
): Promise<string> {
  const { packet, players, senderTag } = args
  const { txHash } = await sendToContact(
    session,
    {
      tag: packet.requesterTag,
      senderTag,
      amountDisplay: formatUnits(
        lockAtomic(packet.amountAtomic, players),
        packet.tokenDecimals ?? 6,
      ),
      requesterPin: packet.requesterAddress ?? packet.requesterPin,
      note: copy.lockNote,
      requestId: packet.requestId,
    },
    onStage,
  )
  return txHash
}

/** Publish the player's seat, signed by the table's key: one sponsored call, no passkey. */
export async function publishSeat(
  session: Session,
  requestId: string,
  seat: { tag: string; lockTx: string },
): Promise<void> {
  const operationId = `roulette-seat_${crypto.randomUUID()}`
  await runOperation(
    session,
    { operationId, flow: "roulette-seat", summary: copy.seatSummary },
    async (op) => {
      const kit = await signerKitOf(session)
      await announceCode({ session, ...kit }, tableKey(requestId), encodeSeat(seat), op)
    },
  )
}

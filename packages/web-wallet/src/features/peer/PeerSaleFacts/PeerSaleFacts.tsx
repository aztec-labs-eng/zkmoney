import { formatUnits } from "viem"
import { UNREAD, useStore, type PeerCashOut } from "@obsidion/front-core"
import { Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { DepositFact } from "../../../ui/screens/DepositFact"
import shared from "../peerCash.copy"
import { peerOrderUrl, peerOrderView } from "../peerOrder"
import copy from "./PeerSaleFacts.copy"

const usdc = (atomic: bigint) => formatUnits(atomic, 6)

/** A withdrawal's Peer sale, as rows of its detail sheet: where the sale is and what it paid. */
export function PeerSaleFacts({ cashOut }: { cashOut: PeerCashOut }) {
  const { page } = useSession()
  const { depositId } = cashOut
  const read = useStore(depositId && page.peerCash ? page.peerCash.order(depositId) : UNREAD)
  const view = read.status === "ready" ? peerOrderView(read.value) : undefined
  const preparing = cashOut.relayRequestId
    ? shared.preparing.bridging
    : shared.preparing.withdrawing
  return (
    <>
      <hr className="ww-divider" />
      <DepositFact label={copy.sale}>
        <b>{view ? view.status : depositId ? shared.preparing.listed : preparing}</b>
      </DepositFact>
      {read.status === "ready" && (
        <DepositFact label={copy.sold}>
          <b>
            {fmt(copy.of, {
              sold: usdc(read.value.filledAmount),
              total: usdc(read.value.totalAmount),
            })}
          </b>
        </DepositFact>
      )}
      {view && view.received.length > 0 && (
        <DepositFact label={copy.received}>
          <b>{view.received.join(" + ")}</b>
        </DepositFact>
      )}
      {depositId && (
        <DepositFact label={copy.order}>
          <a href={peerOrderUrl(depositId)} target="_blank" rel="noreferrer">
            {copy.onPeer} <Icon name="share-box" size={16} />
          </a>
        </DepositFact>
      )}
    </>
  )
}

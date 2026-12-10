import { useNavigate } from "react-router-dom"
import { useOpenDeposit } from "../../registration/useOpenDeposit"
import { useStore } from "@obsidion/front-core/react"
import { CornerButton } from "../../parts/flow/CornerButton/CornerButton"
import { Modal } from "../../parts/Modal"
import { useSession } from "../../../session/session"
import { BridgeInStatus, bridgeInStatusSheet } from "../BridgeInStatus/BridgeInStatus"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import copy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"

/** A bridge-in opened from Activity or the bell: the bridge sheet's status, over the page. */
export function BridgeInDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const navigate = useNavigate()
  const openDeposit = useOpenDeposit()
  const session = useSession()
  const { bridgeIns, page } = session
  const record = useStore(bridgeIns.list, ({ records }) => records.find((r) => r.id === id))
  const coins = useDepositTokens(session)?.offered ?? []
  if (!record) return null
  const { pays } = record
  const chain = acrossBridge(page.config)?.chains.find((c) => c.chainId === record.originChainId)
  return (
    <Modal
      variant="bare"
      label={copy.bridgeTitle}
      className={`ww-deposit-warning ww-deposit-sheet ww-bridge-sheet ${bridgeInStatusSheet}`}
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
      </div>
      <BridgeInStatus
        record={record}
        coins={coins}
        chainName={chain?.name ?? ""}
        payee={pays?.payee}
        onTryAgain={() => {
          onClose()
          // A payment starts over on its payee's pay page, with the wallet-pay sheet.
          if (pays)
            navigate(`/pay/${encodeURIComponent(pays.payee)}`, { state: { external: true } })
          else openDeposit({ state: { startDeposit: true } })
        }}
        onClose={onClose}
      />
    </Modal>
  )
}

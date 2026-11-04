import { useNavigate } from "react-router-dom"
import { bridgeInSentAs, useStore } from "@obsidion/front-core"
import { TopNavIconButton } from "@obsidion/web-ds"
import { getConfig } from "../../../config/env"
import { Modal } from "../../../ui/Modal"
import { useSession } from "../../../session/session"
import { useSavedL1Wallets } from "../../withdraw/savedL1Wallets"
import { BridgeInStatus, bridgeInUnits } from "../BridgeInStatus/BridgeInStatus"
import { bridgeLanding, profileBridge } from "../bridgeChains"
import { useDepositTokens } from "../../sipa/loadDepositFacts"
import copy from "../sendFromWallet.copy"

/** A bridge-in opened from Activity or the bell: the bridge sheet's status, over the page. */
export function BridgeInDetailModal({
  originTxHash,
  onClose,
}: {
  originTxHash: string
  onClose: () => void
}) {
  const navigate = useNavigate()
  const record = useStore(useSession().bridgeIns.list, ({ records }) =>
    records.find((r) => bridgeInSentAs(r, originTxHash)),
  )
  const landing = bridgeLanding(useDepositTokens()?.offered ?? [])
  const wallets = useSavedL1Wallets(Infinity)
  if (!record) return null
  const { l1Chain, l1ChainId } = getConfig()
  const chain = profileBridge()?.chains.find((c) => c.chainId === record.originChainId)
  const wallet = wallets.find((w) => w.address.toLowerCase() === record.depositor.toLowerCase())
  return (
    <Modal
      variant="bare"
      label={copy.bridgeTitle}
      className="ww-deposit-warning ww-deposit-sheet ww-bridge-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <BridgeInStatus
        record={record}
        units={bridgeInUnits(record, {
          inDecimals: 6,
          outDecimals: landing?.decimals ?? 18,
          outSymbol: landing?.symbol ?? "",
        })}
        walletName={wallet?.name ?? copy.walletFallback}
        chainName={chain?.name ?? ""}
        l1ChainName={l1ChainId === 1 ? "Ethereum Mainnet" : l1Chain.name}
        minutes={chain?.etaMinutes}
        onTryAgain={() => {
          onClose()
          navigate("/deposit", { state: { startDeposit: true } })
        }}
        onClose={onClose}
      />
    </Modal>
  )
}

import { GradientText, Icon, TopNavIconButton } from "@obsidion/web-ds"
import rainbowIcon from "../../assets/deposit/rainbow.webp"
import metamaskIcon from "../../assets/deposit/metamask.webp"
import coinbaseIcon from "../../assets/deposit/coinbase.svg"
import walletConnectIcon from "../../assets/deposit/walletconnect.svg"

// ponytail: only MetaMask (injected provider) is wired; the rest are placeholders until their connectors land.
const WALLET_OPTIONS = [
  { name: "Rainbow", icon: rainbowIcon },
  { name: "MetaMask", icon: metamaskIcon },
  { name: "Coinbase", icon: coinbaseIcon },
  { name: "Wallet Connect", icon: walletConnectIcon },
]

export function ConnectWalletSheet({
  symbol,
  connecting,
  onClose,
  onMetaMask,
}: {
  symbol: string
  connecting: boolean
  onClose: () => void
  onMetaMask: () => void
}) {
  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal ww-deposit-warning ww-connect" onClick={(e) => e.stopPropagation()}>
        <GradientText size={24} weight={700}>
          Deposit
        </GradientText>
        <div className="ww-connect__body">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={onClose} />
          <span className="ww-connect__label">Connect your wallet</span>
          {WALLET_OPTIONS.map((w) => {
            const active = w.name === "MetaMask"
            return (
              <button
                key={w.name}
                type="button"
                className={["zkm-btn-reset ww-connect__option", active ? "zkm-pressable" : ""]
                  .filter(Boolean)
                  .join(" ")}
                disabled={!active || connecting}
                onClick={active ? onMetaMask : undefined}
              >
                <img src={w.icon} alt="" width={40} height={40} />
                <GradientText size={16} weight={700}>
                  {active && connecting ? "Connecting…" : w.name}
                </GradientText>
              </button>
            )
          })}
          <p className="ww-connect__hint">
            <Icon name="info-circle" size={16} color="var(--text-secondary)" />
            <span>
              Only send {symbol} on Ethereum (ERC20). Sending anything else requires manual
              recovery.
            </span>
          </p>
        </div>
      </div>
    </div>
  )
}

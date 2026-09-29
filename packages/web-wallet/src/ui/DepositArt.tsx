import coins from "../assets/phone/deposit-coins.webp"
import deposit from "../assets/phone/deposit-token.svg"

/** Decorative illustration from web Home node 10881:33995: the coins over a glass chip. */
export function DepositArt({
  label = "Deposit",
  icon = deposit,
}: {
  label?: string
  icon?: string
}) {
  return (
    <div className="ww-home__deposit-art" aria-hidden>
      <div className="ww-home__deposit-coins">
        <img src={coins} alt="" decoding="async" />
      </div>
      <div className="ww-home__deposit-token">
        <span className="ww-home__deposit-token-icon">
          <img src={icon} alt="" />
        </span>
        <span className="ww-home__deposit-token-label">
          <strong>{label}</strong>
          <span>
            Ethereum <small>ERC20</small>
          </span>
        </span>
      </div>
    </div>
  )
}

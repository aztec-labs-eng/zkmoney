import coin from "../../assets/home/earn-coin.webp"

/**
 * The Savings empty state's picture: one coin over an "Add to Savings" chip, in DepositArt's
 * frame. Whole pixels throughout, so the chip stays crisp where the deposit chip's scaled
 * Figma sizes blur.
 */
export function SavingsArt({ label = "Add to Savings" }: { label?: string }) {
  return (
    <div className="ww-home__deposit-art ww-savings-art" aria-hidden>
      <div className="ww-savings-art__coin">
        <img src={coin} alt="" decoding="async" />
      </div>
      <div className="ww-savings-art__chip">
        <span className="ww-savings__glyph">$</span>
        <strong>{label}</strong>
      </div>
    </div>
  )
}

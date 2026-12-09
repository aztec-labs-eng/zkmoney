export interface CardArtProps {
  /** The brand at the top left, for example "zk.money". */
  brand: string
  /** The number line, masked: "•••• 4821", or "•••• •••• •••• ••••" before a card exists. */
  number: string
  /** Bottom left, for example "VIRTUAL" or the cardholder's name. */
  footLeft: string
  /** Bottom right: the card network. */
  footRight: string
  /** The badge words of a locked card. Set, the art greys out under the badge. */
  lockedLabel?: string
  className?: string
}

/**
 * Proposed, for design review: the face of a payment card, at the card's 1.586 aspect ratio. It
 * shows no full card number: the number line is always masked.
 */
export function CardArt({
  brand,
  number,
  footLeft,
  footRight,
  lockedLabel,
  className,
}: CardArtProps) {
  return (
    <div
      className={["zkm-card-art", lockedLabel ? "zkm-card-art--locked" : "", className]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="zkm-card-art__top">
        <span>{brand}</span>
        <span className="zkm-card-art__chip" aria-hidden />
      </div>
      <div className="zkm-card-art__number">{number}</div>
      <div className="zkm-card-art__foot">
        <span>{footLeft}</span>
        <span>{footRight}</span>
      </div>
      {lockedLabel && (
        <div className="zkm-card-art__badge">
          <span>{lockedLabel}</span>
        </div>
      )}
    </div>
  )
}

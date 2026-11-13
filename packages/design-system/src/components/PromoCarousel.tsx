import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Icon } from "./Icon"

export interface PromoCarouselProps {
  /** `PromoCard`s. */
  children: ReactNode
  nextLabel: string
  previousLabel: string
  ariaLabel: string
}

/** A row of `PromoCard`s that scrolls sideways, one card per press of its round buttons. */
export function PromoCarousel({
  children,
  nextLabel,
  previousLabel,
  ariaLabel,
}: PromoCarouselProps) {
  const trackRef = useRef<HTMLUListElement>(null)
  const [edges, setEdges] = useState({ canPrevious: false, canNext: false })

  const measure = useCallback(() => {
    const track = trackRef.current
    if (!track) return
    const max = track.scrollWidth - track.clientWidth
    setEdges({ canPrevious: track.scrollLeft > 1, canNext: track.scrollLeft < max - 1 })
  }, [])

  useEffect(() => {
    measure()
    const track = trackRef.current
    if (!track || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(track)
    return () => observer.disconnect()
  }, [measure])

  const scrollByCard = (direction: 1 | -1) => {
    const track = trackRef.current
    const card = track?.firstElementChild as HTMLElement | null
    if (!track || !card) return
    const gap = parseFloat(getComputedStyle(track).columnGap) || 0
    track.scrollBy({ left: direction * (card.offsetWidth + gap), behavior: "smooth" })
  }

  return (
    <section className="zkm-promo-carousel" aria-label={ariaLabel}>
      <ul className="zkm-promo-carousel__track" ref={trackRef} onScroll={measure}>
        {Children.map(children, (child) => (
          <li className="zkm-promo-carousel__item">{child}</li>
        ))}
      </ul>
      {edges.canPrevious && (
        <>
          <span
            className="zkm-promo-carousel__fade zkm-promo-carousel__fade--previous"
            aria-hidden
          />
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable zkm-promo-carousel__nav zkm-promo-carousel__nav--previous"
            aria-label={previousLabel}
            onClick={() => scrollByCard(-1)}
          >
            <Icon name="arrow-right-s-line" size={32} style={{ transform: "scaleX(-1)" }} />
          </button>
        </>
      )}
      {edges.canNext && (
        <>
          <span className="zkm-promo-carousel__fade zkm-promo-carousel__fade--next" aria-hidden />
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable zkm-promo-carousel__nav zkm-promo-carousel__nav--next"
            aria-label={nextLabel}
            onClick={() => scrollByCard(1)}
          >
            <Icon name="arrow-right-s-line" size={32} />
          </button>
        </>
      )}
    </section>
  )
}

export interface PromoCardProps {
  title: string
  body?: string
  /** gold: the golden ticket; violet: funding an app; green: withdrawing to a fresh address. */
  tone: "gold" | "violet" | "green"
  /** Under the title, such as a stack of network icons. */
  art?: ReactNode
  onClick?: () => void
  ariaLabel?: string
}

/** A 300x87 promotion on a glowing tinted fill that keeps its look in every theme. */
export function PromoCard({ title, body, tone, art, onClick, ariaLabel }: PromoCardProps) {
  const content = (
    <>
      <span className="zkm-promo-card__title">{title}</span>
      {body && <span className="zkm-promo-card__body">{body}</span>}
      {art !== undefined && <span className="zkm-promo-card__art">{art}</span>}
    </>
  )
  const className = `zkm-promo-card zkm-promo-card--${tone}`
  if (!onClick) return <div className={className}>{content}</div>
  return (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable ${className}`}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {content}
    </button>
  )
}

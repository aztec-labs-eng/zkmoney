import {
  Children,
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react"
import { Icon } from "./Icon"

export interface PromoCarouselProps {
  /** `PromoCard`s. */
  children: ReactNode
  nextLabel: string
  previousLabel: string
  ariaLabel: string
}

/** A pointer that travels this far is dragging the row, not pressing the card under it. */
const DRAG_SLOP = 6

/**
 * A row of `PromoCard`s that scrolls sideways: by touch or trackpad, by dragging with a mouse, and
 * one card per press of its round buttons.
 */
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

  const drag = useRef<{ id: number; x: number; left: number; moved: boolean } | null>(null)

  // Touch and trackpads scroll the track natively; a mouse drags it here.
  const onPointerDown = (event: PointerEvent<HTMLUListElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      left: event.currentTarget.scrollLeft,
      moved: false,
    }
  }
  const onPointerMove = (event: PointerEvent<HTMLUListElement>) => {
    const state = drag.current
    if (!state || state.id !== event.pointerId) return
    const track = event.currentTarget
    const dx = event.clientX - state.x
    if (!state.moved) {
      if (Math.abs(dx) < DRAG_SLOP) return
      state.moved = true
      track.setPointerCapture(event.pointerId)
      track.dataset.dragging = ""
    }
    track.scrollLeft = state.left - dx
  }
  const endDrag = (event: PointerEvent<HTMLUListElement>) => {
    const state = drag.current
    if (!state || state.id !== event.pointerId) return
    drag.current = null
    if (!state.moved) return
    const track = event.currentTarget
    // The click that ends a drag would press the card under the pointer.
    const swallow = (click: MouseEvent) => {
      click.stopPropagation()
      click.preventDefault()
    }
    track.addEventListener("click", swallow, { capture: true, once: true })
    setTimeout(() => track.removeEventListener("click", swallow, { capture: true }))
    // Snapping stays off until the glide to the nearest card ends, so it cannot jump there first.
    track.scrollTo({ left: nearestCardLeft(track), behavior: "smooth" })
    const settle = () => delete track.dataset.dragging
    track.addEventListener("scrollend", settle, { once: true })
    setTimeout(settle, 600)
  }

  const scrollByCard = (direction: 1 | -1) => {
    const track = trackRef.current
    const card = track?.firstElementChild as HTMLElement | null
    if (!track || !card) return
    const gap = parseFloat(getComputedStyle(track).columnGap) || 0
    track.scrollBy({ left: direction * (card.offsetWidth + gap), behavior: "smooth" })
  }

  return (
    <section className="zkm-promo-carousel" aria-label={ariaLabel}>
      <ul
        className="zkm-promo-carousel__track"
        ref={trackRef}
        onScroll={measure}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDragStart={(event) => event.preventDefault()}
      >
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

/** The scroll position that puts the card nearest the track's start at its start. */
function nearestCardLeft(track: HTMLElement) {
  const max = track.scrollWidth - track.clientWidth
  let best = 0
  for (const child of track.children) {
    const left = Math.min((child as HTMLElement).offsetLeft - track.offsetLeft, max)
    if (Math.abs(left - track.scrollLeft) < Math.abs(best - track.scrollLeft)) best = left
  }
  return best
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

/**
 * A 300x87 promotion on a glowing tinted fill that keeps its look in every theme. With `onClick` it
 * is a button with a chevron and, on hover and keyboard focus, a glow in its tone's color.
 */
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
      className={`zkm-btn-reset zkm-pressable zkm-glow zkm-glow--hover ${className} zkm-promo-card--button`}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {content}
      <Icon name="arrow-right-s-line" size={20} className="zkm-promo-card__chevron" />
    </button>
  )
}

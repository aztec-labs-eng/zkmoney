import { Children, useRef, type PointerEvent, type ReactNode } from "react"
import { Icon, type IconName } from "./Icon"

export interface PromoCarouselProps {
  /** `PromoCard`s. */
  children: ReactNode
  ariaLabel: string
}

/** A pointer that travels this far is dragging the row, not pressing the card under it. */
const DRAG_SLOP = 6

/**
 * A row of `PromoCard`s that scrolls sideways: by touch or trackpad, by dragging with a mouse, and
 * by keyboard as focus moves from card to card. Three cards fit side by side where each has room
 * for its title; a narrower row shows one and a half, so the cut card says there is more.
 */
export function PromoCarousel({ children, ariaLabel }: PromoCarouselProps) {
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

  return (
    <section className="zkm-promo-carousel" aria-label={ariaLabel}>
      <ul
        className="zkm-promo-carousel__track"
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
  /** The glyph in a disc on the card's right. */
  icon?: IconName
  onClick?: () => void
  ariaLabel?: string
}

/** An 88px promotion on the card surface: a title, a line under it and a glyph on its right. */
export function PromoCard({ title, body, icon, onClick, ariaLabel }: PromoCardProps) {
  const content = (
    <>
      <span className="zkm-promo-card__title">{title}</span>
      {body && <span className="zkm-promo-card__body">{body}</span>}
      {icon && (
        <span className="zkm-promo-card__icon">
          <Icon name={icon} size={20} />
        </span>
      )}
    </>
  )
  if (!onClick) return <div className="zkm-promo-card">{content}</div>
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable zkm-hover zkm-promo-card"
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {content}
    </button>
  )
}

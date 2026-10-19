import { useCallback, useEffect, useRef } from "react"
import { SOURCE_CHAINS, type SourceChain } from "../config/chains"

interface Props {
  selected: SourceChain
  onSelect: (chain: SourceChain) => void
  disabled?: boolean
}

/**
 * A horizontal snap-scroll strip. The item nearest the center is the selection; clicking an item
 * scrolls it to the center, and scrolling (touch, trackpad, wheel) updates the selection once
 * the strip settles. Arrow keys move by one.
 */
export function ChainWheel({ selected, onSelect, disabled }: Props) {
  const stripRef = useRef<HTMLDivElement>(null)
  const settleTimer = useRef<number | undefined>(undefined)

  const centerOn = useCallback((key: string, behavior: ScrollBehavior = "smooth") => {
    const strip = stripRef.current
    const el = strip?.querySelector<HTMLElement>(`[data-key="${key}"]`)
    if (!strip || !el) return
    const target = el.offsetLeft + el.offsetWidth / 2 - strip.clientWidth / 2
    strip.scrollTo({ left: target, behavior })
  }, [])

  useEffect(() => {
    centerOn(selected.key, "auto")
  }, [centerOn, selected.key])

  const pickNearest = useCallback(() => {
    const strip = stripRef.current
    if (!strip) return
    const mid = strip.scrollLeft + strip.clientWidth / 2
    let best: { key: string; d: number } | undefined
    strip.querySelectorAll<HTMLElement>("[data-key]").forEach((el) => {
      const d = Math.abs(el.offsetLeft + el.offsetWidth / 2 - mid)
      if (!best || d < best.d) best = { key: el.dataset.key!, d }
    })
    if (best && best.key !== selected.key) {
      const chain = SOURCE_CHAINS.find((c) => c.key === best!.key)
      if (chain) onSelect(chain)
    }
  }, [onSelect, selected.key])

  const onScroll = () => {
    window.clearTimeout(settleTimer.current)
    settleTimer.current = window.setTimeout(pickNearest, 120)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return
    const i = SOURCE_CHAINS.findIndex((c) => c.key === selected.key)
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault()
      const next = SOURCE_CHAINS[Math.min(i + 1, SOURCE_CHAINS.length - 1)]
      onSelect(next)
      centerOn(next.key)
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault()
      const prev = SOURCE_CHAINS[Math.max(i - 1, 0)]
      onSelect(prev)
      centerOn(prev.key)
    }
  }

  return (
    <div className="wheel" aria-disabled={disabled}>
      <div className="wheel-fade left" aria-hidden />
      <div className="wheel-fade right" aria-hidden />
      <div
        ref={stripRef}
        className="wheel-strip"
        role="radiogroup"
        aria-label="Chain you are bridging from"
        onScroll={onScroll}
        onKeyDown={onKeyDown}
      >
        <div className="wheel-pad" aria-hidden />
        {SOURCE_CHAINS.map((chain) => {
          const active = chain.key === selected.key
          return (
            <button
              key={chain.key}
              type="button"
              data-key={chain.key}
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              className={`wheel-item${active ? " active" : ""}`}
              disabled={disabled}
              onClick={() => {
                onSelect(chain)
                centerOn(chain.key)
              }}
            >
              <img className="chain-logo" src={chain.logo} alt="" width={44} height={44} draggable={false} />
              <span className="chain-label">{chain.short}</span>
            </button>
          )
        })}
        <div className="wheel-pad" aria-hidden />
      </div>
    </div>
  )
}

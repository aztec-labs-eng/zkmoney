import { useEffect, useRef, type CSSProperties, type ReactNode } from "react"
import { useEngine } from "./context"
import { easeInOutCubic, span } from "./math"

export interface RevealProps {
  /** Chapter index this element belongs to. */
  chapter: number
  /** Local-progress window [fadeInStart, fadeInEnd]. */
  in: [number, number]
  /** Optional local-progress window [fadeOutStart, fadeOutEnd]. Omit to stay visible. */
  out?: [number, number]
  /** Translate distance (px) applied while hidden. */
  rise?: number
  as?: "div" | "p" | "h1" | "h2" | "h3" | "span" | "figure"
  className?: string
  style?: CSSProperties
  children: ReactNode
}

/** Copy block whose opacity/transform are a pure function of chapter-local scroll
 * progress — identical when entered forwards, backwards, or via deep link. */
export function Reveal({
  chapter,
  in: inWindow,
  out,
  rise = 26,
  as: Tag = "div",
  className,
  style,
  children,
}: RevealProps) {
  const ref = useRef<HTMLElement | null>(null)
  const engine = useEngine()

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let lastOpacity = -1
    return engine.subscribe((s) => {
      const { index, local } = s.position
      let visible: number
      if (index < chapter) visible = 0
      else if (index > chapter) visible = out ? 0 : 1
      else {
        const fadeIn = easeInOutCubic(span(local, inWindow[0], inWindow[1]))
        const fadeOut = out ? 1 - easeInOutCubic(span(local, out[0], out[1])) : 1
        visible = Math.min(fadeIn, fadeOut)
      }
      if (Math.abs(visible - lastOpacity) < 0.004) return
      lastOpacity = visible
      el.style.opacity = visible.toFixed(3)
      el.style.transform = `translate3d(0, ${((1 - visible) * rise).toFixed(2)}px, 0)`
      el.style.visibility = visible <= 0.001 ? "hidden" : "visible"
    })
  }, [engine, chapter, inWindow[0], inWindow[1], out?.[0], out?.[1], rise])

  const setRef = (el: HTMLElement | null) => {
    ref.current = el
  }
  return (
    <Tag
      ref={setRef}
      className={className}
      style={{ opacity: 0, willChange: "opacity, transform", ...style }}
      aria-hidden="true"
    >
      {children}
    </Tag>
  )
}

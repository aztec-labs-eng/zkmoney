import { GlassCircleButton, ProgressSpinner } from "@obsidion/web-ds"
import { useState, type CSSProperties, type RefObject } from "react"
import { reloadPage } from "../../platform/storage/walletStorage"
import { useDomEffect } from "../useDomEffect"
import { useMediaQuery } from "../usePhoneLayout"
import styles from "./PullToRefresh.module.css"

/** How far the indicator moves for each pixel the finger pulls past the top of the page. */
const RESISTANCE = 0.5
/** How far the indicator has to move before letting go reloads the app. */
const TRIGGER = 80
/** How far the indicator moves at most. */
const MAX_TRAVEL = 120
/** How far the finger moves before the touch reads as a pull or as a sideways swipe. */
const SLOP = 10
/** A touch on one of these belongs to the overlay, not to the page beneath it. */
const OVERLAY = "dialog, [role='dialog']"
/** A page that draws its own header on phones, in place of the shell's, draws it as this. */
const PAGE_HEAD = ".ww-panel__head"

type Phase = "idle" | "pulling" | "settling" | "refreshing"
/** Where the indicator slides out: under the header, across the page's width. */
type Frame = { top: number; left: number; width: number }

/**
 * An installed app has no reload button, so pulling `scroller` down past its top reloads the app.
 * While anything under the finger is scrolled away from its top, the finger scrolls it, and the pull
 * starts from where that scroll stops. A second finger ends the pull without reloading. The touch
 * listeners are passive and never hold up the page's own scrolling.
 */
export function PullToRefresh({
  scroller,
  header,
  disabled,
}: {
  scroller: RefObject<HTMLElement | null>
  /**
   * The header the indicator slides out from under. Without one, it slides out from under the page's own
   * header, or from the top of the screen.
   */
  header: RefObject<HTMLElement | null>
  /** Set while leaving would lose a transaction: the pull then does nothing. */
  disabled: boolean
}) {
  const installed = useMediaQuery("(display-mode: standalone)")
  const [phase, setPhase] = useState<Phase>("idle")
  const [travel, setTravel] = useState(0)
  const [frame, setFrame] = useState<Frame>({ top: 0, left: 0, width: 0 })
  const armed = installed && !disabled && phase !== "refreshing"

  useDomEffect(() => {
    const main = scroller.current
    if (!armed || !main) return
    let touch: { x: number; y: number; along: Element[] } | undefined
    let pull = false
    let reached = 0
    const move = (next: number) => {
      reached = next
      setTravel(next)
    }
    const stop = (letGo: boolean) => {
      touch = undefined
      if (!pull) return
      pull = false
      if (letGo && reached >= TRIGGER) {
        setPhase("refreshing")
        move(TRIGGER)
        void reloadPage()
        return
      }
      setPhase(reached > 0 ? "settling" : "idle")
      move(0)
    }
    const onStart = (event: TouchEvent) => {
      stop(false)
      const target = event.target instanceof Element ? event.target : null
      if (event.touches.length !== 1 || !target || target.closest(OVERLAY)) return
      const along: Element[] = []
      for (let el: Element | null = target; el && el !== main; el = el.parentElement) along.push(el)
      along.push(main)
      touch = { x: event.touches[0].clientX, y: event.touches[0].clientY, along }
    }
    const onMove = (event: TouchEvent) => {
      if (!touch) return
      if (event.touches.length !== 1) return stop(false)
      const { clientX, clientY } = event.touches[0]
      if (touch.along.some((el) => el.scrollTop > 0)) {
        touch = { ...touch, x: clientX, y: clientY }
        if (pull) move(0)
        return
      }
      const dx = clientX - touch.x
      const dy = clientY - touch.y
      if (!pull) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) return
        if (dy <= Math.abs(dx)) {
          touch = undefined
          return
        }
        pull = true
        const page = main.getBoundingClientRect()
        const top =
          (header.current ?? main.querySelector(PAGE_HEAD))?.getBoundingClientRect().bottom ??
          page.top
        setFrame({ top, left: page.left, width: page.width })
        setPhase("pulling")
      }
      move(Math.min(MAX_TRAVEL, Math.max(0, dy) * RESISTANCE))
    }
    const onEnd = () => stop(true)
    const onCancel = () => stop(false)
    main.addEventListener("touchstart", onStart, { passive: true })
    main.addEventListener("touchmove", onMove, { passive: true })
    main.addEventListener("touchend", onEnd, { passive: true })
    main.addEventListener("touchcancel", onCancel, { passive: true })
    return () => {
      main.removeEventListener("touchstart", onStart)
      main.removeEventListener("touchmove", onMove)
      main.removeEventListener("touchend", onEnd)
      main.removeEventListener("touchcancel", onCancel)
      stop(false)
    }
  }, [armed, scroller, header])

  if (!installed || phase === "idle") return null
  const progress = Math.min(1, travel / TRIGGER)
  return (
    <div
      className={styles.pull}
      aria-hidden
      data-phase={phase}
      data-testid="pull-to-refresh"
      style={
        {
          "--pull-top": `${frame.top}px`,
          "left": frame.left,
          "width": frame.width,
          "height": MAX_TRAVEL,
        } as CSSProperties
      }
    >
      <div
        className={styles.indicator}
        style={{ "--pull-travel": `${travel}px`, "opacity": progress } as CSSProperties}
        onTransitionEnd={(event) => {
          if (event.target === event.currentTarget)
            setPhase((current) => (current === "settling" ? "idle" : current))
        }}
      >
        <GlassCircleButton>
          <ProgressSpinner
            progress={phase === "refreshing" ? 0.75 : progress}
            size={20}
            gradient
            spin={phase === "refreshing"}
          />
        </GlassCircleButton>
      </div>
    </div>
  )
}

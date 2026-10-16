import { useCallback, useEffect, useRef, type ReactNode, type RefObject } from "react"
import { usePhoneLayout } from "./usePhoneLayout"
import { useScrollRail } from "./scrollRail"
import { useMobilePanelViewport } from "./useMobilePanelViewport"

const classes = {
  panel: ["ww-panel__scroll", "ww-panel__inner"],
  sheet: ["ww-modal__body", "ww-modal__inner"],
} as const

/** Shared scrolling surface for bounded page cards and sheets. */
export function ScrollArea({
  variant,
  children,
  innerClassName,
  scrollRef,
  resetKey,
}: {
  variant: keyof typeof classes
  children: ReactNode
  innerClassName?: string
  scrollRef?: RefObject<HTMLDivElement | null>
  resetKey?: string
}) {
  const phone = usePhoneLayout()
  const internalRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLDivElement>(null)
  const setScrollRef = useCallback((node: HTMLDivElement | null) => {
    internalRef.current = node
    if (scrollRef) scrollRef.current = node
  }, [scrollRef])
  useScrollRail(internalRef, railRef, thumbRef, !phone, variant === "sheet")
  useMobilePanelViewport(internalRef, phone && variant === "panel")
  useEffect(() => {
    if (internalRef.current) internalRef.current.scrollTop = 0
  }, [resetKey])
  const [scrollerClass, innerClass] = classes[variant]
  const content = (
    <>
      <div
        className={["ww-scroll", variant !== "sheet" && "ww-scroll--page", scrollerClass].filter(Boolean).join(" ")}
        ref={setScrollRef}
      >
        <div className={[innerClass, innerClassName].filter(Boolean).join(" ")}>{children}</div>
      </div>
      {!phone && (
        <div className="ww-scroll-rail" ref={railRef} aria-hidden="true">
          <div className="ww-scroll-rail__thumb" ref={thumbRef} />
        </div>
      )}
    </>
  )
  return variant === "sheet" ? <div className="ww-modal__surface">{content}</div> : content
}

import { useLayoutEffect, type RefObject } from "react"

/** Keeps the fixed mobile frame within the visible viewport, including the keyboard. */
export function useMobilePanelViewport(scrollRef: RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    if (!active) return
    const panel = scrollRef.current?.closest<HTMLElement>(".ww-panel")
    const content = panel?.closest<HTMLElement>(".ww-content")
    const main = content?.closest<HTMLElement>(".ww-main")
    if (!panel || !content || !main || panel.parentElement !== content) return

    panel.dataset.mobilePanel = ""
    content.dataset.mobilePanel = ""
    main.dataset.mobilePanel = ""
    let frame = 0

    const measure = () => {
      const viewport = window.visualViewport
      const bottom = Math.min(window.innerHeight, viewport ? viewport.offsetTop + viewport.height : window.innerHeight)
      main.style.setProperty("--ww-mobile-main-height", `${Math.max(0, bottom - main.getBoundingClientRect().top)}px`)
    }
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(main)
    window.addEventListener("resize", schedule)
    window.visualViewport?.addEventListener("resize", schedule)
    window.visualViewport?.addEventListener("scroll", schedule)
    measure()

    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener("resize", schedule)
      window.visualViewport?.removeEventListener("resize", schedule)
      window.visualViewport?.removeEventListener("scroll", schedule)
      delete panel.dataset.mobilePanel
      delete content.dataset.mobilePanel
      delete main.dataset.mobilePanel
      main.style.removeProperty("--ww-mobile-main-height")
    }
  }, [active, scrollRef])
}

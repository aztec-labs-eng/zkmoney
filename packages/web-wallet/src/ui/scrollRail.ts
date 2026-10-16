import { useEffect, type RefObject } from "react"

/** Sizes and moves the rail thumb; the underlying surface owns native wheel scrolling. */
export function useScrollRail(
  scrollRef: RefObject<HTMLElement | null>,
  railRef: RefObject<HTMLElement | null>,
  thumbRef: RefObject<HTMLElement | null>,
  active: boolean,
  alignToScroller = false,
) {
  useEffect(() => {
    if (!active) return
    const scroll = scrollRef.current
    const rail = railRef.current
    const thumb = thumbRef.current
    const surface = rail?.parentElement
    if (!scroll || !rail || !thumb || !surface) return

    let hideTimer: ReturnType<typeof setTimeout>
    let pointerId: number | null = null
    let frame = 0
    let maxScroll = 0
    let travel = 0
    const reveal = () => {
      if (rail.style.visibility !== "visible") return
      rail.dataset.scrolling = ""
      clearTimeout(hideTimer)
      hideTimer = setTimeout(() => {
        if (pointerId === null) delete rail.dataset.scrolling
      }, 900)
    }

    const positionThumb = () => {
      if (maxScroll <= 0 || travel <= 0) return
      const offset = Math.max(0, Math.min(scroll.scrollTop, maxScroll))
      thumb.style.transform = `translateY(${(offset / maxScroll) * travel}px)`
    }
    const measure = () => {
      const viewportHeight = scroll.clientHeight
      const contentHeight = scroll.scrollHeight
      if (alignToScroller) {
        rail.style.top = `${scroll.offsetTop}px`
        rail.style.bottom = "auto"
        rail.style.height = `${viewportHeight}px`
      }
      maxScroll = contentHeight - viewportHeight
      const railHeight = rail.clientHeight
      rail.style.visibility = maxScroll > 0 && railHeight > 0 ? "visible" : "hidden"
      if (maxScroll <= 0 || railHeight <= 0) {
        delete rail.dataset.scrolling
        return
      }

      const thumbHeight = Math.min(
        railHeight,
        Math.max(32, (viewportHeight / contentHeight) * railHeight),
      )
      travel = railHeight - thumbHeight
      thumb.style.height = `${thumbHeight}px`
      positionThumb()
    }
    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (observer) positionThumb()
        else measure()
        reveal()
      })
    }

    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure)
    observer?.observe(scroll)
    if (scroll.firstElementChild) observer?.observe(scroll.firstElementChild)
    if (!alignToScroller) observer?.observe(rail)
    else if (scroll.offsetParent) observer?.observe(scroll.offsetParent)
    scroll.addEventListener("scroll", onScroll, { passive: true })
    scroll.addEventListener("wheel", reveal, { passive: true })

    let dragOffset = 0
    const move = (event: PointerEvent) => {
      if (!surface.hasPointerCapture(event.pointerId)) return
      const maxScroll = scroll.scrollHeight - scroll.clientHeight
      const railRect = rail.getBoundingClientRect()
      const travel = railRect.height - thumb.getBoundingClientRect().height
      if (maxScroll <= 0 || travel <= 0) return
      const top = event.clientY - railRect.top - dragOffset
      scroll.scrollTop = (Math.max(0, Math.min(top, travel)) / travel) * maxScroll
    }
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || !rail.hasAttribute("data-scrolling")) return
      const thumbRect = thumb.getBoundingClientRect()
      if (rail.style.visibility !== "visible" || event.clientX < thumbRect.left || event.clientX > thumbRect.right ||
        event.clientY < thumbRect.top || event.clientY > thumbRect.bottom) return
      event.preventDefault()
      dragOffset = event.clientY - thumbRect.top
      pointerId = event.pointerId
      surface.setPointerCapture(event.pointerId)
      reveal()
      move(event)
    }
    const up = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      pointerId = null
      if (surface.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId)
      reveal()
    }
    surface.addEventListener("pointerdown", down)
    surface.addEventListener("pointermove", move)
    surface.addEventListener("pointerup", up)
    surface.addEventListener("pointercancel", up)
    surface.addEventListener("lostpointercapture", up)
    measure()

    return () => {
      observer?.disconnect()
      cancelAnimationFrame(frame)
      clearTimeout(hideTimer)
      delete rail.dataset.scrolling
      scroll.removeEventListener("scroll", onScroll)
      scroll.removeEventListener("wheel", reveal)
      surface.removeEventListener("pointerdown", down)
      surface.removeEventListener("pointermove", move)
      surface.removeEventListener("pointerup", up)
      surface.removeEventListener("pointercancel", up)
      surface.removeEventListener("lostpointercapture", up)
      if (pointerId !== null && surface.hasPointerCapture(pointerId)) surface.releasePointerCapture(pointerId)
    }
  }, [active, alignToScroller, scrollRef, railRef, thumbRef])
}

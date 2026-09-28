import { useLayoutEffect, useRef, type ReactNode } from "react"
import "./configNotice.css"

/**
 * The persistent strips, fixed to the bottom of the viewport. Their measured height is published as
 * `--ww-notice-height`, which the scrolling layout reserves so no strip covers a page's last controls.
 */
export function NoticeStack({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const stack = ref.current
    if (!stack || typeof ResizeObserver === "undefined") return
    const root = document.documentElement.style
    const observer = new ResizeObserver(() =>
      root.setProperty("--ww-notice-height", `${stack.offsetHeight}px`),
    )
    observer.observe(stack)
    return () => {
      observer.disconnect()
      root.removeProperty("--ww-notice-height")
    }
  }, [])
  return (
    <div ref={ref} className="ww-notice-stack">
      {children}
    </div>
  )
}

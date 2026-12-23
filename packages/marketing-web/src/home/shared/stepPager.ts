import { stepOf } from "./stepPager.copy"

/** Dots under a row of steps that scrolls sideways. The lit dot follows the row's scroll position,
 *  a tap on a dot opens that step and scrolls to it, and a step that becomes active scrolls into
 *  view. The dots hide while every step fits in the row. */
export function mountStepPager(list: HTMLElement, steps: HTMLElement[], reduceMotion: boolean) {
  if (steps.length < 2) return
  const pager = document.createElement("div")
  pager.className = "step-pager"
  pager.setAttribute("role", "group")
  pager.setAttribute("aria-label", list.getAttribute("aria-label") ?? "")
  const dots = steps.map((_, i) => {
    const dot = document.createElement("button")
    dot.type = "button"
    dot.className = "step-pager__dot"
    dot.setAttribute("aria-label", stepOf(i + 1, steps.length))
    dot.addEventListener("click", () => {
      steps[i].click()
      scrollToStep(i)
    })
    return dot
  })
  pager.append(...dots)
  list.after(pager)

  const behavior = () => (reduceMotion ? "auto" : "smooth")
  const maxScroll = () => list.scrollWidth - list.clientWidth
  const scrollable = () => maxScroll() > 1
  const offset = (i: number) => Math.min(steps[i].offsetLeft - steps[0].offsetLeft, maxScroll())
  const scrollToStep = (i: number) => {
    if (scrollable()) list.scrollTo({ left: offset(i), behavior: behavior() })
  }
  const indexAtScroll = () => {
    const left = list.scrollLeft
    if (left >= maxScroll() - 2) return steps.length - 1
    let nearest = 0
    steps.forEach((_, i) => {
      if (Math.abs(offset(i) - left) < Math.abs(offset(nearest) - left)) nearest = i
    })
    return nearest
  }
  const render = () => {
    pager.hidden = !scrollable()
    const lit = indexAtScroll()
    dots.forEach((dot, i) => {
      dot.classList.toggle("is-on", i === lit)
      if (i === lit) dot.setAttribute("aria-current", "step")
      else dot.removeAttribute("aria-current")
    })
  }

  let frame = 0
  const queue = () => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      render()
    })
  }
  list.addEventListener("scroll", queue, { passive: true })
  if (typeof ResizeObserver === "function") new ResizeObserver(queue).observe(list)
  else window.addEventListener("resize", queue)

  // An autoplay beat or a tap on a step moves the selection; keep that step visible.
  if (typeof MutationObserver === "function")
    new MutationObserver((records) => {
      for (const record of records) {
        const index = steps.indexOf(record.target as HTMLElement)
        if (index >= 0 && steps[index].classList.contains("is-on")) {
          const left = list.scrollLeft
          const start = offset(index)
          const end = start + steps[index].offsetWidth
          if (scrollable() && (start < left || end > left + list.clientWidth)) scrollToStep(index)
        }
      }
    }).observe(list, { attributes: true, attributeFilter: ["class"], subtree: true })

  render()
}

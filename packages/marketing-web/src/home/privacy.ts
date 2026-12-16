type View = "you" | "chain"

const FIRST_MS = 1200
const CYCLE_MS = 4300

/** The "You see" / "The blockchain sees" switch. Without the script the page shows the blockchain's
 * view. While the demo is on screen it flips between the two views on its own, until a visitor
 * touches the switch. */
export function mountPrivacy(root: HTMLElement, reduceMotion: boolean) {
  const demo = root.querySelector<HTMLElement>("[data-privacy-demo]")
  const track = demo?.querySelector<HTMLElement>(".privacy__switch")
  const buttons = Array.from(demo?.querySelectorAll<HTMLButtonElement>("button[data-view]") ?? [])
  if (!demo || !track || buttons.length !== 2) return

  let view = demo.dataset.view as View

  const moveThumb = () => {
    const active = buttons.find((b) => b.dataset.view === view)
    if (!active) return
    track.style.setProperty("--thumb-x", `${active.offsetLeft}px`)
    track.style.setProperty("--thumb-w", `${active.offsetWidth}px`)
  }

  const show = (next: View) => {
    view = next
    demo.dataset.view = next
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.view === next))
    moveThumb()
  }

  track.classList.add("privacy__switch--live")
  moveThumb()
  requestAnimationFrame(() =>
    requestAnimationFrame(() => track.classList.add("privacy__switch--ready")),
  )
  document.fonts?.ready.then(moveThumb)
  new ResizeObserver(moveThumb).observe(track)

  let timer = 0
  let auto = !reduceMotion
  let onScreen = false
  const schedule = (delay = CYCLE_MS) => {
    window.clearTimeout(timer)
    if (auto && onScreen && !document.hidden)
      timer = window.setTimeout(() => {
        show(view === "you" ? "chain" : "you")
        schedule()
      }, delay)
  }
  const stopAuto = () => {
    auto = false
    window.clearTimeout(timer)
  }

  buttons.forEach((b, i) => {
    b.addEventListener("click", () => {
      stopAuto()
      show(b.dataset.view as View)
    })
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
      e.preventDefault()
      const other = buttons[1 - i]
      other.focus()
      stopAuto()
      show(other.dataset.view as View)
    })
  })
  track.addEventListener("focusin", stopAuto)

  new IntersectionObserver(
    ([entry]) => {
      onScreen = entry.intersectionRatio >= 0.35
      schedule(FIRST_MS)
    },
    { threshold: [0, 0.35] },
  ).observe(demo)
  document.addEventListener("visibilitychange", () => schedule())
}

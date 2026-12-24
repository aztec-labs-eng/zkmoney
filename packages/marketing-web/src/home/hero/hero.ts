/**
 * Starts the hero's portal once the page has loaded. Under reduced motion, without WebGL or if
 * three.js fails to load, the still of its first frame stays.
 */
const ROTATE_MS = 3000

export function mountHero(stage: HTMLElement, reduceMotion: boolean) {
  mountRotator(
    stage.closest(".hero")?.querySelector<HTMLElement>("[data-hero-rotator]"),
    reduceMotion,
  )
  const canvas = stage.querySelector("canvas")
  if (!canvas || reduceMotion || !webgl()) return
  const start = () =>
    import("./portal")
      .then(({ startPortal }) => startPortal(stage, canvas))
      .then(() => stage.classList.add("is-live"))
      .catch(() => {})
  if (document.readyState === "complete") start()
  else window.addEventListener("load", start, { once: true })
}

function webgl() {
  try {
    return !!document.createElement("canvas").getContext("webgl2")
  } catch {
    return false
  }
}

/** Cycles the hero's visual subheading. The accessible copy stays a single static line. */
function mountRotator(root: HTMLElement | null | undefined, reduceMotion: boolean) {
  if (!root || reduceMotion) return
  const line = root.querySelector<HTMLElement>(".hero__rotator-line")
  if (!line) return
  let phrases: string[]
  try {
    phrases = JSON.parse(line.dataset.phrases ?? "")
  } catch {
    return
  }
  if (!Array.isArray(phrases) || phrases.length === 0) return
  let index = 0
  let timer = 0
  let paused = false
  const show = (next: number) => {
    line.classList.add("is-leaving")
    window.setTimeout(() => {
      index = next
      line.textContent = phrases[index]
      line.classList.remove("is-leaving")
      line.classList.add("is-entering")
      requestAnimationFrame(() => requestAnimationFrame(() => line.classList.remove("is-entering")))
    }, 350)
  }
  const schedule = () => {
    window.clearTimeout(timer)
    if (paused) return
    timer = window.setTimeout(() => {
      show((index + 1) % phrases.length)
      schedule()
    }, ROTATE_MS)
  }
  root.addEventListener("mouseenter", () => {
    paused = true
    window.clearTimeout(timer)
  })
  root.addEventListener("mouseleave", () => {
    paused = false
    schedule()
  })
  root.addEventListener("focusin", () => {
    paused = true
    window.clearTimeout(timer)
  })
  root.addEventListener("focusout", () => {
    paused = false
    schedule()
  })
  schedule()
}

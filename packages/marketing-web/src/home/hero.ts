/**
 * Starts the hero's portal once the page has loaded. Under reduced motion, without WebGL or if
 * three.js fails to load, the still drawn in CSS stays.
 */
export function mountHero(stage: HTMLElement, reduceMotion: boolean) {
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

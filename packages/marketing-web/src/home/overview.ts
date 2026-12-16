/** Sends a pulse down each connector of the flow card while it is on screen. The markup reads
 * complete without it. */
export function mountOverview(root: HTMLElement, reduceMotion: boolean) {
  const flow = root.querySelector<HTMLElement>("[data-overview-flow]")
  if (!flow || reduceMotion) return

  for (const svg of flow.querySelectorAll("svg.overview__lines")) {
    svg.querySelectorAll("path:not(.overview__tail)").forEach((path, i) => {
      const pulse = path.cloneNode() as SVGPathElement
      pulse.classList.add("overview__pulse")
      pulse.setAttribute("pathLength", "1")
      pulse.style.setProperty("--i", String(i))
      svg.append(pulse)
    })
  }

  let onScreen = false
  const sync = () => flow.classList.toggle("overview__flow--live", onScreen && !document.hidden)
  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting
    sync()
  }).observe(flow)
  document.addEventListener("visibilitychange", sync)
}

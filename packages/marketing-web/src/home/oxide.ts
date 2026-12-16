import { oxide } from "./oxide.copy"

type Lock = "pass" | "fail" | "wait"
type Result = "sent" | "blocked" | "wait"
type Mode = "real" | "forged"

const ICON = {
  pass: "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm45.66,85.66-56,56a8,8,0,0,1-11.32,0l-24-24a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35a8,8,0,0,1,11.32,11.32Z",
  fail: "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm37.66,130.34a8,8,0,0,1-11.32,11.32L128,139.31l-26.34,26.35a8,8,0,0,1-11.32-11.32L116.69,128,90.34,101.66a8,8,0,0,1,11.32-11.32L128,116.69l26.34-26.35a8,8,0,0,1,11.32,11.32L139.31,128Z",
  wait: "M236,128a108,108,0,0,1-216,0c0-42.52,24.73-81.34,63-98.9A12,12,0,1,1,93,50.92C63.24,64.57,44,94.83,44,128a84,84,0,0,0,168,0c0-33.17-19.24-63.43-49-77.08a12,12,0,1,1,10-21.82C211.27,46.66,236,85.48,236,128Z",
  stop: "M128,20A108,108,0,1,0,236,128,108.12,108.12,0,0,0,128,20Zm84,108a83.59,83.59,0,0,1-16.81,50.37L77.63,60.81A84,84,0,0,1,212,128ZM44,128A83.59,83.59,0,0,1,60.81,77.63L178.37,195.19A84,84,0,0,1,44,128Z",
}
const RESULT_ICON = { sent: ICON.pass, blocked: ICON.stop, wait: ICON.wait }

/** The Real payment / Forged proof switch: each mode checks the two locks in turn, then shows
 *  whether the money moved. The markup holds the Real payment outcome, so it reads without this. */
export function mountOxide(root: HTMLElement, reduceMotion: boolean) {
  const stage = root.querySelector<HTMLElement>("[data-vault]")
  const result = root.querySelector<HTMLElement>("[data-result]")
  const resultText = result?.querySelector("[data-result-text]")
  const seam = root.querySelector("[data-seam]")
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-mode]"))
  const locks = (["aztec", "oxide"] as const).map((name) => ({
    item: root.querySelector<HTMLElement>(`[data-lock="${name}"]`),
    ring: root.querySelector<SVGElement>(`[data-ring="${name}"]`),
  }))
  if (!stage || !result || !resultText || !seam || buttons.length !== 2) return

  const setLock = (i: number, state: Lock) => {
    const { item, ring } = locks[i]
    item?.setAttribute("data-state", state)
    ring?.setAttribute("data-state", state)
    const text = item?.querySelector("[data-status]")
    if (text) text.textContent = oxide.status[state]
    item?.querySelector("path")?.setAttribute("d", ICON[state])
  }
  const setResult = (state: Result) => {
    result.dataset.state = state
    resultText.textContent = oxide.result[state]
    result.querySelector("path")?.setAttribute("d", RESULT_ICON[state])
    seam.classList.toggle("is-open", state === "sent")
  }

  let timers: number[] = []
  const run = (mode: Mode) => {
    timers.forEach(clearTimeout)
    timers = []
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.mode === mode))
    const second: Lock = mode === "real" ? "pass" : "fail"
    const end: Result = mode === "real" ? "sent" : "blocked"
    if (reduceMotion) {
      setLock(0, "pass")
      setLock(1, second)
      setResult(end)
      return
    }
    setLock(0, "wait")
    setLock(1, "wait")
    setResult("wait")
    timers.push(window.setTimeout(() => setLock(0, "pass"), 700))
    timers.push(window.setTimeout(() => setLock(1, second), 1500))
    timers.push(window.setTimeout(() => setResult(end), 1900))
  }

  let seen = false
  for (const b of buttons) {
    b.addEventListener("click", () => {
      seen = true
      run(b.dataset.mode === "forged" ? "forged" : "real")
    })
  }

  if (reduceMotion || !("IntersectionObserver" in window)) {
    result.setAttribute("role", "status")
    return
  }

  // Wait on both locks until the vault is in view, then play the real payment once. Offscreen, the
  // spinners and rings hold still.
  setLock(0, "wait")
  setLock(1, "wait")
  setResult("wait")
  result.setAttribute("role", "status")
  new IntersectionObserver(
    ([entry]) => {
      if (!entry) return
      root.classList.toggle("is-offscreen", !entry.isIntersecting)
      if (seen || entry.intersectionRatio < 0.5) return
      seen = true
      run("real")
    },
    { threshold: [0, 0.5] },
  ).observe(stage)
}

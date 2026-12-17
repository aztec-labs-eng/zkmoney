import { movementHold } from "../shared/movementHold"
import { oxide } from "./oxide.copy"

type Lock = "pass" | "fail" | "wait" | "idle"
type Result = "sent" | "blocked" | "wait"
type Mode = "real" | "forged"

const ICON = {
  pass: "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm45.66,85.66-56,56a8,8,0,0,1-11.32,0l-24-24a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35a8,8,0,0,1,11.32,11.32Z",
  fail: "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm37.66,130.34a8,8,0,0,1-11.32,11.32L128,139.31l-26.34,26.35a8,8,0,0,1-11.32-11.32L116.69,128,90.34,101.66a8,8,0,0,1,11.32-11.32L128,116.69l26.34-26.35a8,8,0,0,1,11.32,11.32L139.31,128Z",
  wait: "M236,128a108,108,0,0,1-216,0c0-42.52,24.73-81.34,63-98.9A12,12,0,1,1,93,50.92C63.24,64.57,44,94.83,44,128a84,84,0,0,0,168,0c0-33.17-19.24-63.43-49-77.08a12,12,0,1,1,10-21.82C211.27,46.66,236,85.48,236,128Z",
  stop: "M128,20A108,108,0,1,0,236,128,108.12,108.12,0,0,0,128,20Zm84,108a83.59,83.59,0,0,1-16.81,50.37L77.63,60.81A84,84,0,0,1,212,128ZM44,128A83.59,83.59,0,0,1,60.81,77.63L178.37,195.19A84,84,0,0,1,44,128Z",
  idle: "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,184a80,80,0,1,1,80-80A80.09,80.09,0,0,1,128,208Z",
}
/** The Real payment / Forged proof switch: each mode checks the two locks in turn. A real payment
 *  opens the door; a forged proof leaves it shut. The markup holds the Real payment outcome, so it
 *  reads without this script. */
const OPEN_DEG = -9
const CANCEL = {}

export function mountOxide(root: HTMLElement, reduceMotion: boolean) {
  const stage = root.querySelector<HTMLElement>("[data-vault]")
  const scene = root.querySelector<HTMLElement>("[data-vault-scene]")
  const door = root.querySelector<HTMLElement>("[data-door]")
  const shade = root.querySelector<HTMLElement>("[data-door-shade]")
  const leak = root.querySelector<HTMLElement>("[data-leak]")
  const spill = root.querySelector<HTMLElement>("[data-spill]")
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-mode]"))
  const locks = (["aztec", "oxide"] as const).map((name) => ({
    item: root.querySelector<HTMLElement>(`[data-lock="${name}"]`),
    ring: root.querySelector<SVGElement>(`[data-ring="${name}"]`),
  }))
  if (!stage || !scene || !door || !shade || !leak || !spill || buttons.length !== 2) return

  const setLock = (i: number, state: Lock) => {
    const { item, ring } = locks[i]
    item?.setAttribute("data-state", state)
    ring?.setAttribute("data-state", state)
    const text = item?.querySelector("[data-status]")
    if (text) text.textContent = oxide.status[state]
    item?.querySelector("path")?.setAttribute("d", ICON[state])
  }
  const setResult = (state: Result) => {
    door.style.transform = state === "sent" ? `rotateY(${OPEN_DEG}deg)` : ""
    shade.style.opacity = state === "sent" ? "1" : "0"
    leak.style.opacity = state === "sent" ? "1" : "0"
    spill.style.opacity = state === "sent" ? "1" : "0"
  }

  let runId = 0
  let mode: Mode = "real"
  let live: Animation[] = []
  const guard = (id: number) => {
    if (id !== runId) throw CANCEL
  }
  const sleep = (ms: number, id: number) =>
    new Promise((resolve) => window.setTimeout(resolve, ms)).then(() => guard(id))
  const tween = async (
    el: HTMLElement,
    frames: Keyframe[],
    ms: number,
    id: number,
    easing = "cubic-bezier(0.65, 0, 0.35, 1)",
  ) => {
    const animation = el.animate(frames, { duration: ms, easing, fill: "forwards" })
    live.push(animation)
    try {
      await animation.finished
    } catch {
      throw CANCEL
    }
    guard(id)
    animation.commitStyles()
    animation.cancel()
    live = live.filter((item) => item !== animation)
  }
  const openDoor = (id: number) =>
    Promise.all([
      tween(
        door,
        [{ transform: "rotateY(0deg)" }, { transform: `rotateY(${OPEN_DEG}deg)` }],
        1100,
        id,
        "cubic-bezier(0.3, 0, 0.2, 1)",
      ),
      tween(shade, [{ opacity: 0 }, { opacity: 1 }], 1100, id),
      tween(spill, [{ opacity: 0 }, { opacity: 1 }], 1100, id, "ease-out"),
    ])
  const closeDoor = (id: number) =>
    Promise.all([
      tween(
        door,
        [{ transform: `rotateY(${OPEN_DEG}deg)` }, { transform: "rotateY(0deg)" }],
        520,
        id,
        "cubic-bezier(0.5, 0, 0.75, 0)",
      ),
      tween(shade, [{ opacity: 1 }, { opacity: 0 }], 520, id),
      tween(spill, [{ opacity: 1 }, { opacity: 0 }], 420, id),
      tween(leak, [{ opacity: 1 }, { opacity: 0 }], 420, id),
    ])
  // Both locks passed: light the seam, swing the door open, hold, and shut it.
  const unlock = async (id: number) => {
    await sleep(160, id)
    await tween(leak, [{ opacity: 0 }, { opacity: 1 }], 380, id, "ease-out")
    await openDoor(id)
    await sleep(800, id)
    await closeDoor(id)
  }
  const reset = () => {
    for (const animation of live) animation.cancel()
    live = []
    setLock(0, "idle")
    setLock(1, "idle")
    door.style.transform = "rotateY(0deg)"
    shade.style.opacity = "0"
    leak.style.opacity = "0"
    spill.style.opacity = "0"
  }

  const run = async (next: Mode) => {
    runId++
    const id = runId
    mode = next
    reset()
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.mode === mode))
    if (reduceMotion) {
      setLock(0, "pass")
      setLock(1, mode === "real" ? "pass" : "fail")
      setResult(mode === "real" ? "sent" : "blocked")
      return
    }
    try {
      await sleep(1290, id)
      setLock(0, "wait")
      await sleep(1040, id)
      setLock(0, "pass")
      await sleep(1300, id)
      setLock(1, "wait")
      await sleep(1040, id)
      if (mode === "real") {
        setLock(1, "pass")
        await unlock(id)
        return
      }
      setLock(1, "fail")
      await sleep(3330, id)
      setLock(0, "idle")
      setLock(1, "idle")
    } catch (error) {
      if (error !== CANCEL) throw error
    }
  }

  let seen = false
  let auto = true
  let onScreen = false
  let held = false
  let looping = false
  for (const b of buttons) {
    b.addEventListener("click", () => {
      seen = true
      auto = false
      run(b.dataset.mode === "forged" ? "forged" : "real")
    })
  }

  if (reduceMotion || !("IntersectionObserver" in window)) {
    setLock(0, "pass")
    setLock(1, "pass")
    setResult("sent")
    return
  }

  // Each time the vault comes into view the real payment plays again. It keeps cycling while it
  // stays on screen until a visitor picks a mode. Offscreen, the spinners and rings hold still.
  setLock(0, "idle")
  setLock(1, "idle")
  setResult("wait")
  // One loop at a time. A dial check or a mode click takes over the run and ends the loop; a
  // dial check also frees the flag, so the loop can resume before the old one wakes.
  const keepReal = async () => {
    if (looping) return
    looping = true
    while (auto && onScreen && !seen && !held) {
      const id = runId + 1
      await run("real")
      await sleep(500, id).catch(() => {})
      if (id !== runId) return
    }
    looping = false
  }

  // Pointing at a dial, or tapping it, plays that lock's check in the current mode. The other lock
  // keeps its result, and the door opens once both have passed.
  const check = async (i: number) => {
    runId++
    looping = false
    const id = runId
    for (const animation of live) animation.cancel()
    live = []
    setResult("wait")
    locks.forEach(({ item }, j) => {
      if (j !== i && item?.getAttribute("data-state") === "wait") setLock(j, "idle")
    })
    setLock(i, "wait")
    try {
      await sleep(1040, id)
      setLock(i, i === 0 || mode === "real" ? "pass" : "fail")
      if (locks.every(({ item }) => item?.getAttribute("data-state") === "pass")) await unlock(id)
    } catch (error) {
      if (error !== CANCEL) throw error
    }
  }
  // A dial scrolled under a still pointer gets a pointer event at the old position. Only a real
  // mouse move starts a check, as in movementHold; a tap goes through click.
  let last = { x: -1, y: -1 }
  document.addEventListener("pointermove", (e) => (last = { x: e.clientX, y: e.clientY }), {
    passive: true,
  })
  locks.forEach(({ ring }, i) => {
    let active = false
    ring?.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch" || active) return
      if (e.clientX === last.x && e.clientY === last.y) return
      active = true
      check(i)
    })
    ring?.addEventListener("pointerleave", () => (active = false))
    ring?.addEventListener("click", () => check(i))
  })
  movementHold(stage, (next) => {
    held = next
    if (!held && onScreen && !seen) keepReal()
  })
  new IntersectionObserver(
    ([entry]) => {
      if (!entry) return
      onScreen = entry.isIntersecting
      root.classList.toggle("is-offscreen", !onScreen)
      if (onScreen && !seen) keepReal()
    },
    { threshold: [0, 0.5] },
  ).observe(stage)
}

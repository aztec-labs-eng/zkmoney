import { receive } from "./receive.copy"
import { mountTabs } from "./tabs"

const ACTIVATE_KEYS = [
  "Enter",
  " ",
  "ArrowRight",
  "ArrowDown",
  "ArrowLeft",
  "ArrowUp",
  "Home",
  "End",
]

type Part = {
  scene: HTMLElement
  length: number
  reset: () => void
  rest: () => void
  play: () => void
  resize?: () => void
}

/** The uses are tabs that switch the stage between the pay page, the split bill and the request
 *  link. Without JavaScript every use shows its text and the stage shows the pay page. While the
 *  section is on screen the scenes play in turn, each for the length of its bar's fill. That stops
 *  for good once a visitor picks a use, and holds while the pointer or focus is on it. */
export function mountReceive(root: HTMLElement, reduceMotion: boolean) {
  const list = root.querySelector<HTMLElement>("[data-receive-uses]")
  const uses = Array.from(root.querySelectorAll<HTMLElement>("[data-receive-use]"))
  const scenes = Array.from(root.querySelectorAll<HTMLElement>("[data-receive-scene]"))
  if (!list || uses.length === 0 || uses.length !== scenes.length) return
  const stage = scenes[0].parentElement
  if (!stage) return

  let timers: number[] = []
  const at = (ms: number, run: () => void) => timers.push(window.setTimeout(run, ms))
  const clearTimers = () => {
    timers.forEach(clearTimeout)
    timers = []
  }
  const pop = (el: HTMLElement, on: boolean) => el.classList.toggle("is-in", on)

  // On phones the copy sits above the stage, so a taller selected use would push the stage down.
  // Reserve the tallest use's height once the tabs take over, and leave the no-JS page in flow.
  const copy = root.querySelector<HTMLElement>(".receive__copy")
  const holdCopyHeight = () => {
    if (!copy) return
    let queued = 0
    const measure = () => {
      queued = 0
      if (!window.matchMedia("(max-width: 899px)").matches) {
        copy.style.minHeight = ""
        return
      }
      const width = copy.getBoundingClientRect().width
      if (!width) return
      const probe = copy.cloneNode(true) as HTMLElement
      probe.setAttribute("aria-hidden", "true")
      probe.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:auto;min-height:0;visibility:hidden;pointer-events:none;`
      probe.querySelectorAll("[id]").forEach((el) => {
        el.removeAttribute("id")
        el.removeAttribute("aria-labelledby")
        el.removeAttribute("aria-describedby")
      })
      root.append(probe)
      const probeUses = Array.from(probe.querySelectorAll<HTMLElement>("[data-receive-use]"))
      let height = 0
      uses.forEach((_, index) => {
        probeUses.forEach((use, k) => use.classList.toggle("is-on", k === index))
        height = Math.max(height, probe.getBoundingClientRect().height)
      })
      probe.remove()
      copy.style.minHeight = `${Math.ceil(height)}px`
    }
    const schedule = () => {
      if (!queued) queued = window.requestAnimationFrame(measure)
    }
    schedule()
    window.addEventListener("resize", schedule)
    document.fonts?.ready.then(schedule)
  }

  const pointIn = (host: HTMLElement, el: HTMLElement) => {
    const box = host.getBoundingClientRect()
    const rect = el.getBoundingClientRect()
    return {
      x: rect.left - box.left + rect.width / 2,
      y: rect.top - box.top + rect.height / 2,
    }
  }
  const float = (host: HTMLElement, text: string, x: number, y: number) => {
    if (reduceMotion) return
    const chip = Object.assign(document.createElement("span"), {
      className: "receive__plus",
      textContent: text,
    })
    chip.setAttribute("aria-hidden", "true")
    chip.style.left = `${x}px`
    chip.style.top = `${y}px`
    host.append(chip)
    const animation = chip.animate?.(
      [
        { opacity: 0, transform: "translate(-50%, 6px) scale(.9)" },
        { opacity: 1, transform: "translate(-50%, -10px) scale(1)", offset: 0.3 },
        { opacity: 0, transform: "translate(-50%, -34px) scale(1)" },
      ],
      { duration: 1300, easing: "cubic-bezier(.2,.7,.2,1)" },
    )
    if (animation) animation.onfinish = () => chip.remove()
    else chip.remove()
  }

  const friends = ((): Part | null => {
    const scene = scenes[0]
    const qr = scene.querySelector<HTMLElement>(".receive__qr")
    const pill = scene.querySelector<HTMLElement>("[data-receive-pill]")
    const scan = scene.querySelector<HTMLElement>(".receive__scan")
    const first = scene.querySelector<HTMLElement>("[data-receive-toast-first]")
    const second = scene.querySelector<HTMLElement>("[data-receive-toast-second]")
    if (!qr || !pill || !scan || !first || !second) return null
    const toasts = [first, second]
    if (!reduceMotion) {
      toasts.forEach((toast) => {
        toast.classList.remove("receive__pop")
        toast.classList.add("receive__toast--js")
      })
      pill.classList.add("receive__pill--js")
    }
    return {
      scene,
      length: 6800,
      reset() {
        toasts.forEach((toast) => pop(toast, false))
        scan.classList.remove("is-on")
        pill.classList.remove("is-press", "is-done")
      },
      rest() {
        toasts.forEach((toast) => pop(toast, true))
        scan.classList.remove("is-on")
        pill.classList.remove("is-press", "is-done")
      },
      play() {
        at(500, () => scan.classList.add("is-on"))
        at(1700, () => {
          scan.classList.remove("is-on")
          pop(first, true)
        })
        at(3100, () => {
          pill.classList.add("is-press", "is-done")
        })
        at(3500, () => pill.classList.remove("is-press"))
        at(4000, () => pop(second, true))
        at(5200, () => pill.classList.remove("is-done"))
      },
    }
  })()

  const split = ((): Part | null => {
    const scene = scenes[1]
    const card = scene.querySelector<HTMLElement>("[data-receive-split]")
    const count = scene.querySelector<HTMLElement>("[data-receive-count]")
    const sum = scene.querySelector<HTMLElement>("[data-receive-sum]")
    const fill = scene.querySelector<HTMLElement>("[data-receive-fill]")
    const people = scene.querySelector<HTMLElement>("[data-receive-people]")
    if (!card || !count || !sum || !fill || !people) return null
    const rows = Array.from(people.children) as HTMLElement[]
    if (rows.length !== 4) return null
    const parts = rows.map((row) => {
      const who = row.children[1] as HTMLElement | undefined
      return {
        sub: who?.children[1] as HTMLElement | undefined,
        amount: row.children[2] as HTMLElement | undefined,
        status: row.children[3] as HTMLElement | undefined,
      }
    })
    if (parts.some((part) => !part.sub || !part.amount || !part.status)) return null
    const cells = parts as { sub: HTMLElement; amount: HTMLElement; status: HTMLElement }[]
    const waitText = cells[3].sub.textContent ?? ""
    const paidText = [
      cells[0].sub.textContent ?? "",
      cells[1].sub.textContent ?? "",
      cells[2].sub.textContent ?? "",
      cells[1].sub.textContent ?? "",
    ]
    const startCount = count.textContent ?? ""
    const startSum = sum.textContent ?? ""
    const shareValue = Number(cells[0].amount.textContent?.replace(/[^0-9.]/g, "")) || 30
    const total = shareValue * rows.length

    card.classList.add("receive__split--js")
    fill.classList.add("receive__fill--js")
    cells.forEach((cell, i) => {
      cell.amount.classList.add("receive__share--js")
      if (i === 0) return
      cell.status.classList.remove("receive__pop", "receive__status--due")
      cell.status.classList.add("receive__status--js")
    })
    cells[3].amount.classList.remove("receive__share--due")

    const setPaid = (cell: (typeof cells)[number], on: boolean, i: number) => {
      cell.status.classList.toggle("is-waiting", !on)
      cell.sub.textContent = on ? paidText[i] : waitText
      cell.amount.classList.toggle("is-unpaid", !on)
    }
    const show = (n: number) => {
      count.textContent =
        n === rows.length
          ? receive.split.everyonePaid
          : receive.split.paidCount
              .replace("{n}", String(n))
              .replace("{total}", String(rows.length))
      count.classList.toggle("is-complete", n === rows.length)
      sum.textContent = `$${n * shareValue} of $${total}`
      fill.style.width = `${n * (100 / rows.length)}%`
    }

    return {
      scene,
      length: 7200,
      reset() {
        cells.slice(1).forEach((cell, i) => setPaid(cell, false, i + 1))
        show(1)
      },
      rest() {
        cells.slice(1).forEach((cell, i) => setPaid(cell, i < 2, i + 1))
        count.textContent = startCount
        count.classList.remove("is-complete")
        sum.textContent = startSum
        fill.style.width = "75%"
      },
      play() {
        ;[1, 2, 3].forEach((k, j) => {
          at(900 + j * 1100, () => {
            setPaid(cells[k], true, k)
            show(k + 1)
            const { x, y } = pointIn(card, cells[k].amount)
            float(card, `+$${shareValue}`, x, y - cells[k].amount.offsetHeight / 2 - 6)
          })
        })
      },
    }
  })()

  const work = ((): Part | null => {
    const scene = scenes[2]
    const wallet = scene.querySelector<HTMLElement>("[data-receive-wallet]")
    const card = scene.querySelector<HTMLElement>("[data-receive-request]")
    const status = scene.querySelector<HTMLElement>("[data-receive-status]")
    const toast = scene.querySelector<HTMLElement>("[data-receive-paid-toast]")
    const route = scene.querySelector<SVGSVGElement>(".receive__route")
    const line = scene.querySelector<SVGPathElement>(".receive__route-line")
    const trail = scene.querySelector<SVGPathElement>(".receive__route-trail")
    const coin = scene.querySelector<HTMLElement>(".receive__coin")
    if (!wallet || !card || !status || !toast || !route || !line || !trail || !coin) return null
    const paidText = status.textContent ?? ""
    let length = 0

    if (!reduceMotion) {
      toast.classList.remove("receive__pop")
      toast.classList.add("receive__toast--js")
    }
    status.classList.remove("receive__pop")
    status.classList.add("receive__chip--js")

    const draw = () => {
      const width = scene.clientWidth
      const height = scene.clientHeight
      if (!width || !height) return
      route.setAttribute("viewBox", `0 0 ${width} ${height}`)
      const host = scene.getBoundingClientRect()
      const from = wallet.getBoundingClientRect()
      const to = card.getBoundingClientRect()
      const sx = Math.min(Math.max(from.left - host.left + from.width / 2, 16), width - 16)
      const sy = from.bottom - host.top + 8
      const ex = Math.min(Math.max(to.left - host.left - 10, 16), width - 16)
      const ey = to.top - host.top + 132
      const d = `M${sx} ${sy} C${sx} ${sy + 120} ${Math.max(0, ex - 120)} ${ey} ${ex} ${ey}`
      line.setAttribute("d", d)
      trail.setAttribute("d", d)
      length = trail.getTotalLength()
      trail.style.strokeDasharray = `${length} ${length}`
    }
    const stopCoin = () => {
      coin.classList.remove("is-on")
      coin.getAnimations?.().forEach((animation) => animation.cancel())
    }
    const redraw = () => {
      if (!scene.classList.contains("is-on")) return
      const waiting = status.classList.contains("is-wait")
      draw()
      trail.style.transition = "none"
      trail.style.strokeDashoffset = waiting ? String(length) : "0"
    }

    return {
      scene,
      length: 6800,
      reset() {
        draw()
        pop(toast, false)
        status.textContent = receive.work.notPaid
        status.classList.add("is-wait")
        trail.style.transition = "none"
        trail.style.strokeDashoffset = String(length)
        stopCoin()
      },
      rest() {
        draw()
        pop(toast, true)
        status.textContent = paidText
        status.classList.remove("is-wait")
        trail.style.transition = "none"
        trail.style.strokeDashoffset = "0"
        stopCoin()
      },
      play() {
        at(500, () => {
          trail.style.transition = "stroke-dashoffset 1.1s cubic-bezier(.45,0,.2,1)"
          trail.style.strokeDashoffset = "0"
          const frames = Array.from({ length: 25 }, (_, i) => {
            const point = trail.getPointAtLength((length * i) / 24)
            return {
              transform: `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`,
            }
          })
          coin.classList.add("is-on")
          const animation = coin.animate?.(frames, {
            duration: 1100,
            easing: "cubic-bezier(.45,0,.2,1)",
            fill: "forwards",
          })
          if (animation) animation.onfinish = () => coin.classList.remove("is-on")
        })
        at(1650, () => {
          status.textContent = paidText
          status.classList.remove("is-wait")
          card.animate?.(
            [{ transform: "scale(1)" }, { transform: "scale(1.015)" }, { transform: "scale(1)" }],
            { duration: 420, easing: "ease-out" },
          )
        })
        at(2300, () => pop(toast, true))
      },
      resize: redraw,
    }
  })()

  if (!friends || !split || !work) {
    root.classList.add("receive--tabs")
    list.setAttribute("aria-orientation", "vertical")
    mountTabs(list, uses, scenes, (index) => {
      scenes.forEach((scene, k) => scene.classList.toggle("is-on", k === index))
    })
    holdCopyHeight()
    return
  }

  const parts = [friends, split, work]
  let current = 0
  let auto = !reduceMotion
  let autoAdvancing = false
  let live = false
  let held = false
  let running = false

  const activate = (index: number) => {
    current = index
    clearTimers()
    uses.forEach((use, k) => {
      const on = k === index
      use.classList.toggle("is-on", on)
      use.classList.remove("is-auto")
      if (on && auto && live && !held && !document.hidden) {
        void use.offsetWidth
        use.classList.add("is-auto")
      }
      use.setAttribute("aria-selected", String(on))
      use.tabIndex = on ? 0 : -1
    })
    scenes.forEach((scene, k) => {
      const on = k === index
      scene.classList.toggle("is-on", on)
      scene.classList.remove("is-live")
      scene.setAttribute("aria-hidden", String(!on))
    })
    const part = parts[index]
    if (reduceMotion) {
      part.rest()
      return
    }
    const scene = part.scene
    void scene.offsetWidth
    scene.classList.add("is-live")
    part.reset()
    if (!live || document.hidden) return
    part.play()
    if (auto && !held) at(part.length, () => goTo((current + 1) % parts.length))
  }

  const goTo = (index: number) => {
    if (index === current) {
      activate(index)
      return
    }
    autoAdvancing = true
    uses[index].click()
    autoAdvancing = false
  }

  const stop = () => {
    auto = false
    clearTimers()
    uses.forEach((use) => use.classList.remove("is-auto"))
  }

  let wasAway = false
  const sync = () => {
    if (reduceMotion) return
    const on = auto && live && !held && !document.hidden
    root.classList.toggle("is-paused", auto && live && (held || document.hidden))
    if (!live || document.hidden) {
      wasAway = true
      running = false
      clearTimers()
      uses.forEach((use) => use.classList.remove("is-auto"))
      return
    }
    if (!auto) {
      running = false
      return
    }
    if (on && (!running || wasAway)) {
      wasAway = false
      running = true
      activate(0)
    } else if (!on && running) {
      running = false
      clearTimers()
    }
  }

  root.classList.add("receive--tabs")
  holdCopyHeight()
  if (!reduceMotion) {
    root.classList.add("receive--motion")
    uses.forEach((use, i) => use.style.setProperty("--receive-d", `${parts[i].length}ms`))
  }
  list.setAttribute("aria-orientation", "vertical")
  mountTabs(list, uses, scenes, (index) => {
    if (!autoAdvancing) stop()
    activate(index)
  })
  list.addEventListener(
    "click",
    (e) => {
      const use = (e.target as HTMLElement).closest<HTMLElement>("[data-receive-use]")
      if (autoAdvancing || !use) return
      stop()
      if (uses.indexOf(use) === current) activate(current)
    },
    true,
  )
  list.addEventListener(
    "keydown",
    (e) => {
      if (ACTIVATE_KEYS.includes(e.key)) stop()
    },
    true,
  )

  // A section can scroll under a still pointer. Only an actual pointer move over it pauses the
  // autoplay; entering it by scrolling does not.
  let pointerInside = false
  let lastPointer = { x: -1, y: -1 }
  root.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return
    pointerInside = true
    if (event.clientX === lastPointer.x && event.clientY === lastPointer.y) return
    lastPointer = { x: event.clientX, y: event.clientY }
    held = true
    sync()
  })
  root.addEventListener("pointerleave", () => {
    pointerInside = false
    held = false
    sync()
  })
  // Scrolling under a still pointer does not re-arm the pause. The next real move outside the
  // section records where the pointer went.
  document.addEventListener(
    "pointermove",
    (event) => {
      if (pointerInside || event.pointerType === "touch") return
      const box = root.getBoundingClientRect()
      if (
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom
      )
        return
      lastPointer = { x: event.clientX, y: event.clientY }
    },
    { passive: true },
  )
  root.addEventListener("focusin", () => {
    held = true
    sync()
  })
  root.addEventListener("focusout", (e) => {
    if (root.contains(e.relatedTarget as Node | null)) return
    held = false
    sync()
  })
  document.addEventListener("visibilitychange", sync)
  const redraw = () => parts.forEach((part) => part.resize?.())
  if (typeof ResizeObserver === "function") new ResizeObserver(redraw).observe(stage)
  else window.addEventListener("resize", redraw)
  document.fonts?.ready.then(redraw)

  activate(0)
  if (reduceMotion) return
  if (!("IntersectionObserver" in window)) {
    live = true
    sync()
    return
  }
  new IntersectionObserver(
    ([entry]) => {
      if (!entry) return
      if (!entry.isIntersecting && live) wasAway = true
      live = entry.isIntersecting
      sync()
    },
    { threshold: 0.35 },
  ).observe(stage)
}

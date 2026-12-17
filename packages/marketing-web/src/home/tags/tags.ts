import { movementHold } from "../shared/movementHold"
/** Plays the chat on a loop while it is on screen: typing dots, the messages, the request, a tap on
 * its button, the reply and the receipt, then it clears and starts again. Hover or keyboard focus
 * pauses it, and using the Pay button stops it for good. Without the script, or with reduced
 * motion, the whole chat shows at once. */
export function mountTags(root: HTMLElement, reduceMotion: boolean) {
  const chat = root.querySelector<HTMLElement>("[data-tags-chat]")
  const pay = chat?.querySelector<HTMLElement>("[data-tags-pay]")
  const steps = Array.from(chat?.querySelectorAll<HTMLElement>("[data-tags-step]") ?? [])
  if (reduceMotion || !chat || !pay || steps.length !== 5) return
  const [hey, tickets, request, reply, status] = steps

  // The demo's Pay becomes a real button. Using it stops the loop and shows the finished chat.
  const control = document.createElement("button")
  control.type = "button"
  control.className = pay.className
  control.textContent = pay.textContent
  control.tabIndex = -1
  pay.replaceWith(control)

  const typing = (side: "them" | "me") => {
    const dots = document.createElement("span")
    dots.className = `tags__typing tags__typing--${side}`
    dots.setAttribute("aria-hidden", "true")
    dots.append(...Array.from({ length: 3 }, () => document.createElement("i")))
    chat.append(dots)
    return dots
  }
  const theirDots = typing("them")
  const myDots = typing("me")

  const show = (el: HTMLElement, on = true) => el.classList.toggle("tags__step--shown", on)
  const dots = (el: HTMLElement, on: boolean) => el.classList.toggle("tags__typing--shown", on)

  // Typing dots stand where the next message lands.
  const placeDots = (el: HTMLElement, over: HTMLElement, side: "them" | "me") => {
    el.style.setProperty("--dots-top", `${over.offsetTop}px`)
    el.style.setProperty(
      "--dots-inset",
      `${
        side === "them" ? over.offsetLeft : chat.clientWidth - over.offsetLeft - over.offsetWidth
      }px`,
    )
  }

  const reset = () => {
    steps.forEach((el) => {
      show(el, false)
      el.style.transitionDelay = ""
    })
    chat.classList.remove("tags__chat--clearing")
    dots(theirDots, false)
    dots(myDots, false)
    control.classList.remove("tags__pay--pressed")
    control.tabIndex = -1
  }

  const LOOP = 9400
  const events: Array<[number, () => void]> = [
    [
      250,
      () => {
        placeDots(theirDots, hey, "them")
        dots(theirDots, true)
      },
    ],
    [
      1000,
      () => {
        dots(theirDots, false)
        show(hey)
      },
    ],
    [
      1350,
      () => {
        placeDots(theirDots, tickets, "them")
        dots(theirDots, true)
      },
    ],
    [
      2150,
      () => {
        dots(theirDots, false)
        show(tickets)
      },
    ],
    [
      2650,
      () => {
        show(request)
        control.tabIndex = 0
      },
    ],
    [3650, () => control.classList.add("tags__pay--pressed")],
    [3850, () => control.classList.remove("tags__pay--pressed")],
    [
      4250,
      () => {
        placeDots(myDots, reply, "me")
        dots(myDots, true)
      },
    ],
    [
      5050,
      () => {
        dots(myDots, false)
        show(reply)
      },
    ],
    [5450, () => show(status)],
    [
      8350,
      () => {
        steps.forEach((el, i) => (el.style.transitionDelay = `${i * 90}ms`))
        chat.classList.add("tags__chat--clearing")
        control.tabIndex = -1
      },
    ],
  ]

  let elapsed = 0
  let index = 0
  let raf = 0
  let last = 0
  let inView = false
  let hovered = false
  let focused = false
  let stopped = false

  // The loop and the typing dots stop while the chat is offscreen, held or in a hidden tab.
  const running = () => !stopped && inView && !hovered && !focused && !document.hidden
  const syncPaused = () => {
    chat.classList.toggle("tags__chat--paused", !running())
    if (!running() || raf) return
    last = 0
    raf = requestAnimationFrame(frame)
  }

  const stop = () => {
    stopped = true
    cancelAnimationFrame(raf)
    chat.classList.remove("tags__chat--live", "tags__chat--clearing", "tags__chat--paused")
    steps.forEach((el) => {
      show(el)
      el.style.transitionDelay = ""
    })
    theirDots.remove()
    myDots.remove()
    control.classList.remove("tags__pay--pressed")
    control.tabIndex = 0
  }
  control.addEventListener("click", stop)

  movementHold(chat, (held) => {
    hovered = held
    syncPaused()
  })
  chat.addEventListener("focusin", () => {
    focused = true
    syncPaused()
  })
  chat.addEventListener("focusout", (event) => {
    if (chat.contains(event.relatedTarget as Node | null)) return
    focused = false
    syncPaused()
  })

  const frame = (now: number) => {
    if (!running()) {
      raf = 0
      return
    }
    raf = requestAnimationFrame(frame)
    const dt = last ? Math.max(0, now - last) : 0
    last = now
    elapsed += dt
    if (elapsed >= LOOP) {
      elapsed %= LOOP
      index = 0
      reset()
    }
    while (index < events.length && events[index][0] <= elapsed) {
      events[index][1]()
      index++
    }
  }

  chat.classList.add("tags__chat--live")
  reset()
  new IntersectionObserver(
    ([entry]) => {
      inView = entry.isIntersecting
      syncPaused()
    },
    { threshold: 0 },
  ).observe(chat)
  document.addEventListener("visibilitychange", syncPaused)
}

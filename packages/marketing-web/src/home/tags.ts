/** Plays the chat out step by step each time it scrolls into view: typing dots, the messages, the
 * request and a tap on its button. Without the script, or with reduced motion, the whole chat
 * shows at once. */
export function mountTags(root: HTMLElement, reduceMotion: boolean) {
  const chat = root.querySelector<HTMLElement>("[data-tags-chat]")
  const pay = chat?.querySelector<HTMLElement>("[data-tags-pay]")
  const steps = Array.from(chat?.querySelectorAll<HTMLElement>("[data-tags-step]") ?? [])
  if (reduceMotion || !chat || !pay || steps.length !== 5) return
  const [hey, tickets, request, reply, status] = steps

  const typing = (side: "them" | "me") => {
    const dots = document.createElement("span")
    dots.className = `tags__typing tags__typing--${side}`
    dots.append(...Array.from({ length: 3 }, () => document.createElement("i")))
    chat.append(dots)
    return dots
  }
  const theirDots = typing("them")
  const myDots = typing("me")

  let timers: number[] = []
  const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms))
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
    timers.forEach(window.clearTimeout)
    timers = []
    steps.forEach((el) => show(el, false))
    dots(theirDots, false)
    dots(myDots, false)
    pay.classList.remove("tags__pay--pressed")
  }

  const play = () => {
    reset()
    at(250, () => {
      placeDots(theirDots, hey, "them")
      dots(theirDots, true)
    })
    at(1000, () => {
      dots(theirDots, false)
      show(hey)
    })
    at(1350, () => {
      placeDots(theirDots, tickets, "them")
      dots(theirDots, true)
    })
    at(2150, () => {
      dots(theirDots, false)
      show(tickets)
    })
    at(2650, () => show(request))
    at(3650, () => pay.classList.add("tags__pay--pressed"))
    at(3850, () => pay.classList.remove("tags__pay--pressed"))
    at(4250, () => {
      placeDots(myDots, reply, "me")
      dots(myDots, true)
    })
    at(5050, () => {
      dots(myDots, false)
      show(reply)
    })
    at(5450, () => show(status))
  }

  chat.classList.add("tags__chat--live")
  let playing = false
  new IntersectionObserver(
    ([entry]) => {
      if (entry.isIntersecting && entry.intersectionRatio >= 0.35 && !playing) {
        playing = true
        play()
      } else if (!entry.isIntersecting && playing) {
        playing = false
        reset()
      }
    },
    { threshold: [0, 0.35] },
  ).observe(chat)
}

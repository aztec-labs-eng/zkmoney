// Progressive touches only: the page reads and links without JavaScript. The "js" class gates every
// style that hides something until a script can show it, so it is set here, not in the page head.
document.documentElement.classList.add("js")

const nav = document.querySelector<HTMLElement>("[data-nav]")
const toggle = document.querySelector<HTMLButtonElement>("[data-nav-toggle]")

function setMenu(open: boolean) {
  if (!nav || !toggle) return
  nav.classList.toggle("nav--open", open)
  toggle.setAttribute("aria-expanded", String(open))
}

toggle?.addEventListener("click", () => setMenu(!nav?.classList.contains("nav--open")))
nav?.querySelectorAll<HTMLAnchorElement>(".nav__links a").forEach((a) =>
  a.addEventListener("click", () => setMenu(false)),
)
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") setMenu(false)
})

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
const pending = new Set(document.querySelectorAll<HTMLElement>(".reveal"))

// A synchronous rect check on scroll: it cannot be starved when the page's frames are throttled,
// and a dozen rects per scroll event cost nothing.
function revealInView() {
  const limit = window.innerHeight * 0.95
  for (const el of pending) {
    if (el.getBoundingClientRect().top > limit) continue
    el.classList.add("is-visible")
    pending.delete(el)
  }
}

if (reduceMotion) {
  pending.forEach((el) => el.classList.add("is-visible"))
  pending.clear()
} else {
  window.addEventListener("scroll", revealInView, { passive: true })
  window.addEventListener("resize", revealInView)
  window.addEventListener("load", revealInView)
  revealInView()
}

// Solid nav once the hero scrolls under it.
const onScroll = () => nav?.classList.toggle("nav--scrolled", window.scrollY > 24)
onScroll()
window.addEventListener("scroll", onScroll, { passive: true })

// Clips carry no autoplay attribute: they play only while on screen, and with reduced motion they
// wait for a tap.
const clips = Array.from(document.querySelectorAll<HTMLVideoElement>("[data-clip]"))
if (reduceMotion) {
  for (const v of clips) {
    v.pause()
    v.controls = true
  }
} else if ("IntersectionObserver" in window) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const v = target as HTMLVideoElement
        if (isIntersecting) v.play().catch(() => {})
        else v.pause()
      }
    },
    { threshold: 0.15 },
  )
  clips.forEach((v) => io.observe(v))
}

// The film with sound, in a dialog.
const dialog = document.querySelector<HTMLDialogElement>("[data-film-dialog]")
const filmVideo = document.querySelector<HTMLVideoElement>("[data-film-video]")
const openFilm = () => {
  if (!dialog || !filmVideo) return
  dialog.showModal()
  filmVideo.currentTime = 0
  filmVideo.play().catch(() => {})
}
const closeFilm = () => {
  if (!dialog || !filmVideo) return
  filmVideo.pause()
  if (dialog.open) dialog.close()
}
document.querySelector("[data-open-film]")?.addEventListener("click", openFilm)
document.querySelector("[data-close-film]")?.addEventListener("click", closeFilm)
dialog?.addEventListener("close", () => filmVideo?.pause())
dialog?.addEventListener("click", (e) => {
  if (e.target === dialog) closeFilm()
})

// The Savings balance counts up once it is in view, then keeps ticking, as the wallet's own does.
const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
})
for (const el of document.querySelectorAll<HTMLElement>("[data-tick]")) {
  const target = Number(el.dataset.tick)
  if (reduceMotion) {
    el.textContent = money.format(target)
    continue
  }
  let started = false
  const run = () => {
    if (started || el.getBoundingClientRect().top > window.innerHeight * 0.9) return
    started = true
    const t0 = performance.now()
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / 1800)
      const eased = 1 - Math.pow(1 - p, 3)
      el.textContent = money.format(target * eased)
      if (p < 1) requestAnimationFrame(tick)
      else {
        let value = target
        setInterval(() => {
          value += 0.0001
          el.textContent = money.format(value)
        }, 600)
      }
    }
    requestAnimationFrame(tick)
  }
  window.addEventListener("scroll", run, { passive: true })
  run()
}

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

// Solid nav capsule once the hero scrolls under it.
const onScroll = () => nav?.classList.toggle("nav--scrolled", window.scrollY > 24)
onScroll()
window.addEventListener("scroll", onScroll, { passive: true })

// The nav link for the section in view lights up.
const navLinks = new Map<string, HTMLAnchorElement>()
nav?.querySelectorAll<HTMLAnchorElement>('.nav__links a[href^="#"]').forEach((a) => {
  navLinks.set(a.getAttribute("href")!.slice(1), a)
})
const spyTargets = Array.from(navLinks.keys())
  .map((id) => document.getElementById(id))
  .filter((el): el is HTMLElement => el !== null)
function spy() {
  const line = window.innerHeight * 0.35
  let current: string | undefined
  for (const el of spyTargets) if (el.getBoundingClientRect().top <= line) current = el.id
  navLinks.forEach((a, id) => a.classList.toggle("is-active", id === current))
}
window.addEventListener("scroll", spy, { passive: true })
spy()

// The coin ring drifts against the scroll.
const coins = document.querySelector<HTMLElement>(".hero__coins")
if (coins && !reduceMotion) {
  let queued = false
  window.addEventListener(
    "scroll",
    () => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        queued = false
        const y = Math.min(window.scrollY, 900)
        coins.style.transform = `translate3d(0, ${y * 0.18}px, 0) rotate(${y * 0.01}deg)`
      })
    },
    { passive: true },
  )
}

// The tag in the first illustration types itself once it is on screen.
const tagCard = document.querySelector<HTMLElement>(".glass--tag")
const tagValue = tagCard?.querySelector<HTMLElement>(".ui-field__value")
if (tagCard && tagValue) {
  const full = tagValue.textContent ?? ""
  if (reduceMotion) {
    tagCard.classList.add("is-typed")
  } else {
    tagValue.textContent = ""
    tagValue.dataset.type = "typing"
    let started = false
    const type = () => {
      if (started || tagCard.getBoundingClientRect().top > window.innerHeight * 0.8) return
      started = true
      let i = 0
      const step = () => {
        tagValue.textContent = full.slice(0, ++i)
        if (i < full.length) setTimeout(step, 70 + Math.random() * 60)
        else {
          tagValue.dataset.type = "done"
          setTimeout(() => tagCard.classList.add("is-typed"), 200)
        }
      }
      setTimeout(step, 500)
    }
    window.addEventListener("scroll", type, { passive: true })
    type()
  }
}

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

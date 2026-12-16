import { SECTION_MOUNTS } from "./home/sections"
import { mountMetrics, ping } from "./metrics"

// Progressive touches only: the page reads and links without JavaScript. The "js" class gates every
// style that hides something until a script can show it, so it is set here, not in the page head.
document.documentElement.classList.add("js")
mountMetrics(document)

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches

const nav = document.querySelector<HTMLElement>("[data-nav]")
const toggle = document.querySelector<HTMLButtonElement>("[data-nav-toggle]")

function setMenu(open: boolean) {
  if (!nav || !toggle) return
  nav.classList.toggle("nav--open", open)
  toggle.setAttribute("aria-expanded", String(open))
}

toggle?.addEventListener("click", () => setMenu(!nav?.classList.contains("nav--open")))
nav
  ?.querySelectorAll<HTMLAnchorElement>("a")
  .forEach((a) => a.addEventListener("click", () => setMenu(false)))
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") setMenu(false)
})

// Darker nav once the page scrolls under it.
const onScroll = () => nav?.classList.toggle("nav--scrolled", window.scrollY > 24)
onScroll()
window.addEventListener("scroll", onScroll, { passive: true })

const pending = new Set(document.querySelectorAll<HTMLElement>(".reveal"))

// A synchronous rect check on scroll: it cannot be starved when the page's frames are throttled.
function revealInView() {
  const limit = window.innerHeight * 0.92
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

for (const [id, mount] of Object.entries(SECTION_MOUNTS)) {
  const root = document.getElementById(id)
  if (root) mount(root, reduceMotion)
}

// The film with sound, in a dialog.
const dialog = document.querySelector<HTMLDialogElement>("[data-film-dialog]")
const filmVideo = document.querySelector<HTMLVideoElement>("[data-film-video]")
const openFilm = () => {
  if (!dialog || !filmVideo) return
  dialog.showModal()
  ping("marketing_film_opened")
  filmVideo.currentTime = 0
  filmVideo.play().catch(() => {})
}
const closeFilm = () => {
  if (!dialog || !filmVideo) return
  filmVideo.pause()
  if (dialog.open) dialog.close()
}
document.querySelectorAll("[data-open-film]").forEach((b) => b.addEventListener("click", openFilm))
document.querySelector("[data-close-film]")?.addEventListener("click", closeFilm)
dialog?.addEventListener("close", () => filmVideo?.pause())
dialog?.addEventListener("click", (e) => {
  if (e.target === dialog) closeFilm()
})

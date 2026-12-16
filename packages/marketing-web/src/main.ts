import { mountHero } from "./home/hero"
import { SECTION_MOUNTS } from "./home/sections"
import { mountMetrics } from "./metrics"

// Progressive touches only: the page reads and links without JavaScript. The "js" class gates every
// style that hides something until a script can show it, so it is set here, not in the page head.
document.documentElement.classList.add("js")
mountMetrics(document)

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches

const nav = document.querySelector<HTMLElement>("[data-nav]")
const toggle = document.querySelector<HTMLButtonElement>("[data-nav-toggle]")
const menu = document.querySelector<HTMLElement>("[data-nav-menu]")
const close = document.querySelector<HTMLButtonElement>("[data-nav-close]")

// The phone menu covers the page, so the page behind it stops scrolling while it is open.
function setMenu(open: boolean) {
  if (!nav || !toggle || !menu || open === !menu.hidden) return
  menu.hidden = !open
  nav.classList.toggle("nav--open", open)
  document.documentElement.classList.toggle("menu-open", open)
  toggle.setAttribute("aria-expanded", String(open))
  if (open) close?.focus()
  else toggle.focus()
}

toggle?.addEventListener("click", () => setMenu(true))
close?.addEventListener("click", () => setMenu(false))
menu?.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setMenu(false)))
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") setMenu(false)
})
window.matchMedia("(min-width: 900px)").addEventListener("change", (e) => {
  if (e.matches) setMenu(false)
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

const portal = document.querySelector<HTMLElement>("[data-portal]")
if (portal) mountHero(portal, reduceMotion)

for (const [id, mount] of Object.entries(SECTION_MOUNTS)) {
  const root = document.getElementById(id)
  if (root) mount(root, reduceMotion)
}

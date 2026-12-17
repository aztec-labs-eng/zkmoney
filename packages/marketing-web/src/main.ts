import { mountClosing } from "./home/closing/closing"
import { mountHero } from "./home/hero/hero"
import { SECTION_MOUNTS } from "./home/sections"
import { mountMetrics } from "./metrics"

// Progressive touches only: the page reads and links without JavaScript. The "js" class gates every
// style that hides something until a script can show it, so it is set here, not in the page head.
document.documentElement.classList.add("js")

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches

const nav = document.querySelector<HTMLElement>("[data-nav]")
const toggle = document.querySelector<HTMLButtonElement>("[data-nav-toggle]")
const menu = document.querySelector<HTMLElement>("[data-nav-menu]")
const close = document.querySelector<HTMLButtonElement>("[data-nav-close]")
const hero = document.querySelector<HTMLElement>(".hero")
const navCreate = nav?.querySelector<HTMLElement>("[data-nav-create]")
const menuCreate = menu?.querySelector<HTMLElement>("[data-menu-create]")

// The hero carries its own nav. A compact copy slides in once the hero scrolls away, light over
// light sections and dark over the night ones, like the prototype.
const topbar = document.createElement("div")
topbar.className = "topbar"
topbar.inert = true
const topbarBar = nav?.querySelector<HTMLElement>(".nav__bar")?.cloneNode(true) as
  | HTMLElement
  | undefined
if (topbarBar) {
  topbar.append(topbarBar)
  document.body.append(topbar)
}
const topToggle = topbar.querySelector<HTMLButtonElement>("[data-nav-toggle]")
const toggles = [toggle, topToggle].filter(Boolean) as HTMLButtonElement[]

mountMetrics(document)

// The hero has one CTA. Its nav equivalent appears only after the hero leaves the viewport; the
// compact bar's clone carries the same state. `inert` keeps the hidden CTA out of focus order.
const heroCreate = [navCreate, topbar.querySelector<HTMLElement>("[data-nav-create]")].filter(
  Boolean,
) as HTMLElement[]
const createLinks = [...heroCreate, menuCreate].filter(Boolean) as HTMLElement[]
function setNavCreate(show: boolean) {
  for (const link of createLinks) {
    link.classList.toggle("is-visible", show)
    link.inert = !show
    if (show) link.removeAttribute("aria-hidden")
    else link.setAttribute("aria-hidden", "true")
  }
}
if (hero) {
  new IntersectionObserver(([entry]) => setNavCreate(!entry.isIntersecting), {
    threshold: 0,
  }).observe(hero)
}

// The phone menu covers the page, so the page behind it stops scrolling while it is open.
let lastToggle = toggle
function setMenu(open: boolean) {
  if (!nav || !toggle || !menu || open === !menu.hidden) return
  menu.hidden = !open
  nav.classList.toggle("nav--open", open)
  document.documentElement.classList.toggle("menu-open", open)
  for (const t of toggles) t.setAttribute("aria-expanded", String(open))
  const page = Array.from(document.body.children).filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement && el !== nav && el !== topbar && !el.contains(menu),
  )
  for (const el of page) el.inert = open
  // The compact bar is a copy of the nav, so it stays out of the menu's way as well.
  topbar.inert = open || !topbarOn
  if (open) close?.focus()
  else lastToggle?.focus()
}

for (const t of toggles)
  t.addEventListener("click", () => {
    lastToggle = t
    setMenu(true)
  })
close?.addEventListener("click", () => setMenu(false))
menu?.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setMenu(false)))
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") setMenu(false)
  if (e.key !== "Tab" || !menu || menu.hidden) return
  const focusable = [
    close,
    ...Array.from(menu.querySelectorAll<HTMLElement>("a[href], button")),
  ].filter((el): el is HTMLElement => Boolean(el))
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
})
window.matchMedia("(min-width: 900px)").addEventListener("change", (e) => {
  if (e.matches) setMenu(false)
})

const darkSections = [".hero", ".oxide", ".closing"]
  .map((s) => document.querySelector<HTMLElement>(s))
  .filter(Boolean) as HTMLElement[]
let topbarOn = false
function syncTopbar() {
  const show = window.scrollY > (hero?.offsetHeight ?? 640) * 0.6
  if (show !== topbarOn) {
    topbarOn = show
    topbar.classList.toggle("is-on", show)
    topbar.inert = !show
  }
  const y = 36
  const dark = darkSections.some((el) => {
    const r = el.getBoundingClientRect()
    return r.top <= y && r.bottom >= y
  })
  topbar.classList.toggle("is-dark", dark)
}
syncTopbar()
window.addEventListener("scroll", syncTopbar, { passive: true })
window.addEventListener("resize", syncTopbar)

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

const closing = document.getElementById("closing")
if (closing) mountClosing(closing, reduceMotion)

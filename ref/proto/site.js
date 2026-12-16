const WALLET = "https://wallet.zk.money"
const DOCS = "https://docs.zk.money"
const SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"
const ETHBEAT = "https://ethbeat.org/privacy/projects/zkmoneyv6"
const $ = (id) => document.getElementById(id)
const page = $("page")
const viewport = $("viewport")
const topbar = $("topbar")

function fit() {
  const s = Math.max(0.25, innerWidth / 1440)
  page.style.transform = "scale(" + s + ")"
  topbar.style.transform = "scale(" + s + ")"
  viewport.style.height = page.offsetHeight * s + "px"
  return s
}
let scale = fit()
addEventListener("resize", () => (scale = fit()))
document.fonts?.ready.then(() => (scale = fit()))

const nav = $("9-0")
if (nav) {
  const clone = nav.cloneNode(true)
  clone.removeAttribute("id")
  clone.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"))
  topbar.appendChild(clone)
  topbar.removeAttribute("aria-hidden")
}
const darkSections = ["7-0"].map($).filter(Boolean)
function syncTopbar() {
  topbar.classList.toggle("is-on", scrollY > 640 * scale)
  topbar.classList.toggle(
    "is-dark",
    darkSections.some((el) => {
      const r = el.getBoundingClientRect()
      return r.top <= 40 * scale && r.bottom >= 40 * scale
    }),
  )
}
addEventListener("scroll", syncTopbar, { passive: true })

function scrollToEl(el) {
  if (!el) return
  const top = el.getBoundingClientRect().top + scrollY - (topbar.classList.contains("is-on") || true ? 76 * scale : 0)
  scrollTo({ top, behavior: "smooth" })
}

const ownText = (el) => (el.childElementCount === 0 ? el.textContent.trim() : null)
const buttonOf = (el) => {
  let b = el
  for (let i = 0; i < 2 && b.parentElement; i++) {
    const r = getComputedStyle(b.parentElement).borderTopLeftRadius
    if (parseFloat(r) >= 20 && b.parentElement.childElementCount <= 3) b = b.parentElement
    else break
  }
  return b
}
const ACTIONS = {
  "Create account": () => open(WALLET, "_blank"),
  "Sign in": () => open(WALLET, "_blank"),
  "Start saving": () => open(WALLET, "_blank"),
  Verify: () => open(WALLET, "_blank"),
  "Web wallet": () => open(WALLET, "_blank"),
  "Watch the demo": () => scrollToEl($("5F-0")),
  "Join the list": () => (location.href = "/early-access.html?from=banner"),
  "See all fees": () => openFaq("Are there limits or fees?"),
  "How it works, in full": () => open(DOCS, "_blank"),
  "How it works": () => open(DOCS + "/docs/how-it-works", "_blank"),
  "Desktop app": () => open("https://download.zk.money", "_blank"),
  "Card early access": () => (location.href = "/early-access.html?for=card&from=hero"),
  "Download desktop app": () => open("https://download.zk.money", "_blank"),
  "Start investing": () => open(WALLET, "_blank"),
  "Join the waitlist": () => (location.href = "/early-access.html?for=mobile&from=mobile"),
  "Choose your own tag": () => open(WALLET, "_blank"),
  "Read the docs": () => open(DOCS, "_blank"),
  Docs: () => open(DOCS, "_blank"),
  "Get started": () => scrollToEl($("EU-0")),
  "Privacy model": () => scrollToEl($("5F-0")),
  "Trust model": () => scrollToEl($("GP-0")),
}
const NAV = { Features: "7C-0", Privacy: "5F-0", "How it works": "GP-0", FAQ: "HV-0" }

for (const el of document.querySelectorAll("#page div, #page span, .topbar div")) {
  const t = ownText(el)
  if (!t) continue
  const inNav = el.closest('[id="9-0"]') || el.closest(".topbar")
  if (inNav && NAV[t]) {
    el.dataset.nav = t
    el.addEventListener("click", () => scrollToEl($(NAV[t])))
    continue
  }
  if (ACTIONS[t]) {
    const b = buttonOf(el)
    b.dataset.action = t
    b.addEventListener("click", ACTIONS[t])
  }
}
for (const logo of [$("A-0"), topbar.firstElementChild?.firstElementChild].filter(Boolean)) {
  logo.style.cursor = "pointer"
  logo.addEventListener("click", () => scrollTo({ top: 0, behavior: "smooth" }))
}

const l2beat = $("5J-0")
if (l2beat) {
  const a = Object.assign(document.createElement("a"), { href: ETHBEAT, target: "_blank", rel: "noopener", className: "ext-link" })
  l2beat.replaceWith(a)
  a.append(l2beat)
}
const OUTBOUND = { "Read about Oxide": "https://aztec-labs.com/blog/oxide", "Oxide on GitHub": "https://github.com/aztec-labs-eng/oxide" }
for (const el of [...document.querySelectorAll("#page div")]) {
  const href = OUTBOUND[ownText(el)]
  if (!href) continue
  const row = el.parentElement
  const a = Object.assign(document.createElement("a"), { href, target: "_blank", rel: "noopener", className: "ext-link" })
  row.replaceWith(a)
  a.append(row)
}

const io = (els, onIn, threshold = 0.18) => {
  const ob = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) { onIn(e.target); ob.unobserve(e.target) }
    },
    { threshold },
  )
  els.forEach((el) => el && ob.observe(el))
}
const stagger = (els, cls, step) =>
  els.forEach((el, i) => {
    el.classList.add(cls)
    el.style.transitionDelay = i * step + "ms"
  })

const sections = [...page.children].filter((s) => s.id !== "7-0" && s.id !== "2-0")
for (const s of sections) {
  const kids = [...s.children].filter((k) => getComputedStyle(k).position !== "absolute" || k.childElementCount > 0)
  stagger(kids, "reveal", 120)
  io(kids, (k) => k.classList.add("in"), 0.12)
}
const hero = $("7-0")
if (hero) {
  const kids = [...hero.children].filter((k) => k.id !== "9-0" && getComputedStyle(k).position !== "absolute")
  stagger(kids, "reveal", 140)
  requestAnimationFrame(() => requestAnimationFrame(() => kids.forEach((k) => k.classList.add("in"))))
}
function groupOf(id, minKids) {
  let el = $(id)
  while (el && el.parentElement && el.parentElement.childElementCount < minKids) el = el.parentElement
  return el ? [...el.parentElement.children] : []
}
const startCards = $("EX-0") ? [...$("EX-0").children] : []
const logoRow = $("39-0")
if (logoRow) {
  const logos = [...logoRow.children]
  const NAMES = ["Ethereum", "Base", "Arbitrum", "Avalanche", "HyperEVM", "6 more networks"]
  logos.forEach((l, i) => { l.setAttribute("role", "img"); l.setAttribute("aria-label", NAMES[i] ?? ""); l.title = NAMES[i] ?? "" })
  stagger(logos, "pop", 50)
  io([logoRow], () => logos.forEach((l) => l.classList.add("in")), 0.5)
}
const aboutFees = $("GL-0")
if (aboutFees) {
  aboutFees.dataset.action = "Fees and limits"
  aboutFees.addEventListener("click", () => openFaq("Are there limits or fees?"))
}
startCards.forEach((c) => c.classList.add("lift"))
stagger(startCards, "pop", 140)
io(startCards, (c) => c.classList.add("in"))

const HOW_LINKS = [DOCS + "/docs/privacy", DOCS + "/docs/trust", "https://github.com/aztec-labs-eng/zkmoney-public"]
const HOW = [
  ["GY-0", "GZ-0", "H2-0", "H4-0", "H7-0"],
  ["H9-0", "HA-0", "HD-0", "HF-0", "HI-0"],
  ["HK-0", "HL-0", "HO-0", "HQ-0", "HT-0"],
].map((ids) => ids.map($))
if (HOW.every((s) => s.every(Boolean))) {
  let current = 0
  let auto = true
  let timer
  const activate = (i) => {
    current = i
    HOW.forEach(([step], k) => {
      step.classList.toggle("is-on", k === i)
      step.classList.toggle("is-auto", k === i && auto)
    })
    clearTimeout(timer)
    if (auto) timer = setTimeout(() => activate((current + 1) % HOW.length), 6000)
  }
  HOW.forEach(([step, bar, num, arrow, text], i) => {
    step.classList.add("how-step")
    bar.classList.add("how-bar")
    num.classList.add("how-num")
    arrow.classList.add("how-arrow")
    const out = Object.assign(document.createElement("a"), { href: HOW_LINKS[i], target: "_blank", rel: "noopener", className: "how-out" })
    const title = [...step.querySelectorAll("div")].find((d) => !d.childElementCount && d !== num && !text.contains(d) && d.textContent.trim())
    out.setAttribute("aria-label", (title?.textContent.trim() ?? "Learn more") + " (opens in a new tab)")
    out.addEventListener("click", (e) => e.stopPropagation())
    arrow.replaceWith(out)
    out.append(arrow)
    text.classList.add("how-text")
    text.parentElement.classList.add("how-body")
    step.setAttribute("role", "button")
    step.tabIndex = 0
    const pick = () => { auto = false; activate(i) }
    step.addEventListener("click", pick)
    step.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick()))
  })
  HOW[0][0].classList.add("is-on")
  io([HOW[0][0].parentElement], () => activate(0), 0.4)
}

document.querySelectorAll('#page svg[style*="drop-shadow"]').forEach((svg, i) => {
  svg.classList.add("float")
  svg.style.animationDelay = -i * 1.3 + "s"
})

function lockShackle(svg) {
  if (!svg) return null
  const g = document.createElementNS("http://www.w3.org/2000/svg", "g")
  g.classList.add("lock-shackle")
  const paths = [...svg.children].filter((n) => n.tagName === "path").slice(0, 6)
  paths[0].before(g)
  paths.forEach((p) => g.appendChild(p))
  return g
}

const GLYPHS = "0123456789abcdef••"
const INDIGO = "#5762EA"
const easeInOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2)
const restart = (el, cls) => {
  if (!el) return
  el.classList.remove(cls)
  void el.offsetWidth
  el.classList.add(cls)
}

function makeFx(host, anchor) {
  const cv = document.createElement("canvas")
  cv.className = "fx-canvas"
  cv.setAttribute("aria-hidden", "true")
  if (anchor) anchor.after(cv)
  else host.append(cv)
  const ctx = cv.getContext("2d")
  const parts = []
  let w = 0
  let h = 0
  let k = 0
  return {
    ctx,
    get k() {
      return k
    },
    get alive() {
      return parts.length > 0
    },
    emit(p) {
      parts.push({ age: 0, alpha: 1, ...p, glyph: p.glyph ? GLYPHS[Math.floor(Math.random() * GLYPHS.length)] : null })
    },
    begin() {
      const nk = scale * Math.min(devicePixelRatio || 1, 2)
      if (nk !== k || host.offsetWidth !== w || host.offsetHeight !== h) {
        k = nk
        w = host.offsetWidth
        h = host.offsetHeight
        cv.width = Math.round(w * k)
        cv.height = Math.round(h * k)
      }
      ctx.setTransform(k, 0, 0, k, 0, 0)
      ctx.clearRect(0, 0, w, h)
    },
    step(dt) {
      const drag = Math.exp(-dt * 1.6)
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]
        p.age += dt
        if (p.age >= p.life) {
          parts.splice(i, 1)
          continue
        }
        p.vx *= drag
        p.vy *= drag
        p.x += p.vx * dt
        p.y += p.vy * dt
        const t = p.age / p.life
        ctx.globalAlpha = p.alpha * (t < 0.12 ? t / 0.12 : 1 - (t - 0.12) / 0.88)
        ctx.fillStyle = p.color
        if (p.glyph) {
          ctx.font = "600 " + p.size + 'px "Sen", system-ui, sans-serif'
          ctx.fillText(p.glyph, p.x, p.y)
        } else {
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.size * (1 - 0.5 * t), 0, Math.PI * 2)
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1
    },
  }
}

function drawPortal(fx, x, y0, y1, a) {
  const { ctx, k } = fx
  const mid = (y0 + y1) / 2
  const half = (y1 - y0) / 2
  ctx.save()
  ctx.globalAlpha = a
  ctx.translate(x, mid)
  ctx.scale(0.12, 1)
  const haze = ctx.createRadialGradient(0, 0, 0, 0, 0, half)
  haze.addColorStop(0, "rgba(87,98,234,0.3)")
  haze.addColorStop(1, "rgba(87,98,234,0)")
  ctx.fillStyle = haze
  ctx.fillRect(-half, -half, half * 2, half * 2)
  ctx.restore()
  ctx.save()
  ctx.globalAlpha = a
  const core = ctx.createLinearGradient(0, y0, 0, y1)
  core.addColorStop(0, "rgba(87,98,234,0)")
  core.addColorStop(0.2, INDIGO)
  core.addColorStop(0.8, INDIGO)
  core.addColorStop(1, "rgba(87,98,234,0)")
  ctx.shadowColor = "rgba(87,98,234,0.75)"
  ctx.shadowBlur = 12 * k
  ctx.fillStyle = core
  ctx.fillRect(x - 1.25, y0, 2.5, y1 - y0)
  ctx.shadowBlur = 0
  const hot = ctx.createLinearGradient(0, y0, 0, y1)
  hot.addColorStop(0, "rgba(255,255,255,0)")
  hot.addColorStop(0.5, "rgba(255,255,255,0.85)")
  hot.addColorStop(1, "rgba(255,255,255,0)")
  ctx.fillStyle = hot
  ctx.fillRect(x - 0.4, y0 + half * 0.3, 0.8, half * 1.4)
  ctx.restore()
}

const privacy = $("5F-0")
const pills = [$("66-0"), $("6A-0")]
if (privacy && pills.every(Boolean)) {
  const track = pills[0].parentElement
  const visual = track.parentElement
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const shackle = lockShackle(privacy.querySelector('svg[viewBox="0 0 400 500"]'))
  const thumb = document.createElement("div")
  thumb.className = "priv-thumb"
  track.classList.add("priv-track")
  track.prepend(thumb)
  const items = []
  privacy.querySelectorAll('[style*="blur("]').forEach((el) => {
    const blur = el.style.filter
    const dim = parseFloat(blur.slice(5)) > 12 ? "0.5" : "1"
    el.style.filter = "none"
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const nodes = []
    while (walk.nextNode()) nodes.push(walk.currentNode)
    nodes.forEach((node) => {
      const frag = document.createDocumentFragment()
      for (const c of node.textContent) {
        if (!c.trim()) {
          frag.append(c)
          continue
        }
        const s = document.createElement("span")
        s.className = "priv-ch"
        s.textContent = c
        frag.append(s)
        items.push({
          el: s,
          ink: true,
          set: (clear) => {
            s.style.filter = clear ? "blur(0px)" : blur
            s.style.opacity = clear ? "1" : dim
          },
        })
      }
      node.replaceWith(frag)
    })
  })
  if (shackle) items.push({ el: shackle.ownerSVGElement, ink: false, set: (clear) => shackle.classList.toggle("is-open", clear) })
  let mine = false
  const paint = (you) => {
    pills.forEach((p, i) => {
      const on = (i === 0) === you
      p.style.backgroundColor = "transparent"
      p.style.boxShadow = "none"
      p.setAttribute("aria-pressed", on)
      const label = p.lastElementChild
      label.style.color = on ? "#1D1E21" : "#6A6B71"
      label.style.fontWeight = on ? "600" : "500"
      p.querySelector("path")?.setAttribute("fill", on ? "#1D1E21" : "#6A6B71")
    })
    const active = pills[you ? 0 : 1]
    thumb.style.width = active.offsetWidth + "px"
    thumb.style.transform = `translateX(${active.offsetLeft}px)`
  }
  visual.classList.add("priv-visual")
  const fx = still ? null : makeFx(visual)
  let sweep = null
  let raf = 0
  let last = 0
  const frame = () => {
    const now = performance.now()
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
    last = now
    fx.begin()
    if (sweep) {
      const s = sweep
      const k = Math.min(1, (now - s.t0) / s.dur)
      const x = s.x0 + (s.x1 - s.x0) * easeInOut(k)
      for (const it of s.list) {
        if (!it.done && (it.l + it.r) / 2 <= x) {
          it.done = true
          it.set(s.you)
        }
        const a = Math.max(it.l, s.x)
        const b = Math.min(it.r, x)
        if (!it.ink || b <= a) continue
        const ih = (it.b - it.t) * 0.6
        const n = (b - a) * ih * (s.you ? 0.006 : 0.02)
        const count = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0)
        for (let i = 0; i < count; i++) {
          const px = a + Math.random() * (b - a)
          const py = it.t + (it.b - it.t) * 0.2 + Math.random() * ih
          if (!s.you && Math.random() < 0.06) {
            fx.emit({ x: px, y: py, vx: 30 + Math.random() * 80, vy: (Math.random() - 0.5) * 50, life: 1.4 + Math.random(), size: 11 + Math.random() * 5, color: "#A7A8AC", glyph: true })
            continue
          }
          fx.emit({
            x: px,
            y: py,
            vx: s.you ? 20 + Math.random() * 120 : 50 + Math.pow(Math.random(), 1.4) * 260,
            vy: (Math.random() - 0.5) * (s.you ? 70 : 130),
            life: s.you ? 0.4 + Math.random() * 0.4 : 0.6 + Math.random() * 0.9,
            size: 0.8 + Math.random() * (s.you ? 1.2 : 1.9),
            color: Math.random() < (s.you ? 0.7 : 0.28) ? INDIGO : "#8E8F95",
          })
        }
      }
      const sparks = Math.floor(dt * 70) + (Math.random() < (dt * 70) % 1 ? 1 : 0)
      for (let i = 0; i < sparks; i++) {
        fx.emit({ x, y: s.y0 + (s.y1 - s.y0) * (0.12 + Math.random() * 0.76), vx: (Math.random() - 0.3) * 140, vy: (Math.random() - 0.5) * 160, life: 0.3 + Math.random() * 0.4, size: 0.6 + Math.random() * 0.9, color: INDIGO })
      }
      s.x = x
      drawPortal(fx, x, s.y0, s.y1, Math.min(1, k / 0.08, (1 - k) / 0.08))
      if (k >= 1) sweep = null
    }
    fx.step(dt)
    raf = sweep || fx.alive ? requestAnimationFrame(frame) : 0
  }
  const go = (you) => {
    mine = you
    paint(you)
    if (!fx) return items.forEach((it) => it.set(you))
    sweep?.list.forEach((it) => !it.done && it.set(sweep.you))
    const vr = visual.getBoundingClientRect()
    const list = items.map((it) => {
      const r = it.el.getBoundingClientRect()
      return { ...it, l: (r.left - vr.left) / scale, r: (r.right - vr.left) / scale, t: (r.top - vr.top) / scale, b: (r.bottom - vr.top) / scale }
    })
    const x0 = Math.min(...list.map((it) => it.l)) - 50
    sweep = {
      t0: performance.now(),
      dur: 1500,
      x0,
      x1: Math.max(...list.map((it) => it.r)) + 50,
      y0: Math.min(...list.map((it) => it.t)) - 20,
      y1: Math.max(...list.map((it) => it.b)) + 20,
      x: x0,
      list,
      you,
    }
    if (!raf) {
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }
  }
  let timer = 0
  const next = (ms) => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (document.hidden) return next(800)
      go(!mine)
      next(4300)
    }, ms)
  }
  pills.forEach((p, i) => {
    p.classList.add("priv-pill")
    p.setAttribute("role", "button")
    p.tabIndex = 0
    const pick = () => {
      go(i === 0)
      next(4300)
    }
    p.addEventListener("click", pick)
    p.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick()))
  })
  items.forEach((it) => it.set(false))
  paint(false)
  document.fonts?.ready.then(() => paint(mine))
  requestAnimationFrame(() => requestAnimationFrame(() => thumb.classList.add("is-ready")))
  new IntersectionObserver(
    ([e]) => {
      if (e.isIntersecting) next(900)
      else clearTimeout(timer)
    },
    { threshold: 0.35 },
  ).observe(visual)
}

const flowSvg = $("4B-0")
const flowCard = $("4A-0")
if (flowSvg && flowCard) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const head = $("37-0")
  const pillDots = ["4K-0", "4O-0", "4S-0", "4W-0", "50-0", "54-0"].map($)
  const movers = ["4J-0", "4N-0", "4R-0", "4V-0", "4Z-0", "53-0", "56-0", "57-0", "58-0"].map($).filter(Boolean)
  const portal = [$("57-0"), $("56-0")]
  const balanceCard = $("58-0")
  let verb = null
  let caret = null
  if (head) {
    head.innerHTML = '<span class="type-text">Add money from</span><span class="type-caret" aria-hidden="true"></span><br>11 networks'
    ;[verb, caret] = head.children
  }
  let typing = 0
  const typeTo = (to) => {
    if (!verb) return 0
    if (still) {
      verb.textContent = to
      return 0
    }
    const id = ++typing
    const from = verb.textContent
    caret.className = "type-caret is-typing"
    const erase = () => {
      if (id !== typing) return
      if (verb.textContent) {
        verb.textContent = verb.textContent.slice(0, -1)
        return setTimeout(erase, 34)
      }
      setTimeout(type, 200)
    }
    const type = () => {
      if (id !== typing) return
      if (verb.textContent.length < to.length) {
        verb.textContent = to.slice(0, verb.textContent.length + 1)
        return setTimeout(type, 64)
      }
      caret.className = "type-caret is-done"
    }
    erase()
    return from.length * 34 + 200 + to.length * 64
  }
  const measure = () => {
    const W = flowCard.offsetWidth
    movers.forEach((el) => el.style.setProperty("--dx", W - 2 * el.offsetLeft - el.offsetWidth + "px"))
    const a = flowSvg.getBoundingClientRect()
    const b = flowCard.getBoundingClientRect()
    flowSvg.style.transformOrigin = W / 2 - (a.left - b.left) / scale + "px 50%"
  }
  movers.forEach((el, i) => {
    el.classList.add("flow-move")
    el.style.transitionDelay = (i < 6 ? i * 45 : 120) + "ms"
  })
  flowSvg.classList.add("flow-svg")
  measure()
  let out = false
  const setPhase = (o) => {
    out = o
    typeTo(o ? "Send money to" : "Add money from")
    flowSvg.classList.add("is-fading")
    setTimeout(() => flowSvg.classList.toggle("is-flipped", o), 300)
    setTimeout(() => flowSvg.classList.remove("is-fading"), 1000)
    flowCard.classList.toggle("flow-out", o)
  }
  const PHASE = 6500
  if (still) {
    let timer = 0
    new IntersectionObserver(([e]) => {
      clearInterval(timer)
      if (e.isIntersecting) timer = setInterval(() => !document.hidden && setPhase(!out), PHASE)
    }, { threshold: 0.3 }).observe(flowCard)
  } else {
    const fx = makeFx(flowCard, flowSvg)
    const paths = [...flowSvg.querySelectorAll("path")]
    const tailPath = paths.pop()
    let pts = null
    let W = 0
    const sample = () => {
      measure()
      W = flowCard.offsetWidth
      const a = flowSvg.getBoundingClientRect()
      const b = flowCard.getBoundingClientRect()
      const ox = (a.left - b.left) / scale
      const oy = (a.top - b.top) / scale
      const take = (p, n) => {
        const len = p.getTotalLength()
        return Array.from({ length: n + 1 }, (_, i) => {
          const q = p.getPointAtLength((len * i) / n)
          return [q.x + ox, q.y + oy]
        })
      }
      pts = { curves: paths.map((p) => take(p, 80)), tail: take(tailPath, 12) }
    }
    const SPLIT = 0.84
    const at = (i, u, mirror) => {
      const list = u < SPLIT ? pts.curves[i] : pts.tail
      const f = (u < SPLIT ? u / SPLIT : (u - SPLIT) / (1 - SPLIT)) * (list.length - 1)
      const j = Math.min(list.length - 2, Math.floor(f))
      const t = f - j
      const x = list[j][0] + (list[j + 1][0] - list[j][0]) * t
      return [mirror ? W - x : x, list[j][1] + (list[j + 1][1] - list[j][1]) * t]
    }
    const DUR = 1.8
    const START = 1.3
    let flows = []
    let spawnAt = []
    let phaseT = 0
    let clock = 0
    let raf = 0
    let last = 0
    let on = false
    const plan = (first) => (spawnAt = paths.map((_, i) => (first ? 0.25 : START) + i * 0.18 + Math.random() * 0.5))
    const burst = (x, y, glyphs) => {
      for (let i = 0; i < 14; i++) {
        const a = (Math.random() - 0.5) * Math.PI * 1.2
        const v = 40 + Math.random() * 140
        fx.emit({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.35 + Math.random() * 0.45, size: 0.7 + Math.random() * 1.2, color: Math.random() < 0.65 ? INDIGO : "#8E8F95" })
      }
      for (let i = 0; i < glyphs; i++) fx.emit({ x: x + 4, y: y + (Math.random() - 0.5) * 16, vx: 4 + Math.random() * 14, vy: (Math.random() < 0.5 ? -1 : 1) * (30 + Math.random() * 50), life: 1.1 + Math.random() * 0.8, size: 10 + Math.random() * 4, color: "#A7A8AC", glyph: true })
      portal.forEach((el) => restart(el, "portal-hit"))
    }
    const frame = () => {
      const now = performance.now()
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
      last = now
      clock += dt
      phaseT += dt
      if (!pts) sample()
      if (phaseT * 1000 >= PHASE) {
        phaseT = 0
        setPhase(!out)
        plan(false)
      }
      if (phaseT < PHASE / 1000 - DUR - 0.4)
        spawnAt.forEach((t, i) => {
          if (phaseT < t) return
          flows.push({ i, t0: clock, out, crossed: false })
          spawnAt[i] = t + 1.2 + Math.random() * 1
        })
      fx.begin()
      const ctx = fx.ctx
      flows = flows.filter((f) => {
        const k = (clock - f.t0) / DUR
        if (k >= 1) {
          if (f.out) restart(pillDots[f.i], "dot-hit")
          else restart(balanceCard, "bal-hit")
          return false
        }
        const u = easeInOut(k)
        const pos = (v) => at(f.i, f.out ? 1 - v : v, f.out)
        const side = f.out ? u < 1 - SPLIT : u >= SPLIT
        if (!f.crossed && u >= (f.out ? 1 - SPLIT : SPLIT)) {
          f.crossed = true
          const [px, py] = at(f.i, SPLIT, f.out)
          burst(px, py, f.out ? 0 : 3)
        }
        for (let j = 7; j >= 0; j--) {
          const v = u - j * 0.014
          if (v < 0) continue
          const [x, y] = pos(v)
          ctx.globalAlpha = j === 0 ? 1 : 0.5 * (1 - j / 8)
          ctx.fillStyle = side ? INDIGO : "#6A6B71"
          ctx.beginPath()
          ctx.arc(x, y, j === 0 ? 3.4 : 2.6 * (1 - j / 10), 0, Math.PI * 2)
          ctx.fill()
        }
        if (side) {
          const [x, y] = pos(u)
          const g = ctx.createRadialGradient(x, y, 0, x, y, 12)
          g.addColorStop(0, "rgba(87,98,234,0.35)")
          g.addColorStop(1, "rgba(87,98,234,0)")
          ctx.globalAlpha = 1
          ctx.fillStyle = g
          ctx.fillRect(x - 12, y - 12, 24, 24)
        }
        return true
      })
      ctx.globalAlpha = 1
      fx.step(dt)
      raf = on || flows.length || fx.alive ? requestAnimationFrame(frame) : 0
    }
    addEventListener("resize", () => (pts = null))
    plan(true)
    new IntersectionObserver(
      ([e]) => {
        on = e.isIntersecting
        if (on && !raf) {
          last = performance.now()
          raf = requestAnimationFrame(frame)
        }
      },
      { threshold: 0.3 },
    ).observe(flowCard)
  }
}

const textNodes = (root, t) => [...root.querySelectorAll("div")].filter((d) => d.childElementCount === 0 && d.textContent.trim() === t)

const howLock = lockShackle($("GP-0")?.querySelector('svg[viewBox="0 0 400 500"]'))
if (howLock) {
  howLock.classList.add("is-open")
  io([howLock.ownerSVGElement], () => setTimeout(() => howLock.classList.remove("is-open"), 500), 0.5)
}

const BARS = [["DF-0", "DE-0"], ["DI-0", "DH-0"], ["DL-0", "DK-0"], ["DO-0", "DN-0"], ["DR-0", "DQ-0"], ["DU-0", "DT-0"], ["DX-0", "DW-0"], ["E0-0", "DZ-0"], ["E3-0", "E2-0"], ["E6-0", "E5-0"]].map(([a, e]) => [$(a), $(e)])
const total = $("D3-0")
const sub = $("D4-0")
const amount = $("CS-0")
const rateText = $("CY-0")
const note = $("133A-1")
const chips = [["130Y-1", 1], ["1310-1", 5], ["1312-1", 10], ["1314-1", 30]].map(([id, years]) => [$(id), years])
if (total && sub && amount && BARS.every(([a, e]) => a && e)) {
  const START = 1000
  let apy = 0.038
  let monthly = 100
  let started = false
  const balance = (m) => {
    const r = Math.expm1(Math.log1p(apy) / 12)
    const g = (1 + r) ** m
    return START * g + (r ? (monthly * (g - 1)) / r : monthly * m)
  }
  const percent = () => (Math.round(apy * 1000) / 10).toFixed(1) + "%"
  const paintNote = () => {
    if (rateText) rateText.textContent = percent()
    if (note) note.textContent = `Example: start with $1,000 and add $${monthly.toLocaleString("en-US")} a month at today's rate of ${percent()} a year. Rates can change and aren't guaranteed.`
  }
  const field = document.createElement("input")
  field.style.cssText = amount.style.cssText
  field.className = "calc-input"
  field.value = String(monthly)
  field.inputMode = "numeric"
  field.setAttribute("aria-label", "Amount to add each month, in dollars")
  amount.replaceWith(field)
  field.parentElement.addEventListener("click", () => field.focus())
  field.addEventListener("input", () => {
    const digits = field.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 6)
    field.value = digits
    monthly = Number(digits) || 0
    paintNote()
    if (started) show()
  })
  fetch("https://ethereum-rpc.publicnode.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: SUSDS, data: "0x03607ceb" }, "latest"] }),
    signal: AbortSignal.timeout(4000),
  })
    .then((r) => r.json())
    .then(({ result }) => {
      const live = Math.expm1(31536000 * Math.log1p(Number(BigInt(result) - 10n ** 27n) / 1e27))
      if (!(live > 0 && live < 0.5)) return
      apy = live
      rateText?.previousElementSibling?.classList.add("is-live")
      paintNote()
      if (started) show()
    })
    .catch(() => {})
  const money = (v) => "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const cents = total.querySelector("span")
  let shown = 0
  let years = 10
  const paint = (v) => {
    const [whole, frac] = money(v).split(".")
    total.firstChild.textContent = whole
    cents.textContent = "." + frac
  }
  const countTo = (to) => {
    const from = shown
    const t0 = performance.now()
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 700)
      shown = from + (to - from) * (1 - (1 - k) ** 3)
      paint(shown)
      if (k < 1) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }
  const show = () => {
    started = true
    const months = years * 12
    const end = balance(months)
    const chart = $("DC-0")
    const H = chart.clientHeight - parseFloat(getComputedStyle(chart).paddingTop) - 24
    BARS.forEach(([add, earn], i) => {
      const m = (months * (i + 1)) / 10
      const put = START + monthly * m
      add.style.height = Math.round((put / end) * H) + "px"
      earn.style.height = Math.max(4, Math.round(((balance(m) - put) / end) * H)) + "px"
    })
    const earned = sub.querySelector("span")
    sub.firstChild.textContent = "in " + years + (years === 1 ? " year, " : " years, ")
    earned.textContent = "+" + money(end - START - monthly * months)
    countTo(end)
    chips.forEach(([chip, y]) => {
      if (!chip) return
      chip.classList.toggle("is-on", y === years)
      chip.setAttribute("aria-pressed", String(y === years))
    })
  }
  BARS.flat().forEach((b, i) => {
    b.classList.add("bar")
    b.style.transitionDelay = Math.floor(i / 2) * 40 + "ms"
    b.style.height = "0px"
  })
  paint(0)
  paintNote()
  chips.forEach(([chip, y]) => {
    if (!chip) return
    chip.classList.add("chip")
    chip.setAttribute("role", "button")
    chip.tabIndex = 0
    const pick = () => { years = y; show() }
    chip.addEventListener("click", pick)
    chip.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick()))
  })
  io([total], show, 0.9)
}

const ANSWERS = {
  "Can zk.money move my money?": null,
  "Who can see my payments?": "Only you and the person you pay. Adding or taking out money is public, like any crypto transfer.",
  "What if I lose my passkey?": "Add a backup passkey in another password manager. Either one opens your wallet, so if you lose one, sign in with the other. If you lose every passkey, zk.money can't recover your account for you.",
  "Do I need crypto to get started?": "No. Creating an account is free. To add money, you need DAI, USDC or USDT.",
  "Which coins can I use?": "DAI, USDC and USDT, from 11 networks including Ethereum, Base and Arbitrum.",
  "Are there limits or fees?": "Payments inside zk.money are free. Adding money and taking it out each have a small flat fee. At launch, each deposit, payment and withdrawal must stay under $5,000.",
  "Where can I use it?": "In your browser or in the desktop app.",
  "Can I pay someone without zk.money?": "Yes. Send them a paylink. They can claim it on zk.money or in another wallet.",
  "How do I receive crypto privately?": "Share your tag or a request link. Every request uses a new address, so no one can link your payments.",
  "Is it open source?": "Yes. Anyone can check the code.",
}
const openItem = $("HY-0")
const faqItems = []
if (openItem) {
  const list = openItem.parentElement
  const answerStyle = $("I4-0") ? $("I4-0").style.cssText : "font-size:16px;line-height:26px;color:#6A6B71"
  const plus = $("I7-0")
  for (const row of [...list.children]) {
    const isOpen = row === openItem
    const header = isOpen ? $("HZ-0") : row
    const q = header.querySelector("div")?.textContent.trim()
    if (!q || !(q in ANSWERS)) continue
    const item = document.createElement("div")
    item.className = "faq-item" + (isOpen ? " open" : "")
    item.style.cssText = "display:flex;flex-direction:column;padding:22px 0;border-bottom:1px solid #E4E4E8"
    list.insertBefore(item, row)
    header.style.padding = "0"
    header.style.border = "0"
    item.appendChild(header)
    const icon = header.querySelector("svg")
    if (isOpen && plus && icon) {
      const p = plus.cloneNode(true)
      p.removeAttribute("id")
      icon.replaceWith(p)
    }
    header.querySelector("svg")?.classList.add("faq-icon")
    const ans = document.createElement("div")
    ans.className = "faq-answer"
    const inner = document.createElement("div")
    const text = document.createElement("div")
    text.style.cssText = answerStyle
    text.style.padding = "14px 40px 4px 0"
    text.textContent = ANSWERS[q] ?? $("I4-0")?.textContent.trim() ?? ""
    inner.appendChild(text)
    ans.appendChild(inner)
    item.appendChild(ans)
    if (isOpen) row.remove()
    item.addEventListener("click", () => item.classList.toggle("open"))
    item.dataset.q = q
    faqItems.push(item)
  }
  scale = fit()
}
function openFaq(q) {
  const item = faqItems.find((i) => i.dataset.q === q)
  if (!item) return
  item.classList.add("open")
  scrollToEl(item)
}
new ResizeObserver(() => (scale = fit())).observe(page)

const chatCol = $("7G-0")
const chatSteps = ["7H-0", "7J-0", "7V-0", "7X-0"].map($)
const payBtn = $("7T-0")
if (chatCol && payBtn && chatSteps.every(Boolean) && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const [theirMsg, request, myMsg, receipt] = chatSteps
  chatCol.classList.add("chat-live")
  chatSteps.forEach((el, i) => el.classList.add("chat-item", i < 2 ? "from-them" : "from-me"))
  const typing = (side) => {
    const t = document.createElement("div")
    t.className = "chat-typing " + side
    t.setAttribute("aria-hidden", "true")
    t.innerHTML = "<i></i><i></i><i></i>"
    chatCol.append(t)
    return t
  }
  const theirTyping = typing("from-them")
  const myTyping = typing("from-me")
  const show = (el, on = true) => el.classList.toggle("is-shown", on)
  let timers = []
  const at = (ms, fn) => timers.push(setTimeout(fn, ms))
  const reset = () => {
    timers.forEach(clearTimeout)
    timers = []
    chatCol.classList.remove("is-clearing")
    chatSteps.forEach((el) => (el.style.transitionDelay = ""))
    ;[...chatSteps, theirTyping, myTyping].forEach((el) => show(el, false))
    payBtn.classList.remove("is-pressed", "is-tapped")
  }
  const run = () => {
    reset()
    theirTyping.style.left = theirMsg.offsetLeft + "px"
    theirTyping.style.top = theirMsg.offsetTop + "px"
    myTyping.style.right = chatCol.clientWidth - myMsg.offsetLeft - myMsg.offsetWidth + "px"
    myTyping.style.top = myMsg.offsetTop + "px"
    at(250, () => show(theirTyping))
    at(1250, () => {
      show(theirTyping, false)
      show(theirMsg)
    })
    at(1850, () => show(request))
    at(2850, () => payBtn.classList.add("is-pressed", "is-tapped"))
    at(3050, () => payBtn.classList.remove("is-pressed"))
    at(3450, () => show(myTyping))
    at(4450, () => {
      show(myTyping, false)
      show(myMsg)
    })
    at(4850, () => show(receipt))
    at(8350, () => {
      chatSteps.forEach((el, i) => (el.style.transitionDelay = i * 90 + "ms"))
      chatCol.classList.add("is-clearing")
    })
    at(9400, run)
  }
  let live = false
  new IntersectionObserver(
    ([e]) => {
      if (e.isIntersecting === live) return
      live = e.isIntersecting
      if (live) run()
      else reset()
    },
    { threshold: 0.35 },
  ).observe(chatCol)
}



const vault = $("b23Q")
if (vault) {
  const P = {
    pass: "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm45.66,85.66-56,56a8,8,0,0,1-11.32,0l-24-24a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35a8,8,0,0,1,11.32,11.32Z",
    fail: "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm37.66,130.34a8,8,0,0,1-11.32,11.32L128,139.31l-26.34,26.35a8,8,0,0,1-11.32-11.32L116.69,128,90.34,101.66a8,8,0,0,1,11.32-11.32L128,116.69l26.34-26.35a8,8,0,0,1,11.32,11.32L139.31,128Z",
    wait: "M236,128a108,108,0,0,1-216,0c0-42.52,24.73-81.34,63-98.9A12,12,0,1,1,93,50.92C63.24,64.57,44,94.83,44,128a84,84,0,0,0,168,0c0-33.17-19.24-63.43-49-77.08a12,12,0,1,1,10-21.82C211.27,46.66,236,85.48,236,128Z",
    stop: "M128,20A108,108,0,1,0,236,128,108.12,108.12,0,0,0,128,20Zm84,108a83.59,83.59,0,0,1-16.81,50.37L77.63,60.81A84,84,0,0,1,212,128ZM44,128A83.59,83.59,0,0,1,60.81,77.63L178.37,195.19A84,84,0,0,1,44,128Z",
  }
  const COLOR = { pass: "#5FB97A", fail: "#FE708B", wait: "#949494" }
  const TEXT = { pass: "Unlocked", fail: "Stays locked", wait: "Checking" }
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const section = $("a1LS")
  const modes = { real: $("b1YR"), forged: $("b1YT") }
  const locks = [
    { ring: section?.querySelector('[layer-name="Ring · Aztec proof"]'), status: $("b240") },
    { ring: section?.querySelector('[layer-name="Ring · Oxide"]'), status: $("b246") },
  ]
  locks.forEach((l) => l.ring?.classList.add("ox-ring"))
  const result = $("b24B")
  const resultIcon = $("b249")
  const resultText = $("b24A")
  const seam = Object.assign(document.createElement("div"), { className: "vault-seam" })
  seam.setAttribute("aria-hidden", "true")
  section?.append(seam)
  result?.setAttribute("role", "status")
  result?.setAttribute("aria-live", "polite")
  const icon = (svg, d, fill) => {
    const p = svg?.querySelector("path")
    if (p) {
      p.setAttribute("d", d)
      p.setAttribute("fill", fill)
    }
  }
  const setLock = (lock, state) => {
    lock.ring?.setAttribute("data-state", state)
    if (lock.ring) lock.ring.style.stroke = COLOR[state]
    const text = lock.status?.querySelector("div")
    if (text) {
      text.textContent = TEXT[state]
      text.style.color = COLOR[state]
    }
    icon(lock.status?.querySelector("svg"), P[state], COLOR[state])
    lock.status?.querySelector("svg")?.classList.toggle("ox-spin", state === "wait" && !still)
  }
  const setResult = (state) => {
    if (!result) return
    result.dataset.state = state
    if (resultText) resultText.textContent = state === "sent" ? "Sent $50.00 to @maya" : state === "blocked" ? "No money moved" : "Checking the payment"
    icon(resultIcon, state === "sent" ? P.pass : state === "blocked" ? P.stop : P.wait, state === "sent" ? COLOR.pass : state === "blocked" ? COLOR.fail : COLOR.wait)
    resultIcon?.classList.toggle("ox-spin", state === "wait" && !still)
    seam.classList.toggle("is-open", state === "sent")
  }
  let timers = []
  const run = (mode) => {
    timers.forEach(clearTimeout)
    timers = []
    for (const [k, b] of Object.entries(modes)) {
      b?.classList.toggle("is-on", k === mode)
      b?.setAttribute("aria-pressed", String(k === mode))
    }
    const end = mode === "real" ? "pass" : "fail"
    const final = mode === "real" ? "sent" : "blocked"
    if (still) {
      setLock(locks[0], "pass")
      setLock(locks[1], end)
      setResult(final)
      return
    }
    locks.forEach((l) => setLock(l, "wait"))
    setResult("wait")
    timers.push(setTimeout(() => setLock(locks[0], "pass"), 700))
    timers.push(setTimeout(() => setLock(locks[1], end), 1500))
    timers.push(setTimeout(() => setResult(final), 1900))
  }
  for (const [k, b] of Object.entries(modes)) {
    if (!b) continue
    b.setAttribute("role", "button")
    b.setAttribute("tabindex", "0")
    b.classList.add("ox-mode")
    b.addEventListener("click", () => run(k))
    b.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return
      e.preventDefault()
      run(k)
    })
  }
  modes.real?.setAttribute("aria-pressed", "true")
  modes.real?.classList.add("is-on")
  if (!still) {
    locks.forEach((l) => setLock(l, "wait"))
    setResult("wait")
  }
  io([vault], () => run("real"), 0.5)
}

const appStage = $("b24H")
const appPhone = $("b25E")
if (appStage && appPhone) {
  const logos = [[$("b25M"), 0], [$("b25N"), 0.18]].filter(([logo]) => logo)
  logos.forEach(([logo], i) => {
    logo.classList.add("app-logo")
    logo.style.animationDelay = -i * 2.6 + "s"
  })
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) logos.forEach(([logo]) => logo.classList.add("is-out"))
  else
    io([appStage], () => {
      const p = appPhone.getBoundingClientRect()
      logos.forEach(([logo, delay]) => {
        const r = logo.getBoundingClientRect()
        const dx = p.left + p.width / 2 - (r.left + r.width / 2)
        const dy = p.top + p.height * 0.3 - (r.top + r.height / 2)
        logo
          .animate(
            [
              { opacity: 0, transform: "translate(" + dx + "px," + dy + "px) scale(.25)" },
              { opacity: 1, offset: 0.25 },
              { opacity: 1, transform: "none" },
            ],
            { duration: 1100, delay: delay * 1000, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" },
          )
          .finished.then(() => logo.classList.add("is-out"))
      })
    }, 0.35)
}

const ivStage = $("b2FX")
const ivIds = ["b2F0", "b2F1", "b2FW", "b2F9", "b2FH", "b2FT", "b2FV"]
if (ivStage && ivIds.every((id) => $(id))) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const [eth, usd, card, pay, get, rate, buy] = ivIds.map($)
  const buyLabel = buy.firstElementChild
  const buyText = buyLabel.textContent
  let price = Number((rate.textContent.match(/\$([\d,.]+)/)?.[1] ?? "").replace(/,/g, "")) || 3400
  let timers = []
  let ticking = 0
  const at = (ms, fn) => timers.push(setTimeout(fn, ms))
  const clearTimers = () => { timers.forEach(clearTimeout); timers = []; cancelAnimationFrame(ticking) }
  const usdText = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const ethFor = (dollars) => (dollars / price).toFixed(4)
  const paintRate = () => (rate.textContent = `1 ETH = ${usdText(price)}`)
  ivStage.classList.add("iv-stage")
  eth.classList.add("iv-glyph", "iv-eth")
  usd.classList.add("iv-glyph", "iv-usd")
  card.classList.add("iv-card")
  buy.classList.add("sl-press", "sl-receive")
  const ok = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  ok.setAttribute("viewBox", "0 0 256 256")
  ok.setAttribute("width", "18")
  ok.setAttribute("height", "18")
  ok.classList.add("sl-ok")
  ok.innerHTML = '<path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" fill="#FFFFFF"/>'
  buy.prepend(ok)
  const setBought = (on) => {
    buyLabel.textContent = on ? `Bought ${ethFor(100)} ETH` : buyText
    buy.classList.toggle("is-done", on)
    ivStage.classList.toggle("is-bought", on)
  }
  const countTo = (value, ms) => {
    const start = performance.now()
    const step = (now) => {
      const k = Math.min(1, (now - start) / ms)
      get.textContent = (value * (1 - (1 - k) ** 3)).toFixed(4)
      if (k < 1) ticking = requestAnimationFrame(step)
    }
    ticking = requestAnimationFrame(step)
  }
  const reset = () => { pay.textContent = "$0"; get.textContent = "0"; setBought(false) }
  const play = () => {
    reset()
    at(350, () => (pay.textContent = "$1"))
    at(550, () => (pay.textContent = "$10"))
    at(750, () => { pay.textContent = "$100"; countTo(100 / price, 700) })
    at(2000, () => { buy.classList.add("is-press"); at(240, () => buy.classList.remove("is-press")) })
    at(2300, () => setBought(true))
    at(4300, () => ivStage.classList.remove("is-bought"))
    at(6600, play)
  }
  fetch("https://ethereum-rpc.publicnode.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419", data: "0xfeaf968c" }, "latest"] }),
    signal: AbortSignal.timeout(4000),
  })
    .then((r) => r.json())
    .then(({ result }) => {
      const live = Number(BigInt("0x" + result.slice(66, 130))) / 1e8
      if (live > 10 && live < 1e6) {
        price = live
        paintRate()
        if (still || !timers.length) get.textContent = ethFor(100)
      }
    })
    .catch(() => {})
  if (!still) {
    reset()
    new IntersectionObserver(([entry]) => {
      ivStage.classList.toggle("iv-on", entry.isIntersecting)
      clearTimers()
      if (entry.isIntersecting) play()
    }, { threshold: 0.35 }).observe(ivStage)
  }
}

const rxStage = $("b282")
const rxUses = $("b2B9")
if (rxStage && rxUses && rxStage.children.length === 3 && rxUses.children.length === 3) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const SVGNS = "http://www.w3.org/2000/svg"
  const CHECK = "M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z"
  const scenes = [...rxStage.children]
  const uses = [...rxUses.children]
  let timers = []
  const at = (ms, fn) => timers.push(setTimeout(fn, ms))
  const clearTimers = () => { timers.forEach(clearTimeout); timers = [] }
  const pop = (el, on) => el && el.classList.toggle("is-in", on)
  const icon = (d, fill, size) => {
    const svg = document.createElementNS(SVGNS, "svg")
    svg.setAttribute("viewBox", "0 0 256 256")
    svg.setAttribute("width", size)
    svg.setAttribute("height", size)
    const path = document.createElementNS(SVGNS, "path")
    path.setAttribute("d", d)
    path.setAttribute("fill", fill)
    svg.append(path)
    return svg
  }
  const float = (host, text, x, y) => {
    if (still) return
    const chip = Object.assign(document.createElement("span"), { className: "rx-plus", textContent: text })
    chip.style.left = x + "px"
    chip.style.top = y + "px"
    host.append(chip)
    chip.animate(
      [{ opacity: 0, transform: "translate(-50%, 6px) scale(.9)" }, { opacity: 1, transform: "translate(-50%, -10px) scale(1)", offset: 0.3 }, { opacity: 0, transform: "translate(-50%, -34px) scale(1)" }],
      { duration: 1300, easing: "cubic-bezier(.2,.7,.2,1)" },
    ).onfinish = () => chip.remove()
  }

  const friends = (() => {
    const scene = scenes[0]
    const qrWrap = $("b27E")
    const pill = $("b27L")
    const url = $("b27I")
    const copy = $("b27K")
    const toasts = [$("b27T"), $("b280")]
    toasts.forEach((t) => t?.classList.add("rx-pop"))
    let scan
    if (qrWrap) {
      scan = Object.assign(document.createElement("span"), { className: "rx-scan" })
      scan.setAttribute("aria-hidden", "true")
      scan.innerHTML = "<i></i><i></i><i></i><i></i><b></b>"
      qrWrap.append(scan)
    }
    let copyBox
    if (copy) {
      copyBox = Object.assign(document.createElement("span"), { className: "rx-copy" })
      copy.replaceWith(copyBox)
      const ok = icon(CHECK, "#3D8753", 16)
      ok.classList.add("rx-copy-ok")
      copyBox.append(copy, ok)
    }
    if (pill && url) {
      const href = "https://" + url.textContent.trim()
      const label = url.textContent
      const a = Object.assign(document.createElement("button"), { type: "button", className: "rx-link" })
      a.setAttribute("aria-label", "Copy " + label.trim())
      pill.replaceWith(a)
      a.append(pill)
      a.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(href) } catch {}
        url.textContent = "Copied"
        copyBox?.classList.add("is-done")
        setTimeout(() => { url.textContent = label; copyBox?.classList.remove("is-done") }, 1600)
      })
    }
    return {
      scene,
      length: 6800,
      reset() {
        toasts.forEach((t) => pop(t, false))
        scan?.classList.remove("is-on")
        pill?.classList.remove("is-press")
        copyBox?.classList.remove("is-done")
      },
      rest() { toasts.forEach((t) => pop(t, true)) },
      play() {
        at(500, () => scan?.classList.add("is-on"))
        at(1700, () => { scan?.classList.remove("is-on"); pop(toasts[0], true) })
        at(3100, () => { pill?.classList.add("is-press"); copyBox?.classList.add("is-done") })
        at(3500, () => pill?.classList.remove("is-press"))
        at(4000, () => pop(toasts[1], true))
        at(5200, () => copyBox?.classList.remove("is-done"))
      },
    }
  })()

  const split = (() => {
    const scene = scenes[1]
    const card = $("b29G")
    const count = $("b287")
    const sum = $("b288")
    const fill = $("b28A")
    const people = $("b29F")
    const rows = people ? [...people.children] : []
    if (rows.length !== 4 || !card || !count || !sum || !fill) return null
    card.classList.add("rx-split")
    fill.classList.add("rx-fill")
    const parts = rows.map((row) => {
      const who = row.children[1]
      row.children[2].classList.add("rx-amt")
      return { row, sub: who.children[1], amount: row.children[2], status: row.children[3] }
    })
    const ring = parts[3].status
    const done = parts[0].status
    const waitText = parts[3].sub.textContent
    const paidText = [parts[0].sub.textContent, parts[1].sub.textContent, parts[2].sub.textContent, parts[1].sub.textContent]
    const startCount = count.textContent
    const startSum = sum.textContent
    parts.slice(1).forEach((p, i) => {
      const box = Object.assign(document.createElement("span"), { className: "rx-status" })
      const r = ring.cloneNode(true)
      const d = done.cloneNode(true)
      r.removeAttribute("id")
      d.removeAttribute("id")
      r.classList.add("rx-ring")
      d.classList.add("rx-done")
      box.append(r, d)
      p.status.replaceWith(box)
      p.status = box
      p.paid = i < 2
    })
    const setPaid = (p, on, i) => {
      p.status.classList.toggle("is-paid", on)
      p.sub.textContent = on ? paidText[i] : waitText
      p.amount.style.color = on ? "#1D1E21" : "#A7A8AC"
    }
    const show = (n) => {
      count.textContent = n === 4 ? "Everyone’s paid" : `${n} of 4 paid`
      count.style.color = n === 4 ? "#3D8753" : ""
      sum.textContent = `$${n * 30} of $120`
      fill.style.width = n * 25 + "%"
    }
    return {
      scene,
      length: 7200,
      reset() {
        parts.slice(1).forEach((p, i) => setPaid(p, false, i + 1))
        show(1)
      },
      rest() {
        parts.slice(1).forEach((p, i) => setPaid(p, p.paid, i + 1))
        count.textContent = startCount
        count.style.color = ""
        sum.textContent = startSum
        fill.style.width = "75%"
      },
      play() {
        ;[1, 2, 3].forEach((k, j) => {
          at(900 + j * 1100, () => {
            setPaid(parts[k], true, k)
            show(k + 1)
            const amt = parts[k].amount
            float(card, "+$30", amt.offsetLeft + amt.offsetWidth / 2, amt.offsetTop - 6)
          })
        })
      },
    }
  })()

  const work = (() => {
    const scene = scenes[2]
    const wallet = $("b29O")
    const card = $("b2A3")
    const status = $("b2A1")
    const toast = $("b2AA")
    if (!wallet || !card || !status || !toast) return null
    toast.classList.add("rx-pop")
    status.classList.add("rx-chip")
    card.classList.add("rx-card")
    const paidText = status.textContent
    const svg = document.createElementNS(SVGNS, "svg")
    svg.setAttribute("class", "rx-route")
    svg.setAttribute("viewBox", "0 0 640 640")
    svg.setAttribute("aria-hidden", "true")
    const route = document.createElementNS(SVGNS, "path")
    const trail = document.createElementNS(SVGNS, "path")
    trail.setAttribute("class", "rx-trail")
    svg.append(route, trail)
    const coin = Object.assign(document.createElement("span"), { className: "rx-coin", textContent: "$" })
    coin.setAttribute("aria-hidden", "true")
    scene.prepend(svg)
    scene.append(coin)
    let len = 0
    const draw = () => {
      const sx = wallet.offsetLeft + wallet.offsetWidth / 2
      const sy = wallet.offsetTop + wallet.offsetHeight + 8
      const ex = card.offsetLeft - 10
      const ey = card.offsetTop + 132
      const d = `M${sx} ${sy} C${sx} ${sy + 120} ${ex - 120} ${ey} ${ex} ${ey}`
      route.setAttribute("d", d)
      trail.setAttribute("d", d)
      len = trail.getTotalLength()
      trail.style.strokeDasharray = `${len} ${len}`
    }
    return {
      scene,
      length: 6800,
      reset() {
        draw()
        pop(toast, false)
        status.textContent = "Not paid yet"
        status.classList.add("is-wait")
        trail.style.transition = "none"
        trail.style.strokeDashoffset = len
        coin.classList.remove("is-on")
      },
      rest() {
        draw()
        pop(toast, true)
        status.textContent = paidText
        status.classList.remove("is-wait")
        trail.style.strokeDashoffset = 0
      },
      play() {
        at(500, () => {
          trail.style.transition = "stroke-dashoffset 1.1s cubic-bezier(.45,0,.2,1)"
          trail.style.strokeDashoffset = 0
          const frames = Array.from({ length: 25 }, (_, i) => {
            const pt = trail.getPointAtLength((len * i) / 24)
            return { transform: `translate(${pt.x}px, ${pt.y}px) translate(-50%, -50%)` }
          })
          coin.classList.add("is-on")
          coin.animate(frames, { duration: 1100, easing: "cubic-bezier(.45,0,.2,1)", fill: "forwards" }).onfinish = () => coin.classList.remove("is-on")
        })
        at(1650, () => {
          status.textContent = paidText
          status.classList.remove("is-wait")
          card.animate([{ transform: "scale(1)" }, { transform: "scale(1.015)" }, { transform: "scale(1)" }], { duration: 420, easing: "ease-out" })
        })
        at(2300, () => pop(toast, true))
      },
    }
  })()

  const parts = [friends, split, work]
  if (parts.every(Boolean)) {
    rxUses.setAttribute("role", "tablist")
    rxUses.setAttribute("aria-label", "Ways to receive money")
    let current = 0
    let auto = !still
    let live = false
    const activate = (i, focus) => {
      current = i
      clearTimers()
      uses.forEach((u, k) => {
        const on = k === i
        u.classList.toggle("is-on", on)
        u.classList.toggle("is-auto", on && auto && live)
        u.setAttribute("aria-selected", on)
        u.tabIndex = on ? 0 : -1
        parts[k].scene.classList.toggle("is-on", on)
        parts[k].scene.setAttribute("aria-hidden", !on)
      })
      if (focus) uses[i].focus()
      const part = parts[i]
      if (still) { part.rest(); return }
      part.reset()
      if (!live) return
      part.play()
      if (auto) at(part.length, () => activate((current + 1) % parts.length))
    }
    uses.forEach((u, i) => {
      const [bar, body] = u.children
      const [head, text] = body.children
      u.classList.add("rx-use")
      bar.classList.add("rx-bar")
      text.classList.add("rx-text")
      body.classList.add("rx-body")
      head.children[0]?.classList.add("rx-tile")
      head.children[1]?.classList.add("rx-title")
      u.style.setProperty("--rx-d", parts[i].length + "ms")
      u.setAttribute("role", "tab")
      const pick = () => { auto = false; activate(i) }
      u.addEventListener("click", pick)
      u.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick() }
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
        if (step) { e.preventDefault(); auto = false; activate((i + step + uses.length) % uses.length, true) }
      })
    })
    scenes.forEach((s) => s.classList.add("rx-scene"))
    rxStage.classList.add("rx-stage")
    activate(0)
    new IntersectionObserver(([entry]) => {
      live = entry.isIntersecting
      if (live) activate(current)
      else { clearTimers(); uses.forEach((u) => u.classList.remove("is-auto")) }
    }, { threshold: 0.35 }).observe(rxStage)
  }
}

const slStage = $("8I-0")
const slSteps = $("b2C3")
const slCard = $("b2DF")
const slStates = ["b2DE", "b2E9", "b2EZ"].map($)
const slIds = ["b2CZ", "b2D0", "b2D7", "b2D9", "b2DM", "b2E5", "b2E4", "b2E7", "b2EM", "b2EU", "b2EX"]
if (slStage && slSteps && slSteps.children.length === 3 && slCard && slStates.every(Boolean) && slIds.every((id) => $(id))) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const [amount, note, pill, share, message, linkMsg, preview, reply, optZk, optEth, receive] = slIds.map($)
  const steps = [...slSteps.children]
  const linkText = pill.querySelector("div")
  const amountText = amount.firstChild
  const noteText = note.textContent
  const linkLabel = linkText.textContent
  const receiveLabel = receive.firstElementChild
  const receiveText = receiveLabel.textContent
  let timers = []
  const at = (ms, fn) => timers.push(setTimeout(fn, ms))
  const clearTimers = () => { timers.forEach(clearTimeout); timers = [] }
  slCard.classList.add("sl-card")
  slStates.forEach((s) => s.classList.add("sl-state"))
  ;[message, linkMsg, reply].forEach((el) => el.classList.add("sl-pop"))
  pill.classList.add("sl-pill")
  ;[share, preview, receive].forEach((el) => el.classList.add("sl-press"))
  receive.classList.add("sl-receive")
  ;[optZk, optEth].forEach((o) => { o.classList.add("sl-opt"); o.lastElementChild.classList.add("sl-radio") })
  const ok = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  ok.setAttribute("viewBox", "0 0 256 256")
  ok.setAttribute("width", "18")
  ok.setAttribute("height", "18")
  ok.classList.add("sl-ok")
  ok.innerHTML = '<path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" fill="#FFFFFF"/>'
  receive.prepend(ok)

  const show = (el, on) => el.classList.toggle("is-in", on)
  const rel = (el) => {
    let x = 0
    let y = 0
    for (let n = el; n && n !== slCard; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop }
    return { x: x + el.offsetWidth / 2, y: y + el.offsetHeight / 2 }
  }
  const tap = (el) => {
    el.classList.add("is-press")
    at(260, () => el.classList.remove("is-press"))
    const { x, y } = rel(el)
    const dot = Object.assign(document.createElement("span"), { className: "sl-tap" })
    dot.setAttribute("aria-hidden", "true")
    dot.style.left = x + "px"
    dot.style.top = y + "px"
    slCard.append(dot)
    dot.animate(
      [{ opacity: 0, transform: "translate(-50%, -50%) scale(.6)" }, { opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.25 }, { opacity: 0, transform: "translate(-50%, -50%) scale(1.5)" }],
      { duration: 650, easing: "ease-out" },
    ).onfinish = () => dot.remove()
  }
  const setAmount = (v) => { if (amountText) amountText.nodeValue = "$" + v }
  const setReceived = (on) => { receiveLabel.textContent = on ? "Received $50.00" : receiveText; receive.classList.toggle("is-done", on) }
  const pick = (on) => optZk.classList.toggle("is-off", !on)
  const showState = (i) => {
    const from = slCard.offsetHeight
    slStates.forEach((s, k) => { s.classList.toggle("is-on", k === i); s.setAttribute("aria-hidden", k !== i) })
    const to = slCard.offsetHeight
    if (!still && from !== to) slCard.animate([{ height: from + "px" }, { height: to + "px" }], { duration: 520, easing: "cubic-bezier(.2,.7,.2,1)" })
  }

  const beats = [
    {
      length: 4400,
      reset() { setAmount("0"); note.textContent = " "; show(pill, false); linkText.textContent = linkLabel },
      play() {
        at(400, () => setAmount("5"))
        at(650, () => setAmount("50"))
        ;[...noteText].forEach((_, i) => at(1000 + i * 32, () => (note.textContent = noteText.slice(0, i + 1))))
        at(1950, () => { linkText.textContent = "Creating your paylink…"; show(pill, true) })
        at(2750, () => { linkText.textContent = linkLabel; pill.classList.add("is-new"); at(700, () => pill.classList.remove("is-new")) })
        at(3500, () => tap(share))
      },
    },
    {
      length: 4000,
      reset() { [message, linkMsg, reply].forEach((el) => show(el, false)) },
      play() {
        at(350, () => show(message, true))
        at(850, () => show(linkMsg, true))
        at(1800, () => show(reply, true))
        at(3000, () => tap(preview))
      },
    },
    {
      length: 5400,
      reset() { pick(false); setReceived(false) },
      play() {
        at(900, () => { tap(optZk); pick(true) })
        at(1900, () => tap(receive))
        at(2200, () => setReceived(true))
      },
    },
  ]

  let current = 0
  let auto = !still
  let live = false
  slSteps.setAttribute("role", "tablist")
  slSteps.setAttribute("aria-label", "How a paylink works")
  const activate = (i, focus) => {
    current = i
    clearTimers()
    steps.forEach((s, k) => {
      s.classList.toggle("is-on", k === i)
      s.classList.toggle("is-done", k < i)
      s.classList.toggle("is-auto", k === i && auto && live)
      s.setAttribute("aria-selected", k === i)
      s.tabIndex = k === i ? 0 : -1
    })
    if (focus) steps[i].focus()
    if (!still) beats[i].reset()
    showState(i)
    if (still || !live) return
    beats[i].play()
    if (auto) at(beats[i].length, () => activate((current + 1) % beats.length))
  }
  steps.forEach((s, i) => {
    const [bar, head, text] = s.children
    s.classList.add("sl-step")
    bar.classList.add("sl-bar")
    head.children[0]?.classList.add("rx-tile")
    head.children[1]?.classList.add("rx-title")
    text.classList.add("sl-text")
    s.style.setProperty("--sl-d", beats[i].length + "ms")
    s.setAttribute("role", "tab")
    const choose = () => { auto = false; activate(i) }
    s.addEventListener("click", choose)
    s.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose() }
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
      if (d) { e.preventDefault(); auto = false; activate((i + d + steps.length) % steps.length, true) }
    })
  })
  if (still) [message, linkMsg, reply, pill].forEach((el) => show(el, true))
  activate(0)
  new IntersectionObserver(([entry]) => {
    live = entry.isIntersecting
    if (live) activate(current)
    else { clearTimers(); steps.forEach((s) => s.classList.remove("is-auto")) }
  }, { threshold: 0.35 }).observe(slStage)
}

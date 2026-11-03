// Browser side of the film. film.mjs injects window.FILM (spec, resolved clips,
// frame indexes, mapped events, coins) and calls window.render(t) per frame.
// Everything is laid out from t alone — no wall clock, no accumulated state.
;(() => {
  const F = window.FILM
  const S = F.spec
  const W = S.width
  const H = S.height
  const PW = 390
  const PH = 844
  const PAD = 12
  const $ = (id) => document.getElementById(id)
  const seg = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)))
  const eoc = (x) => 1 - (1 - x) ** 3
  const eob = (x) => 1 + 2.70158 * (x - 1) ** 3 + 1.70158 * (x - 1) ** 2
  const smooth = (x) => x * x * (3 - 2 * x)
  const mix = (a, b, p) => a + (b - a) * p
  const simCoin = new Function("return (" + F.sim + ")")()

  // ---- wallet frames ------------------------------------------------------
  const cache = new Map()
  const loadFrame = (side, file) => {
    const key = `${side}/${file}`
    if (cache.has(key)) return cache.get(key)
    const p = new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error(`frame ${key}`))
      img.src = F.frameBase[side] + file
    })
    cache.set(key, p)
    if (cache.size > 40) cache.delete(cache.keys().next().value)
    return p
  }
  const frameFor = (side, cap) => {
    const frames = F.frames[side]
    let lo = 0
    let hi = frames.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (frames[mid].at <= cap) lo = mid
      else hi = mid - 1
    }
    return frames[lo].file
  }
  // Capture time shown by `side` at film time t, plus the active clip.
  const capAt = (side, t) => {
    const clips = F.clips[side]
    let last = null
    for (const c of clips) {
      if (t < c.t0) break
      last = c
      if (t < c.t0 + c.dur) {
        const p = c.to === c.from ? 0 : (t - c.t0) / c.dur
        return { cap: c.from + (c.to - c.from) * p, clip: c }
      }
    }
    if (last) return { cap: last.to, clip: null }
    return { cap: clips[0].from, clip: null }
  }
  // The recipient's phone plays two takes: the visitor capture (opening the link with
  // no account) fills the signup window, the wallet capture takes the claim after.
  const vClips = F.clips.visitor
  const vStart = vClips?.[0]?.t0 ?? Infinity
  const vEnd = vClips ? vClips[vClips.length - 1].t0 + vClips[vClips.length - 1].dur : -1
  const inVisitor = (t) => t >= vStart && t < vEnd
  const drawWallet = async (side, t, src = side) => {
    const { cap, clip } = capAt(src, t)
    const img = await loadFrame(src, frameFor(src, cap))
    const cv = $(`cv-${side}`)
    cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height)
    $(`badge-${side}`).style.opacity = clip?.badge ? 1 : 0
    // Tap rings on the real click positions.
    const ring = $(`ring-${side}`)
    let shown = false
    for (const e of F.taps[src]) {
      const p = t - e.film
      if (p >= 0 && p < 0.55) {
        const k = p / 0.55
        ring.style.opacity = 1 - k
        ring.style.transform = `translate(${e.x - 30}px,${e.y - 30}px) scale(${0.35 + 1.25 * eoc(k)})`
        shown = true
      }
    }
    if (!shown) ring.style.opacity = 0
  }

  // ---- layout ---------------------------------------------------------------
  const POS = {
    intro: { recipient: { cx: 1400, s: 0.86, o: 0 }, sender: { cx: 2300, s: 0.92, o: 0 } },
    solo: { recipient: { cx: 1400, s: 0.92, o: 1 }, sender: { cx: 2300, s: 0.92, o: 0 } },
    duo: { recipient: { cx: 330, s: 0.92, o: 1 }, sender: { cx: 1590, s: 0.92, o: 1 } },
    none: { recipient: { cx: 330, s: 0.8, o: 0 }, sender: { cx: 1590, s: 0.8, o: 0 } },
  }
  const CY = 560
  const modeAt = (t) => {
    let cur = S.layout[0]
    let prev = null
    for (const l of S.layout) if (t >= l.at) (prev = cur), (cur = l)
    const p = prev && prev !== cur ? smooth(seg(t, cur.at, cur.at + 0.7)) : 1
    return { a: prev && prev !== cur ? prev.mode : cur.mode, b: cur.mode, p }
  }
  const focusAt = (t) => {
    let cur = S.focus[0]
    let prev = null
    for (const f of S.focus) if (t >= f.at) (prev = cur), (cur = f)
    const p = prev && prev !== cur ? smooth(seg(t, cur.at, cur.at + 0.5)) : 1
    return {
      recipient: prev && prev !== cur ? mix(prev.recipient, cur.recipient, p) : cur.recipient,
      sender: prev && prev !== cur ? mix(prev.sender, cur.sender, p) : cur.sender,
    }
  }
  const placePhones = (t) => {
    const m = modeAt(t)
    const f = focusAt(t)
    for (const side of ["recipient", "sender"]) {
      const a = POS[m.a][side]
      const b = POS[m.b][side]
      let cx = mix(a.cx, b.cx, m.p)
      let s = mix(a.s, b.s, m.p)
      let o = mix(a.o, b.o, m.p)
      if (side === "sender" && t < S.sender.enter) o = 0
      if (side === "sender" && m.b === "duo" && m.a === "duo") {
        // Sender's phone slides in from the right edge when she picks up her phone.
        const p = smooth(seg(t, S.sender.enter, S.sender.enter + 0.75))
        cx = mix(2300, POS.duo.sender.cx, p)
        o = p
      }
      const focus = f[side]
      s *= mix(0.9, 1, focus)
      o *= mix(0.42, 1, focus)
      const el = $(`ph-${side}`)
      const fw = PW + 2 * PAD
      const fh = PH + 2 * PAD
      el.style.transform = `translate(${cx - (fw * s) / 2}px,${CY - (fh * s) / 2}px) scale(${s})`
      el.style.opacity = o
      const lb = $(`lb-${side}`)
      lb.style.transform = `translate(${cx - 70}px,${CY - (fh * s) / 2 - 46}px)`
      lb.style.opacity = o * (m.b === "none" ? 0 : 1)
    }
    return m
  }

  // ---- chat ----------------------------------------------------------------
  const rows = [] // { el, kind: "msg"|"typing", at, until, bub }
  const buildChat = () => {
    const list = $("msgs")
    for (const m of S.chat.messages) {
      if (m.from === "sender" && m.typing > 0) {
        const el = document.createElement("div")
        el.className = "row left typing"
        el.innerHTML = `<div class="bub"><i class="dot"></i><i class="dot"></i><i class="dot"></i></div>`
        list.appendChild(el)
        rows.push({ el, kind: "typing", at: m.at - m.typing, until: m.at, bub: el.firstChild })
      }
      const el = document.createElement("div")
      el.className = `row ${m.from === "recipient" ? "right" : "left"}`
      if (m.card) {
        el.innerHTML = `<div class="bub cardb"><div class="card">
          <div class="top"><span class="tile mini"><b>zk.</b><b>money</b></span><span>zk.money · Paylink</span></div>
          <div class="amt">${S.card.amount}</div>
          <div class="note">${S.card.note}</div>
          <div class="btn" id="cardBtn">Open link<span class="ring" id="ring-card"></span></div>
        </div></div>`
      } else {
        el.innerHTML = `<div class="bub">${m.text}</div>`
      }
      list.appendChild(el)
      rows.push({ el, kind: "msg", at: m.at, until: Infinity, bub: el.firstChild })
    }
  }
  const events = () => rows.map((r) => r.at).sort((a, b) => a - b)
  const measureScroll = (t, excludeAfter) => {
    for (const r of rows) {
      const on = r.at <= t && t < r.until && r.at < excludeAfter
      r.el.style.display = on ? "flex" : "none"
    }
    const list = $("msgs")
    const over = list.offsetHeight - $("chatBody").offsetHeight
    return Math.max(0, over)
  }
  const renderChat = (t) => {
    const ev = events()
    let last = -Infinity
    for (const e of ev) if (e <= t) last = e
    const s0 = measureScroll(t, last)
    const s1 = measureScroll(t, Infinity)
    const k = eoc(seg(t, last, last + 0.45))
    $("msgs").style.transform = `translateY(${-mix(s0, s1, k)}px)`
    for (const r of rows) {
      if (r.el.style.display === "none") continue
      if (r.kind === "typing") {
        const dots = r.bub.children
        for (let i = 0; i < 3; i++) {
          const ph = (t * 5 - i * 0.9) % 3
          const up = ph >= 0 && ph < 1 ? Math.sin(ph * Math.PI) : 0
          dots[i].style.transform = `translateY(${-4 * up}px)`
          dots[i].style.opacity = 0.45 + 0.55 * up
        }
        const p = seg(t, r.at, r.at + 0.3)
        r.bub.style.opacity = p
        r.bub.style.transform = `scale(${0.7 + 0.3 * eob(p)})`
      } else {
        const p = seg(t, r.at, r.at + 0.42)
        r.bub.style.opacity = Math.min(1, p * 3)
        r.bub.style.transform = `translateY(${(1 - eoc(p)) * 14}px) scale(${0.72 + 0.28 * eob(p)})`
      }
    }
    // The tap on the paylink card.
    const ring = $("ring-card")
    if (ring) {
      const p = t - S.chat.tapCard
      if (p >= 0 && p < 0.55) {
        const k = p / 0.55
        ring.style.opacity = 1 - k
        ring.style.transform = `translate(-50%,-50%) scale(${0.35 + 1.25 * eoc(k)})`
      } else ring.style.opacity = 0
    }
  }

  // ---- copy cards ------------------------------------------------------------
  const cardEls = []
  const buildCards = () => {
    const host = $("cards")
    for (const c of S.cards) {
      const el = document.createElement("div")
      el.className = "copy"
      el.innerHTML =
        `<div class="kicker">${c.kicker}</div>` +
        c.h1.map((l) => `<div class="h1"><span>${l}</span></div>`).join("") +
        `<div class="sub">${c.sub}</div>`
      host.appendChild(el)
      cardEls.push({ el, c })
    }
  }
  const renderCards = (t, mode) => {
    for (const { el, c } of cardEls) {
      const on = t >= c.at - 0.05 && t < c.until + 0.05
      el.style.display = on ? "block" : "none"
      if (!on) continue
      const solo = mode.b === "solo" || (mode.b === "duo" && mode.a === "solo" && mode.p < 0.5)
      el.classList.toggle("left", solo)
      const pin = eoc(seg(t, c.at, c.at + 0.55))
      const pout = seg(t, c.until - 0.3, c.until)
      el.style.opacity = pin * (1 - pout)
      el.style.transform = `translateY(${(1 - pin) * 26 - pout * 18}px)`
      const lines = el.querySelectorAll(".h1 span")
      lines.forEach((sp, i) => {
        const q = eoc(seg(t, c.at + 0.08 + i * 0.1, c.at + 0.6 + i * 0.1))
        sp.style.transform = `translateY(${(1 - q) * 110}%)`
      })
    }
  }

  // ---- scenes: title, chain, outro, coins -----------------------------------
  const renderTitle = (t) => {
    const el = $("title")
    const pin = eoc(seg(t, 0.15, 0.85))
    const pout = seg(t, 2.55, 3.0)
    el.style.opacity = pin * (1 - pout)
    el.style.transform = `translateY(${(1 - pin) * 30 - pout * 30}px) scale(${1 + pout * 0.04})`
    el.style.display = t < 3.1 ? "flex" : "none"
    const q = eoc(seg(t, 0.55, 1.15))
    $("titleSub").style.opacity = q
    $("titleSub").style.transform = `translateY(${(1 - q) * 14}px)`
  }
  const renderChain = (t) => {
    const c = S.chain
    const el = $("chain")
    const on = t >= c.at - 0.05 && t < c.until + 0.05
    el.style.display = on ? "flex" : "none"
    if (!on) return
    const pin = eoc(seg(t, c.at, c.at + 0.6))
    const pout = seg(t, c.until - 0.35, c.until)
    el.style.opacity = pin * (1 - pout)
    el.style.transform = `translateY(${(1 - pin) * 26}px)`
    const rowsEl = el.querySelectorAll(".crow")
    rowsEl.forEach((r, i) => {
      const q = eoc(seg(t, c.at + 0.6 + i * 0.5, c.at + 1.1 + i * 0.5))
      r.style.opacity = q
      r.style.transform = `translateY(${(1 - q) * 18}px)`
      const v = r.querySelector(".val")
      const shown = Math.round(6 * seg(t, c.at + 0.75 + i * 0.5, c.at + 1.5 + i * 0.5))
      v.textContent = "•".repeat(shown) || " "
    })
    const q2 = eoc(seg(t, c.at + 2.3, c.at + 2.9))
    $("chainSub").style.opacity = q2
    $("chainFine").style.opacity = q2 * 0.9
    const dot = $("chainDot")
    const x = (((t - c.at) * 0.35) % 1) * 100
    dot.style.left = `${x}%`
  }
  const renderOutro = (t) => {
    const o = S.outro
    const el = $("outro")
    const on = t >= o.at - 0.05
    el.style.display = on ? "flex" : "none"
    if (!on) return
    const pin = eoc(seg(t, o.at, o.at + 0.7))
    el.style.opacity = pin
    el.style.transform = `translateY(${(1 - pin) * 26}px)`
    const q = eoc(seg(t, o.at + 0.5, o.at + 1.1))
    $("outroSub").style.opacity = q
    $("outroSub").style.transform = `translateY(${(1 - q) * 14}px)`
    const r = eob(seg(t, o.at + 0.9, o.at + 1.45))
    $("cta").style.opacity = Math.min(1, r)
    $("cta").style.transform = `scale(${0.85 + 0.15 * r})`
    const fade = seg(t, S.duration - 0.6, S.duration)
    $("stage").style.opacity = 1 - fade
  }
  const renderCoins = (t) => {
    F.coins.forEach((p, i) => {
      const st = simCoin(p, t)
      const el = $(`coin${i}`)
      if (!st.on) {
        el.style.opacity = 0
        return
      }
      const fade = 1 - seg(t, S.chat.walletUntil + 0.5, S.chat.walletUntil + 1.2)
      el.style.opacity = fade
      el.style.transform = `translate(${st.cx - p.size / 2}px,${st.cy - p.size / 2}px) rotate(${st.rot}deg) scaleX(${p.flip ? -1 : 1})`
    })
  }

  // ---- chrome -----------------------------------------------------------------
  const renderChrome = (t) => {
    $("prog").style.width = `${(t / S.duration) * 100}%`
    $("ga").style.transform = `translate(${Math.sin(t * 0.33) * 40}px,${Math.cos(t * 0.27) * 28}px)`
    $("gb").style.transform = `translate(${Math.cos(t * 0.29) * -46}px,${Math.sin(t * 0.31) * 30}px)`
    const chromeOn = t > 2.9 ? 1 : 0
    $("brand").style.opacity = chromeOn
    $("pill").style.opacity = chromeOn
  }

  // ---- render ----------------------------------------------------------------
  window.render = async (t) => {
    renderChrome(t)
    renderTitle(t)
    const mode = placePhones(t)
    renderCards(t, mode)
    renderChat(t)
    // Kid phone: chat until the tap, wallet during the claim, chat again after.
    const wk = seg(t, S.chat.walletFrom, S.chat.walletFrom + 0.15) - seg(t, S.chat.walletUntil, S.chat.walletUntil + 0.4)
    $("chat").style.opacity = 1 - wk
    $("wallet-recipient").style.opacity = wk
    const jobs = []
    if (wk > 0) jobs.push(drawWallet("recipient", t, inVisitor(t) ? "visitor" : "recipient"))
    else $("ring-recipient").style.opacity = 0
    if (t >= S.sender.enter - 0.2) jobs.push(drawWallet("sender", t))
    await Promise.all(jobs)
    renderCoins(t)
    renderChain(t)
    renderOutro(t)
  }

  buildChat()
  buildCards()
  window.ready = Promise.all([
    document.fonts.load("700 80px Sen"),
    document.fonts.load("400 20px Sen"),
    loadFrame("sender", F.frames.sender[0].file),
    loadFrame("recipient", F.frames.recipient[0].file),
    ...[...document.images].map((i) => i.decode().catch(() => {})),
  ])
})()

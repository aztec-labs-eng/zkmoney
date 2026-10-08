import { mkdir, readFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"

const KIT_LIB = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(KIT_LIB, "../../..")
export const COIN = path.join(REPO, "tutorials/im-back/coin.png")
const PILE = path.join(REPO, "packages/launch-campaign-web/src/assets/coins-ring.webp")

const mulberry32 = (seed) => () => {
  seed |= 0
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** Seeded coin params — deterministic, so page layout and clink times agree. */
export function makeCoins({
  seed = 29,
  count = 10,
  w = 1920,
  h = 1080,
  t0 = 0,
  step = 0.17,
  jitter = 0.14,
  sizeMin = 72,
  sizeSpan = 88,
  floor = null,
  floorJit = 50,
} = {}) {
  const rnd = mulberry32(seed)
  const fl = floor ?? h - 45
  return [...Array(count)].map((_, i) => ({
    flip: rnd() > 0.5,
    x: 60 + rnd() * (w - 160),
    size: sizeMin + rnd() * sizeSpan,
    t0: t0 + i * step + rnd() * jitter,
    vx: (rnd() - 0.5) * 90,
    spin: (rnd() - 0.5) * 160,
    tilt: (rnd() - 0.5) * 30,
    floor: fl + rnd() * floorJit,
  }))
}

/** Per-coin state at time t — gravity fall, two bounces, settle to tilt. */
export function simCoin(p, t) {
  if (t < p.t0) return { on: false }
  const G = 8400
  const step = 1 / 240
  let cy = -p.size
  let cx = p.x
  let vy = 0
  let vx = p.vx
  let rot = 0
  let rotAtSettle = 0
  let settled = -1
  let firstImpact = -1
  for (let s = p.t0; s < t; s += step) {
    if (settled < 0) {
      vy += G * step
      cy += vy * step
      cx += vx * step
      rot += p.spin * step
      if (cy >= p.floor) {
        cy = p.floor
        if (firstImpact < 0) firstImpact = s
        if (Math.abs(vy) > 380) {
          vy = -vy * 0.42
          vx *= 0.6
        } else {
          vy = 0
          settled = s
          rotAtSettle = rot
        }
      }
    } else {
      const k = Math.min(1, (s - settled) / 0.4)
      rot = rotAtSettle + (p.tilt - rotAtSettle) * (1 - (1 - k) ** 2)
      cy = p.floor
    }
  }
  return { on: true, cx, cy, rot, firstImpact }
}

/** First-impact time of each coin — feed to the audio layer as clinks. */
export function firstImpacts(coins, dur) {
  return coins.map((c) => simCoin(c, dur + 1).firstImpact).filter((x) => x > 0)
}

/**
 * Renders a transparent coin-rain layer as a PNG sequence (one frame per
 * output frame) for overlaying on a card segment. Includes the $-coin pile
 * springing up bottom-right at `pileT` when `pile` is set. Deterministic:
 * every frame is laid out from t alone.
 */
export async function renderCoinLayer(
  dir,
  { w, h, dur, fps = 60, coins, pile = true, pileT = 1.8, browser },
) {
  await mkdir(dir, { recursive: true })
  const coinB64 = (await readFile(COIN)).toString("base64")
  const pileB64 = pile ? (await readFile(PILE)).toString("base64") : null
  const portrait = h > w
  const pileCss = portrait
    ? `right:-${w * 0.05}px; bottom:-${w * 0.2}px; width:${w * 0.46}px;`
    : `right:-${w * 0.026}px; bottom:-${w * 0.14}px; width:${w * 0.28}px;`

  const html = `<style>
* { margin:0; box-sizing:border-box; }
body { width:${w}px; height:${h}px; overflow:hidden; position:relative; }
.coin { position:absolute; will-change:transform,opacity; filter:drop-shadow(0 ${Math.round(h * 0.017)}px ${Math.round(h * 0.02)}px rgba(0,0,0,.45)); }
#pile { position:absolute; ${pileCss} transform:rotate(-5deg); will-change:transform,opacity; filter:drop-shadow(0 -12px 40px rgba(160,0,255,.25)); }
</style>
${coins.map((c, i) => `<img class="coin" id="coin${i}" src="data:image/png;base64,${coinB64}" style="width:${c.size}px">`).join("\n")}
${pileB64 ? `<img id="pile" src="data:image/webp;base64,${pileB64}">` : ""}`

  const pageJs = `(${((C) => {
    const simCoin = new Function("return (" + C.sim + ")")()
    const seg = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)))
    const eob = (x) => 1 + 2.70158 * (x - 1) ** 3 + 1.70158 * (x - 1) ** 2
    const $ = (id) => document.getElementById(id)
    return (t) => {
      C.coins.forEach((p, i) => {
        const st = simCoin(p, t)
        const el = $(`coin${i}`)
        if (!st.on) {
          el.style.opacity = 0
          return
        }
        el.style.opacity = 1
        el.style.transform =
          `translate(${st.cx - p.size / 2}px,${st.cy - p.size / 2}px) rotate(${st.rot}deg) scaleX(${p.flip ? -1 : 1})`
      })
      const pile = $("pile")
      if (pile) {
        const pp = seg(t, C.pileT, C.pileT + 0.6)
        const e = eob(pp)
        pile.style.opacity = pp
        pile.style.transform = `rotate(-5deg) translateY(${(1 - e) * 340}px) scale(${0.7 + 0.3 * e})`
      }
    }
  }).toString()})(${JSON.stringify({ coins, pileT, sim: simCoin.toString() })})`

  const { loadChromium } = await import(
    pathToFileURL(path.join(REPO, "packages/web-wallet/scripts/ui-capture/capture-support.mjs"))
  )
  const own = !browser
  if (own) browser = await loadChromium(REPO).launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })
    await page.setContent(html)
    const n = Math.ceil(dur * fps)
    for (let i = 0; i <= n; i++) {
      await page.evaluate(`${pageJs}(${((i / fps).toFixed(4))})`)
      await page.screenshot({
        path: path.join(dir, `f${String(i).padStart(5, "0")}.png`),
        omitBackground: true,
      })
    }
  } finally {
    if (own) await browser.close()
  }
  return dir
}

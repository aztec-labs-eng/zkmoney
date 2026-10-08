// Renders a kinetic-type "I'm back." clip — a gradient ball drops in and
// becomes the period. Deterministic: every frame is laid out from t alone.
// Usage: node im-back.mjs
import { mkdir, readFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { ffmpeg, h264Args, ffprobe, requireVideoTools } from "../_kit/lib/ffmpeg.mjs"
import { synthSting } from "../_kit/lib/sting.mjs"
import { simCoin, makeCoins } from "../_kit/lib/coins.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, "../..")
const SEN = path.join(REPO, "packages/web-wallet/public/fonts/Sen-VariableFont.ttf")
const COIN = path.join(HERE, "coin.png") // single $ coin, white bg keyed out
const PILE = path.join(REPO, "packages/launch-campaign-web/src/assets/coins-ring.webp")
const W = 1920
const H = 1080
const FPS = 60
const DUR = 9.2
const FRAMES = path.join(HERE, ".frames")

// Coin rain — seeded params shared with the kit; the page and the audio
// clink times come from one source of truth.
const COINS = makeCoins({ seed: 29, w: W, h: H, t0: 3.9 })

const HTML = ({ fontB64, coin, pile, coins }) => `<style>
@font-face { font-family:"Sen"; src:url(data:font/ttf;base64,${fontB64}) format("truetype"); font-weight:100 900; }
* { margin:0; box-sizing:border-box; }
body { width:${W}px; height:${H}px; overflow:hidden; background:#070707; font-family:"Sen"; position:relative; }
.glow { position:absolute; border-radius:50%; filter:blur(150px); will-change:transform,opacity; }
#ga { width:900px; height:900px; left:-220px; bottom:-320px; background:radial-gradient(circle,#A000FF5c,transparent 70%); }
#gb { width:1000px; height:1000px; right:-260px; top:-380px; background:radial-gradient(circle,#0099FF4d,transparent 70%); }
#gc { width:640px; height:640px; left:50%; top:58%; margin:-320px 0 0 -320px; background:radial-gradient(circle,#7B3FFF26,transparent 70%); }
#vig { position:absolute; inset:0; background:radial-gradient(ellipse at center,transparent 55%,rgba(0,0,0,.55)); }
.coin { position:absolute; will-change:transform,opacity; filter:drop-shadow(0 18px 22px rgba(0,0,0,.45)); }
#pile { position:absolute; right:-50px; bottom:-270px; width:540px; transform:rotate(-5deg); will-change:transform,opacity; filter:drop-shadow(0 -12px 40px rgba(160,0,255,.25)); }
#stage { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; }
#phrase { display:flex; align-items:baseline; gap:26px; font-size:172px; font-weight:800; color:#FDFDFD; letter-spacing:-4px; }
.w { display:inline-block; will-change:transform,opacity,filter; }
#ball { width:54px; height:54px; border-radius:50%; background:linear-gradient(135deg,#A000FF,#0099FF); box-shadow:0 0 46px #A000FF73; will-change:transform; }
.p { position:absolute; width:11px; height:11px; border-radius:50%; }
#p0 { background:#A000FF; } #p1 { background:#0099FF; }
#bar { height:10px; width:660px; margin-top:40px; border-radius:5px; background:linear-gradient(100deg,#A000FF,#0099FF); transform-origin:left; }
#mark { margin-top:66px; font-size:46px; font-weight:700; color:#FDFDFD; letter-spacing:-1.2px; }
#tag { margin-top:14px; font-size:26px; font-weight:400; color:#BFC2D7; }
</style>
<div id="ga" class="glow"></div><div id="gb" class="glow"></div><div id="gc" class="glow"></div>
${coins
  .map(
    (c, i) =>
      `<img class="coin" id="coin${i}" src="data:image/png;base64,${coin}" style="width:${c.size}px">`,
  )
  .join("\n")}
<img id="pile" src="data:image/webp;base64,${pile}">
<div id="vig"></div>
<div id="stage">
  <div id="phrase"><span class="w" id="w1">I&rsquo;m</span><span class="w" id="w2">back</span><span id="ball"></span></div>
  <div class="p" id="p0"></div><div class="p" id="p1"></div>
  <div id="bar"></div>
  <div id="mark">zk.money</div>
  <div id="tag">Private payments on Ethereum</div>
</div>`

// Timeline constants — shared with the page JS (times in seconds).
const TL = { w1: 0.55, w2: 1.1, drop: 1.8, bar: 2.65, lift: 3.35, mark: 3.7, tag: 4.3, pile: 5.9, out: 8.7 }

const PAGE_JS = `(${((TL) => {
  const seg = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)))
  const eoc = (x) => 1 - (1 - x) ** 3
  const eob = (x) => 1 + 2.70158 * (x - 1) ** 3 + 1.70158 * (x - 1) ** 2
  const $ = (id) => document.getElementById(id)

  let slotX = 0
  let slotY = 0 // ball's resting center in stage coords, measured at init
  return (t) => {
    if (!window.__sim) {
      window.__coins = TL.coins
      window.__sim = new Function("return (" + TL.sim + ")")()
    }
    for (let i = 0; i < window.__coins.length; i++) {
      const p = window.__coins[i]
      const st = window.__sim(p, t)
      const el = $(`coin${i}`)
      if (!st.on) {
        el.style.opacity = 0
        continue
      }
      el.style.opacity = 1
      el.style.transform =
        `translate(${st.cx - p.size / 2}px,${st.cy - p.size / 2}px) rotate(${st.rot}deg) scaleX(${p.flip ? -1 : 1})`
    }
    const pp = seg(t, TL.pile, TL.pile + 0.6)
    const epp = eob(pp)
    $("pile").style.opacity = pp
    $("pile").style.transform = `rotate(-5deg) translateY(${(1 - epp) * 340}px) scale(${0.7 + 0.3 * epp})`
    const ball = $("ball")
    if (!slotX) {
      const s = $("stage").getBoundingClientRect()
      const r = ball.getBoundingClientRect()
      slotX = r.left - s.left + r.width / 2
      slotY = r.top - s.top + r.height / 2
    }
    const pop = (el, t0) => {
      const p = seg(t, t0, t0 + 0.45)
      el.style.opacity = p
      el.style.transform =
        `translateY(${(1 - p) * 46}px) scale(${0.6 + 0.4 * eob(p)}) rotate(${(1 - p) * -3}deg)`
      el.style.filter = `blur(${(1 - p) * 10}px)`
    }
    pop($("w1"), TL.w1)
    pop($("w2"), TL.w2)

    // The ball IS the period — drops in, bounces twice, squashes on impact.
    const D = 820
    const G = 11500
    let y = -D
    let v = 0
    let firstImpact = -1
    let lastImpact = -1
    if (t >= TL.drop) {
      const step = 1 / 480
      for (let s = 0; s < t - TL.drop; s += step) {
        v += G * step
        y += v * step
        if (y >= 0) {
          y = 0
          if (v > 320) {
            v = -v * 0.38
            lastImpact = TL.drop + s
            if (firstImpact < 0) firstImpact = lastImpact
          } else v = 0
        }
      }
    }
    ball.style.opacity = t >= TL.drop ? 1 : 0
    const sinceImpact = lastImpact > 0 ? t - lastImpact : 9
    const squash = sinceImpact < 0.13 ? 1 - 0.32 * Math.sin((Math.PI * sinceImpact) / 0.13) : 1
    ball.style.transform = `translateY(${y}px) scaleY(${squash})`

    // Two particles burst on the first bounce.
    for (const [i, dir] of [
      [0, -1],
      [1, 1],
    ]) {
      const el = $(`p${i}`)
      const pt = firstImpact > 0 ? seg(t, firstImpact, firstImpact + 0.55) : 0
      const px = slotX + dir * 90 * pt
      const py = slotY - (120 * pt - 200 * pt * pt)
      el.style.opacity = pt > 0 ? 1 - pt : 0
      el.style.transform = `translate(${px - 5}px,${py - 5}px) scale(${1 - pt * 0.5})`
    }

    $("bar").style.transform = `scaleX(${eoc(seg(t, TL.bar, TL.bar + 0.4))})`
    $("bar").style.opacity = seg(t, TL.bar, TL.bar + 0.2)

    const lift = -48 * eoc(seg(t, TL.lift, TL.lift + 0.55)) + (t > 4 ? Math.sin((t - 4) * 1.5) * 4 : 0)
    $("phrase").style.transform = `translateY(${lift}px)`

    const mp = eoc(seg(t, TL.mark, TL.mark + 0.5))
    $("mark").style.opacity = mp
    $("mark").style.transform = `translateY(${(1 - mp) * 26}px)`
    const tp = eoc(seg(t, TL.tag, TL.tag + 0.5))
    $("tag").style.opacity = tp
    $("tag").style.transform = `translateY(${(1 - tp) * 18}px)`
    $("tag").style.letterSpacing = `${8 - 6 * tp}px`

    // Ambient drift + breathing, then a soft fade.
    $("ga").style.transform = `translate(${Math.sin(t * 0.4) * 38}px,${Math.cos(t * 0.33) * 26}px)`
    $("gb").style.transform = `translate(${Math.cos(t * 0.3) * -44}px,${Math.sin(t * 0.37) * 30}px)`
    $("gc").style.opacity = 0.55 + 0.3 * Math.sin(t * 0.9)
    $("stage").style.opacity = 1 - seg(t, TL.out, TL.out + 0.5)
  }
}).toString()})(${JSON.stringify({ ...TL, coins: COINS, sim: simCoin.toString() })})`

async function main() {
  await requireVideoTools()
  await mkdir(FRAMES, { recursive: true })
  const fontB64 = (await readFile(SEN)).toString("base64")
  const [coin, pile] = await Promise.all(
    [COIN, PILE].map(async (f) => (await readFile(f)).toString("base64")),
  )
  const clinkTimes = COINS.map((c) => simCoin(c, DUR + 1).firstImpact).filter((x) => x > 0)

  const { loadChromium } = await import(
    pathToFileURL(
      path.join(REPO, "packages/web-wallet/scripts/ui-capture/capture-support.mjs"),
    )
  )
  const browser = await loadChromium(REPO).launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 })
    await page.setContent(HTML({ fontB64, coin, pile, coins: COINS }))
    await page.evaluate(() => document.fonts.ready)
    const n = Math.round(DUR * FPS)
    for (let i = 0; i <= n; i++) {
      await page.evaluate(`${PAGE_JS}(${((i / FPS).toFixed(4))})`)
      await page.screenshot({ path: path.join(FRAMES, `f${String(i).padStart(5, "0")}.png`) })
      if (i % 120 === 0) console.log(`frame ${i}/${n}`)
    }
  } finally {
    await browser.close()
  }

  const silent = path.join(FRAMES, "silent.mp4")
  await ffmpeg([
    "-framerate", String(FPS), "-i", path.join(FRAMES, "f%05d.png"),
    ...h264Args({ bitrate: "20M" }),
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", silent,
  ])

  const mix = path.join(FRAMES, "mix.wav")
  await synthSting({
    duration: DUR,
    out: mix,
    pops: [TL.w1, TL.w2, TL.mark, TL.pile],
    impact: TL.drop + 0.41, // ball's first impact
    clinks: clinkTimes,
  })

  const out = path.join(HERE, "im-back.mp4")
  await ffmpeg([
    "-i", silent, "-i", mix,
    "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-ar", "48000",
    "-movflags", "+faststart", "-shortest", out,
  ])
  await ffmpeg(["-ss", "6", "-i", out, "-frames:v", "1", path.join(HERE, "poster.png")])
  const info = await ffprobe(out)
  console.log(`wrote ${out} — ${info.streams[0].width}x${info.streams[0].height}`)
}

await main()

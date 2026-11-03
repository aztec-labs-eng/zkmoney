// Renders "Say no more." from spec.js + the two captures.
//   node film.mjs                 # 3840x2160 60fps master + 1080p preview + poster + review frames
//   node film.mjs --fast          # 1920x1080 30fps review render (preview-fast.mp4)
//   node film.mjs --stills 3,20   # layout stills into review/ without encoding
import { mkdir, readFile, writeFile, rm } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { ffmpeg, ffprobe, h264Args, requireVideoTools } from "../_kit/lib/ffmpeg.mjs"
import { buildAudio } from "../_kit/lib/audio.mjs"
import { makeCoins, simCoin, firstImpacts, COIN } from "../_kit/lib/coins.mjs"
import { loadChromium } from "../../packages/web-wallet/scripts/ui-capture/capture-support.mjs"
import spec from "./spec.js"

const dir = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(dir, "../..")
const work = path.join(dir, ".frames")
const args = process.argv.slice(2)
const fast = args.includes("--fast")
const stillsArg = args[args.indexOf("--stills") + 1]
const stills = args.includes("--stills") ? stillsArg.split(",").map(Number) : null
const fps = fast ? 30 : spec.fps
const dsf = fast ? 1 : 2
const W = spec.width
const H = spec.height

await requireVideoTools()
await mkdir(work, { recursive: true })
await mkdir(path.join(dir, "review"), { recursive: true })
await mkdir(path.join(dir, "shots"), { recursive: true })

// ---- captures -----------------------------------------------------------------
const side = async (name) => {
  const beats = JSON.parse(await readFile(path.join(dir, `shots-${name}`, "beats.json"), "utf8"))
  const framesJson = JSON.parse(await readFile(path.join(dir, `.frames-${name}`, "frames.json"), "utf8"))
  const frames = (framesJson.frames ?? framesJson).map((f) => ({ file: f.file.replace(/\.png$/, ".jpg"), at: f.at }))
  const beatAt = Object.fromEntries(beats.beats.map((b) => [b.id, b.at]))
  const ref = (r) => {
    if (typeof r === "number") return r
    const [id, off = 0] = r
    if (!(id in beatAt)) throw new Error(`${name}: unknown beat "${id}" — have ${Object.keys(beatAt).join(", ")}`)
    return beatAt[id] + off
  }
  const clips = spec[name].clips.map((c) => ({ ...c, from: ref(c.from), to: ref(c.to) }))
  // Capture time → film time, through whichever clip plays it.
  const toFilm = (at) => {
    for (const c of clips) {
      if (c.from === c.to) continue
      if (at >= c.from && at <= c.to) return c.t0 + ((at - c.from) / (c.to - c.from)) * c.dur
    }
    return null
  }
  const taps = []
  const keys = []
  for (const e of beats.events) {
    if (e.type === "click") {
      const film = toFilm(e.at)
      if (film !== null) taps.push({ film, x: e.x, y: e.y, target: e.target })
    }
    if (e.type === "type") {
      for (const k of e.keys) {
        const film = toFilm(k)
        if (film !== null) keys.push(film)
      }
    }
  }
  return { clips, frames, taps, keys, beatAt, base: pathToFileURL(path.join(dir, `.frames-${name}`, "small")).href + "/" }
}
const sender = await side("sender")
const recipient = await side("recipient")
// The no-account take of the same phone: opening the link starts the signup the
// link pays for, before the wallet capture's claim picks the story up.
const visitor = await side("visitor")

// ---- audio events ---------------------------------------------------------------
const coins = makeCoins({ seed: spec.coins.seed, count: spec.coins.count, w: W, h: H, t0: spec.coins.at, floor: H - 42, sizeMin: 58, sizeSpan: 66 })
const pops = spec.chat.messages.map((m) => m.at)
const clicks = [...sender.taps, ...recipient.taps, ...visitor.taps].map((e) => e.film).concat([spec.chat.tapCard]).sort((a, b) => a - b)
const keys = [...sender.keys, ...recipient.keys, ...visitor.keys].sort((a, b) => a - b)
const clinks = firstImpacts(coins, spec.duration).filter((t) => t < spec.chat.walletUntil + 0.6)

// ---- page ------------------------------------------------------------------------
const font = (await readFile(path.join(repo, "packages/web-wallet/public/fonts/Sen-VariableFont.ttf"))).toString("base64")
const coinB64 = (await readFile(COIN)).toString("base64")
const pageJs = await readFile(path.join(dir, "page.js"), "utf8")
const FILM = {
  spec,
  clips: { sender: sender.clips, recipient: recipient.clips, visitor: visitor.clips },
  frames: { sender: sender.frames, recipient: recipient.frames, visitor: visitor.frames },
  frameBase: { sender: sender.base, recipient: recipient.base, visitor: visitor.base },
  taps: { sender: sender.taps, recipient: recipient.taps, visitor: visitor.taps },
  coins,
  sim: simCoin.toString(),
}
const tile = (cls = "") => `<span class="tile ${cls}"><b>zk.</b><b>money</b></span>`
const phone = (id, label) => `
  <div class="phone" id="ph-${id}">
    <div class="screen">
      <div class="wallet" id="wallet-${id}"><canvas id="cv-${id}" width="780" height="1688"></canvas></div>
      ${id === "recipient" ? chatHtml() : ""}
      <div class="ring" id="ring-${id}"></div>
      <div class="badge" id="badge-${id}">SPED UP</div>
    </div>
  </div>
  <div class="label" id="lb-${id}">${label}</div>`
function chatHtml() {
  return `<div class="chat" id="chat">
    <div class="sb"><span>12:00</span><span class="sig"><i></i><i></i><i></i><i></i><b></b></span></div>
    <div class="hd"><span class="chev">‹</span><span class="av">${spec.chat.contact[0]}</span><span class="who"><b>${spec.chat.contact}</b><small>${spec.chat.status}</small></span></div>
    <div class="body" id="chatBody"><div id="msgs"></div></div>
    <div class="comp"><div class="inp">Message</div><div class="mic"></div></div>
    <div class="homebar"></div>
  </div>`
}
const html = `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Sen;src:url(data:font/ttf;base64,${font}) format("truetype");font-weight:100 900}
*{margin:0;box-sizing:border-box}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:#070707}
body{font-family:Sen,system-ui;color:#FDFDFD;position:relative}
#stage{position:absolute;inset:0}
.glow{position:absolute;border-radius:50%;will-change:transform}
#ga{width:1400px;height:1400px;left:-460px;top:-500px;background:radial-gradient(circle,#A000FF4d 0%,#A000FF26 30%,#A000FF0a 52%,transparent 70%)}
#gb{width:1500px;height:1500px;right:-520px;bottom:-620px;background:radial-gradient(circle,#0099FF42 0%,#0099FF20 30%,#0099FF08 52%,transparent 70%)}
#grid{position:absolute;inset:0;background-image:linear-gradient(#bfc2d70a 1px,transparent 1px),linear-gradient(90deg,#bfc2d70a 1px,transparent 1px);background-size:96px 96px;mask-image:radial-gradient(ellipse at center,#000 40%,transparent 80%)}
#vig{position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 60%,rgba(0,0,0,.5))}
#brand{position:absolute;left:96px;top:54px;display:flex;align-items:center;gap:16px;font-size:34px;font-weight:700;letter-spacing:-1px}
#pill{position:absolute;right:96px;top:62px;height:40px;padding:0 20px;border-radius:20px;border:1px solid #ffffff28;background:#ffffff0a;font-size:15px;letter-spacing:3px;color:#BFC2D7;display:flex;align-items:center}
#foot{position:absolute;left:96px;right:96px;bottom:40px;display:flex;justify-content:space-between;font-size:15px;letter-spacing:1.5px;color:#BFC2D7}
#bar{position:absolute;left:0;bottom:0;height:6px;width:100%;background:#ffffff12}
#prog{height:100%;background:linear-gradient(90deg,#A000FF,#0099FF)}
.tile{width:64px;height:64px;border-radius:17px;background:#08080c;position:relative;overflow:hidden;display:inline-flex;flex-direction:column;justify-content:center;padding:0 9px;gap:1px;font-size:15px;line-height:1.05;font-weight:600;letter-spacing:-.3px;flex:none}
.tile b{position:relative;z-index:1;font-weight:600}
.tile::after{content:"";position:absolute;left:-30%;right:-30%;bottom:-55%;height:95%;background:radial-gradient(ellipse at 28% 60%,#0099FFdd,transparent 60%),radial-gradient(ellipse at 74% 55%,#A000FFee,transparent 60%);filter:blur(7px)}
.tile.big{width:132px;height:132px;border-radius:34px;font-size:31px;padding:0 18px}
.tile.mini{width:28px;height:28px;border-radius:8px;font-size:6.5px;padding:0 4px;gap:0}
/* title */
#title{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px}
#title h1{font-size:150px;font-weight:800;letter-spacing:-6px;line-height:1}
#titleSub{font-size:36px;color:#BFC2D7}
/* phones */
.phone{position:absolute;left:0;top:0;width:${390 + 24}px;height:${844 + 24}px;border-radius:58px;background:#0d0d12;border:1.5px solid #bfc2d73a;box-shadow:0 40px 120px #000c,0 0 0 1px #00000088 inset;transform-origin:0 0;will-change:transform,opacity}
.screen{position:absolute;left:12px;top:12px;width:390px;height:844px;border-radius:46px;overflow:hidden;background:#181818}
.wallet{position:absolute;inset:0}
.wallet canvas{width:390px;height:844px;display:block}
.ring{position:absolute;left:0;top:0;width:60px;height:60px;border-radius:50%;border:3px solid #fff;box-shadow:0 0 0 6px #A000FF66,0 0 30px #A000FF;opacity:0;pointer-events:none}
.badge{position:absolute;left:50%;top:18px;transform:translateX(-50%);padding:7px 14px;border-radius:14px;background:#070707cc;border:1px solid #ffffff2a;font-size:12px;letter-spacing:2.5px;color:#FDFDFD;opacity:0}
.label{position:absolute;left:0;top:0;width:140px;height:34px;border-radius:17px;background:#ffffff0c;border:1px solid #ffffff22;display:flex;align-items:center;justify-content:center;font-size:12.5px;letter-spacing:2.5px;color:#BFC2D7;will-change:transform,opacity}
/* chat */
.chat{position:absolute;inset:0;background:#0e0e13;display:flex;flex-direction:column}
.sb{height:46px;display:flex;justify-content:space-between;align-items:center;padding:0 26px 0 30px;font-size:15px;font-weight:600}
.sig{display:flex;align-items:flex-end;gap:2px}.sig i{width:3px;background:#fff;border-radius:1px;display:block}
.sig i:nth-child(1){height:5px}.sig i:nth-child(2){height:7px}.sig i:nth-child(3){height:9px}.sig i:nth-child(4){height:11px}
.sig b{width:24px;height:11px;border:1.5px solid #ffffffaa;border-radius:3px;margin-left:8px;position:relative;display:block}
.sig b::after{content:"";position:absolute;left:1.5px;top:1.5px;bottom:1.5px;width:14px;background:#fff;border-radius:1px}
.hd{height:64px;display:flex;align-items:center;gap:12px;padding:0 14px;border-bottom:1px solid #ffffff12}
.chev{font-size:34px;color:#8b8fa8;margin-top:-6px;margin-right:2px}
.av{width:40px;height:40px;border-radius:50%;background:linear-gradient(135deg,#A000FF,#0099FF);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:18px}
.who{display:flex;flex-direction:column;line-height:1.1}.who b{font-size:17px;font-weight:700}.who small{font-size:12px;color:#7d7f92}
.body{flex:1;overflow:hidden;position:relative}
#msgs{position:absolute;left:0;right:0;top:0;padding:14px 12px 10px;display:flex;flex-direction:column;gap:8px;will-change:transform}
.row{display:flex}.row.right{justify-content:flex-end}
.bub{max-width:266px;padding:10px 14px;border-radius:20px;font-size:16.5px;line-height:1.3;will-change:transform,opacity}
.left .bub{background:#26262e;border-bottom-left-radius:6px;transform-origin:left bottom}
.right .bub{background:linear-gradient(135deg,#A000FF,#0099FF);border-bottom-right-radius:6px;transform-origin:right bottom}
.typing .bub{padding:13px 16px;display:flex;gap:5px;align-items:center}.dot{width:8px;height:8px;border-radius:50%;background:#bfc2d7;display:block}
.cardb{padding:0;overflow:hidden;width:266px;background:#1a1a22;border:1px solid #ffffff1c}
.card{padding:14px}.card .top{display:flex;align-items:center;gap:8px;font-size:12.5px;color:#bfc2d7;letter-spacing:.4px}
.card .amt{font-size:36px;font-weight:700;margin:10px 0 4px;letter-spacing:-1px}.card .note{font-size:13.5px;color:#bfc2d7;line-height:1.35}
.card .btn{margin-top:12px;height:40px;border-radius:12px;background:linear-gradient(90deg,#A000FF,#0099FF);display:flex;align-items:center;justify-content:center;font-weight:600;font-size:15px;position:relative;overflow:visible}
.card .btn .ring{left:50%;top:50%}
.comp{height:88px;padding:10px 12px 0;display:flex;gap:10px;align-items:flex-start}
.inp{flex:1;height:38px;border-radius:19px;border:1px solid #ffffff22;background:#15151b;color:#7d7f92;font-size:15px;display:flex;align-items:center;padding:0 14px}
.mic{width:38px;height:38px;border-radius:50%;background:#26262e}
.homebar{position:absolute;bottom:8px;left:50%;width:134px;height:5px;margin-left:-67px;border-radius:3px;background:#ffffff66}
/* copy */
#cards{position:absolute;inset:0}
.copy{position:absolute;left:560px;width:800px;top:50%;transform:translateY(-50%);text-align:center;will-change:transform,opacity;margin-top:-40px}
.copy.left{left:120px;width:1040px;text-align:left}
.kicker{font-size:19px;letter-spacing:5px;color:#BFC2D7;margin-bottom:26px}
.h1{font-size:82px;font-weight:800;letter-spacing:-3.5px;line-height:1.04;overflow:hidden;padding-bottom:6px;margin-bottom:-6px}
.copy.left .h1{font-size:104px;letter-spacing:-5px}
.h1 span{display:inline-block;will-change:transform}
.sub{font-size:30px;color:#BFC2D7;margin-top:28px}
/* chain */
#chain{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:34px;will-change:transform,opacity}
#chain h1{font-size:88px;font-weight:800;letter-spacing:-4px}
.ccard{width:1160px;border-radius:34px;background:#121017;border:1.5px solid #ffffff20;padding:40px 48px;box-shadow:0 0 90px #a000ff33;position:relative}
.ccard .head{display:flex;justify-content:space-between;align-items:center;margin-bottom:26px}
.ccard .head b{font-size:26px;letter-spacing:5px;background:linear-gradient(90deg,#A000FF,#0099FF);-webkit-background-clip:text;color:transparent}
.ccard .head span{font-size:22px;font-weight:700}
.ccard .line{position:relative;height:2px;background:#bfc2d72e;margin:0 0 30px;display:flex;justify-content:space-between}
.ccard .line i{position:absolute;top:-20px;font-style:normal;font-size:13px;letter-spacing:3px;color:#BFC2D7}
.ccard .line i:last-of-type{right:0}
#chainDot{position:absolute;top:-6px;width:14px;height:14px;border-radius:50%;background:linear-gradient(135deg,#A000FF,#0099FF);box-shadow:0 0 22px #A000FF;margin-left:-7px}
.crows{display:flex;gap:40px}
.crow{flex:1;border-top:1px solid #ffffff18;padding-top:20px;will-change:transform,opacity}
.crow .k{font-size:22px;color:#BFC2D7}.crow .val{font-size:56px;font-weight:700;margin-top:6px;letter-spacing:4px;min-height:70px}
#chainSub{font-size:32px;color:#FDFDFD}
#chainFine{font-size:18px;color:#BFC2D7;letter-spacing:.5px;margin-top:-18px}
/* outro */
#outro{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:26px;will-change:transform,opacity}
#outro h1{font-size:160px;font-weight:800;letter-spacing:-7px;line-height:1;background:linear-gradient(92deg,#FDFDFD,#FDFDFD 40%,#c98bff 70%,#66c2ff);-webkit-background-clip:text;color:transparent;padding:0 20px}
#outroSub{font-size:36px;color:#BFC2D7}
#cta{margin-top:26px;display:flex;align-items:center;gap:26px;padding:22px 40px 22px 30px;border-radius:26px;background:linear-gradient(100deg,#A000FF,#0099FF);box-shadow:0 30px 80px #a000ff55}
#cta small{font-size:20px;color:#fdfdfdcc;display:block;margin-bottom:4px}
#cta b{font-size:44px;font-weight:700;letter-spacing:-1px}
.coin{position:absolute;left:0;top:0;will-change:transform,opacity;filter:drop-shadow(0 18px 22px rgba(0,0,0,.45));opacity:0}
</style>
<div id="stage">
<div id="ga" class="glow"></div><div id="gb" class="glow"></div><div id="grid"></div><div id="vig"></div>
<div id="brand">${tile()}<span>zk.money</span></div>
<div id="pill">PRIVATE BY DEFAULT</div>
<div id="cards"></div>
${phone("recipient", "RECIPIENT’S PHONE")}
${phone("sender", "SENDER’S PHONE")}
<div id="title">${tile("big")}<h1>${spec.title}</h1><div id="titleSub">${spec.subtitle}</div></div>
<div id="chain">
  <h1>${spec.chain.h1}</h1>
  <div class="ccard">
    <div class="head"><b>PRIVATE</b><span>zk.money</span></div>
    <div class="line"><i>SENDER</i><i>RECIPIENT</i><span id="chainDot"></span></div>
    <div class="crows">${spec.chain.rows.map(([k]) => `<div class="crow"><div class="k">${k}</div><div class="val"></div></div>`).join("")}</div>
  </div>
  <div id="chainSub">${spec.chain.sub}</div>
  <div id="chainFine">${spec.chain.fine}</div>
</div>
<div id="outro">${tile("big")}<h1>${spec.outro.h1}</h1><div id="outroSub">${spec.outro.sub}</div><div id="cta"><div><b>${spec.outro.cta}</b></div><span style="font-size:44px">↗</span></div></div>
${coins.map((c, i) => `<img class="coin" id="coin${i}" src="data:image/png;base64,${coinB64}" style="width:${c.size}px">`).join("")}
<div id="foot"><span>${spec.disclosure}</span><span>zk.money · BUILT ON AZTEC</span></div>
<div id="bar"><div id="prog"></div></div>
</div>
<script>window.FILM=${JSON.stringify(FILM)}</script>
<script>${pageJs}</script>`
const htmlPath = path.join(work, "film.html")
await writeFile(htmlPath, html)

// ---- render ------------------------------------------------------------------------
const browser = await loadChromium(repo).launch({ headless: true, args: ["--disable-dev-shm-usage"] })
try {
  // A page that has taken thousands of 4K screenshots eventually stalls; a fresh
  // page every few hundred frames keeps Chromium's memory flat.
  const openPage = async () => {
    const p = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: dsf })
    p.on("pageerror", (e) => console.error("page error:", e.message))
    await p.goto(pathToFileURL(htmlPath).href)
    await p.evaluate(() => window.ready)
    return p
  }
  let page = await openPage()
  const render = (t) => page.evaluate((t) => window.render(t), t)
  const shoot = async (t, options) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await render(t)
        return await page.screenshot({ timeout: 60_000, ...options })
      } catch (error) {
        if (attempt >= 2) throw error
        console.warn(`frame at ${t.toFixed(2)}s failed (${error.message.split("\n")[0]}); retrying on a fresh page`)
        await page.close().catch(() => {})
        page = await openPage()
      }
    }
  }

  if (stills) {
    for (const t of stills) await shoot(t, { path: path.join(dir, "review", `still-${t.toFixed(2)}.png`), type: "png" })
    console.log(`stills → review/ (${stills.join(", ")})`)
    process.exit(0)
  }

  const picture = path.join(work, fast ? "picture-fast.mp4" : "picture.mp4")
  const encoder = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", String(fps), "-i", "pipe:0",
    ...h264Args({ bitrate: fast ? "12M" : "45M" }), "-pix_fmt", "yuv420p", "-movflags", "+faststart", picture,
  ], { stdio: ["pipe", "inherit", "inherit"] })
  const done = once(encoder, "close")
  const total = Math.round(spec.duration * fps)
  const started = Date.now()
  try {
    for (let i = 0; i < total; i++) {
      if (i > 0 && i % 400 === 0) {
        await page.close()
        page = await openPage()
      }
      const frame = await shoot(i / fps, { type: "jpeg", quality: 92 })
      if (!encoder.stdin.write(frame)) await once(encoder.stdin, "drain")
      if (i % (fps * 5) === 0) {
        const el = (Date.now() - started) / 1000
        console.log(`frame ${i}/${total} (${(i / fps).toFixed(0)}s) — ${el.toFixed(0)}s elapsed, ~${((el / Math.max(1, i)) * (total - i)).toFixed(0)}s left`)
      }
    }
    encoder.stdin.end()
    const [code] = await done
    if (code !== 0) throw new Error(`ffmpeg exited ${code}`)
  } catch (error) {
    encoder.kill()
    throw error
  }

  const mix = path.join(work, "mix.wav")
  await buildAudio({ duration: spec.duration, clicks, pops, keys, clinks, out: mix, music: true })
  const out = path.join(dir, fast ? "preview-fast.mp4" : "share-a-paylink.mp4")
  // The kit mix sits well under broadcast level; master to the promo target used by main-character.
  await ffmpeg(["-i", picture, "-i", mix, "-map", "0:v", "-map", "1:a", "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", String(spec.duration), "-movflags", "+faststart", out])
  if (!fast) {
    await ffmpeg(["-i", out, "-vf", "scale=1920:1080", "-c:v", "libx264", "-preset", "fast", "-crf", "21", "-profile:v", "high", "-c:a", "copy", "-movflags", "+faststart", path.join(dir, "preview-1080p.mp4")])
  }
  await ffmpeg(["-ss", String(spec.poster), "-i", out, "-frames:v", "1", path.join(dir, fast ? "poster-fast.png" : "poster.png")])
  await rm(path.join(dir, "review"), { recursive: true, force: true })
  await mkdir(path.join(dir, "review"), { recursive: true })
  for (let t = 1; t < spec.duration; t += 2) {
    await ffmpeg(["-ss", String(t), "-i", out, "-frames:v", "1", "-vf", "scale=960:540", path.join(dir, "review", `t${String(t).padStart(2, "0")}.jpg`)])
  }
  const metadata = await ffprobe(out, "stream=codec_name,profile,width,height,r_frame_rate,sample_rate,channels,duration")
  await writeFile(path.join(dir, "shots", fast ? "build-fast.json" : "build.json"), JSON.stringify({
    duration: spec.duration, fps, width: W * dsf, height: H * dsf,
    audio: { pops: pops.length, clicks: clicks.length, keys: keys.length, clinks: clinks.length },
    clips: { sender: sender.clips, recipient: recipient.clips }, beats: { sender: sender.beatAt, recipient: recipient.beatAt }, metadata,
  }, null, 2) + "\n")
  console.log(`wrote ${out}`)
  console.log(JSON.stringify(metadata))
} finally {
  await browser.close()
}

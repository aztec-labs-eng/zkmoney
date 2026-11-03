import { readFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { ffmpeg } from "../lib/ffmpeg.mjs"

/**
 * Renders a zk.money video-call background (Google Meet / Zoom): deep canvas,
 * ambient brand gradients, the app-icon tile + wordmark lockup centered where
 * a seated frame leaves it visible. Sen font, same palette as the tutorial
 * cards. Writes <out> at 1920x1080 (rendered at 2x and downscaled).
 *
 *   node tutorials/_kit/tools/meet-bg.mjs [out.png]
 */
const KIT_TOOLS = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(KIT_TOOLS, "../../..")
const WALLET = path.join(REPO, "packages/web-wallet")
const SEN = path.join(WALLET, "public/fonts/Sen-VariableFont.ttf")

const out = path.resolve(process.argv[2] ?? path.join(REPO, "tutorials/zkmoney-meet-background.png"))

const { loadChromium } = await import(
  pathToFileURL(path.join(WALLET, "scripts/ui-capture/capture-support.mjs"))
)

const fontB64 = (await readFile(SEN)).toString("base64")

const html = `<!doctype html><style>
@font-face {
  font-family: "Sen";
  src: url(data:font/ttf;base64,${fontB64}) format("truetype");
  font-weight: 100 900;
}
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: 1920px; height: 1080px; overflow: hidden; }
body {
  font-family: "Sen", sans-serif;
  background: linear-gradient(150deg, #3d3f4d 0%, #2b2d38 45%, #22232c 100%);
  position: relative;
}
.glow { position: absolute; border-radius: 50%; filter: blur(120px); }
.glow--a {
  width: 1300px; height: 780px; left: -340px; bottom: -420px;
  background: radial-gradient(closest-side, rgba(160,0,255,0.4), transparent 70%);
}
.glow--b {
  width: 1350px; height: 760px; right: -360px; top: -420px;
  background: radial-gradient(closest-side, rgba(0,153,255,0.38), transparent 70%);
}
.glow--c {
  width: 1000px; height: 560px; right: -200px; bottom: -340px;
  background: radial-gradient(closest-side, rgba(0,153,255,0.22), transparent 70%);
}
.lockup {
  position: absolute; right: 64px; bottom: 56px;
  display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
}
.wordmark { font-size: 52px; font-weight: 700; letter-spacing: -1.4px; color: #FDFDFD; }
.tagline { font-size: 24px; font-weight: 400; letter-spacing: 0.2px; color: #BFC2D7; }
</style>
<body>
  <div class="glow glow--a"></div>
  <div class="glow glow--b"></div>
  <div class="glow glow--c"></div>
  <div class="lockup">
    <div class="wordmark">zk.money</div>
    <div class="tagline">Private payments on Ethereum</div>
  </div>
</body>`

const browser = await loadChromium(REPO).launch({ headless: true })
try {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 2,
  })
  await page.setContent(html)
  await page.evaluate(() => document.fonts.ready)
  const big = `${out}.2x.png`
  await page.screenshot({ path: big })
  await ffmpeg(["-i", big, "-vf", "scale=1920:1080:flags=lanczos", out])
  console.log(`wrote ${out} (1920x1080)`)
} finally {
  await browser.close()
}

import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { OUT } from "./timeline.mjs"

const KIT_LIB = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(KIT_LIB, "../../..")
const WALLET = path.join(REPO, "packages/web-wallet")
const SEN = path.join(WALLET, "public/fonts/Sen-VariableFont.ttf")

const PALETTE = {
  canvas: "#181818",
  deep: "#070707",
  text: "#FDFDFD",
  secondary: "#BFC2D7",
  gradient: "linear-gradient(100deg, #A000FF, #0099FF)",
}

// Typography scale: canvases are rendered at half output res, so a 4K
// landscape build lays out at 1920 css px (k = 1). Portrait frames are
// narrower, but captions must stay readable — floor the scale and let
// captions wrap instead of shrinking into illegibility.
const pageCss = (fontB64, cssW, cssH) => {
  const k = Math.min(1, Math.max(0.78, cssW / 1920)) // type scale
  const kr = cssW / 1920 // ring scale — keeps the pulse at ~5% of width
  const px = (v) => `${Math.round(v * k)}px`
  return `
  @font-face {
    font-family: "Sen";
    src: url(data:font/ttf;base64,${fontB64}) format("truetype");
    font-weight: 100 900;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: ${cssW}px; height: ${cssH}px; overflow: hidden; }
  body { font-family: "Sen", sans-serif; color: ${PALETTE.text}; background: transparent; }

  .stage { position: absolute; inset: 0; }

  /* ---------- cards ---------- */
  .card {
    position: absolute; inset: 0; background: ${PALETTE.deep};
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: ${px(34)}; overflow: hidden;
  }
  .card::before, .card::after {
    content: ""; position: absolute; border-radius: 50%;
    filter: blur(${px(90)}); opacity: 0.55;
  }
  .card::before {
    width: ${px(900)}; height: ${px(520)}; left: ${px(-240)}; bottom: ${px(-260)};
    background: radial-gradient(closest-side, rgba(0,153,255,0.55), transparent 70%);
  }
  .card::after {
    width: ${px(980)}; height: ${px(560)}; right: ${px(-260)}; bottom: ${px(-300)};
    background: radial-gradient(closest-side, rgba(160,0,255,0.6), transparent 70%);
  }
  .card__wordmark { font-size: ${px(44)}; font-weight: 700; letter-spacing: -0.5px; z-index: 1; }
  .card__title { font-size: ${px(108)}; font-weight: 700; letter-spacing: -2px; z-index: 1; text-align: center; max-width: 88%; line-height: 1.05; }
  .card__sub { font-size: ${px(42)}; font-weight: 400; color: ${PALETTE.secondary}; z-index: 1; text-align: center; max-width: 88%; }
  .card__rule { width: ${px(130)}; height: ${px(6)}; border-radius: ${px(3)}; background: ${PALETTE.gradient}; z-index: 1; }

  /* ---------- caption ---------- */
  .cap {
    position: absolute; left: 50%; transform: translateX(-50%);
    display: flex; align-items: center; justify-content: center; gap: ${px(18)};
    padding: ${px(26)} ${px(46)}; border-radius: ${px(26)};
    max-width: 92%;
    background: rgba(7, 7, 7, 0.78);
    box-shadow: inset 0 0 0 1px rgba(255,255,255,0.10), 0 ${px(12)} ${px(40)} rgba(0,0,0,0.45);
    font-size: ${px(44)}; font-weight: 600; letter-spacing: 0.1px;
    line-height: 1.25; text-align: center; white-space: normal;
  }
  .cap--bottom { bottom: ${px(88)}; }
  .cap--top { top: ${px(88)}; }
  .cap--center { top: 50%; transform: translate(-50%, -50%); }

  /* ---------- badge ---------- */
  .badge {
    position: absolute; top: ${px(72)}; right: ${px(96)};
    padding: ${px(14)} ${px(30)}; border-radius: 999px;
    background: rgba(24, 24, 24, 0.85);
    box-shadow: inset 0 0 0 1px rgba(255,255,255,0.12);
    font-size: ${px(30)}; font-weight: 600; color: ${PALETTE.secondary};
    display: flex; align-items: center; gap: ${px(12)};
  }
  .badge::before { content: "»"; color: #A000FF; font-weight: 800; }

  /* ---------- cursor ring ---------- */
  .ring {
    width: ${Math.round(96 * kr)}px; height: ${Math.round(96 * kr)}px; border-radius: 50%;
    border: ${Math.max(3, Math.round(7 * kr))}px solid rgba(253,253,253,0.95);
    box-shadow: 0 0 0 ${Math.round(6 * kr)}px rgba(160,0,255,0.35), 0 0 ${Math.round(34 * kr)}px rgba(0,153,255,0.5);
  }
`
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

function markup(job) {
  switch (job.type) {
    case "card":
      return `<div class="card">
        ${job.card === "title" ? `<div class="card__wordmark">zk.money</div>` : ""}
        <div class="card__title">${esc(job.text)}</div>
        ${job.sub ? `<div class="card__rule"></div><div class="card__sub">${esc(job.sub)}</div>` : ""}
        ${job.card === "outro" ? `<div class="card__wordmark" style="margin-top:30px">zk.money</div>` : ""}
      </div>`
    case "caption":
      return `<div class="cap cap--${job.pos ?? "bottom"}">${esc(job.text)}</div>`
    case "badge":
      return `<div class="badge">${esc(job.text)}</div>`
    case "ring":
      return `<div style="position:absolute;left:0;top:0"><div class="ring"></div></div>`
    default:
      throw new Error(`Unknown overlay type: ${job.type}`)
  }
}

/**
 * Renders every overlay/card a build needs, through Chromium with the product's
 * own Sen variable font — no drawtext, so captions get real weight and the
 * pill styling the kit defines. jobs:
 *   { name, type: "card" | "caption" | "badge" | "ring", text?, sub?, pos?, card? }
 * Writes <dir>/<name>.png (w×h output px, transparent except cards).
 */
export async function renderVisuals(dir, jobs, { browser, w = OUT.w, h = OUT.h } = {}) {
  await mkdir(dir, { recursive: true })
  const fontB64 = (await readFile(SEN)).toString("base64")
  const { loadChromium } = await import(
    pathToFileURL(path.join(WALLET, "scripts/ui-capture/capture-support.mjs"))
  )
  const own = !browser
  if (own) browser = await loadChromium(REPO).launch({ headless: true })
  try {
    const page = await browser.newPage({
      viewport: { width: w / 2, height: h / 2 },
      deviceScaleFactor: 2,
    })
    await page.setContent(`<style>${pageCss(fontB64, w / 2, h / 2)}</style><div class="stage"></div>`)
    await page.evaluate(() => document.fonts.ready)
    const stage = page.locator(".stage")
    for (const job of jobs) {
      await stage.evaluate((el, html) => {
        el.innerHTML = html
      }, markup(job))
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({
        path: path.join(dir, `${job.name}.png`),
        omitBackground: job.type !== "card",
      })
    }
    return jobs.map((job) => path.join(dir, `${job.name}.png`))
  } finally {
    if (own) await browser.close()
  }
}

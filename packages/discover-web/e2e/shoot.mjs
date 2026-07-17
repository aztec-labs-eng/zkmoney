// Ad-hoc visual inspection: screenshots at chapter midpoints (and boundaries with --bounds).
// Usage: node e2e/shoot.mjs <outdir> [width] [height] [step...]
import { chromium } from "@playwright/test"
import { mkdirSync } from "node:fs"

const out = process.argv[2] ?? "/tmp/dw-shots"
const width = Number(process.argv[3] ?? 1440)
const height = Number(process.argv[4] ?? 900)
mkdirSync(out, { recursive: true })

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width, height } })
const errors = []
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`))
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`)
})
await page.goto("http://localhost:4175/", { waitUntil: "networkidle" })
await page.waitForSelector(".dw-stage[data-mode='overlay']", { timeout: 20000 }).catch(() => {})
await page.waitForTimeout(600)

const chapters = await page.$$eval("section.dw-chapter", (els) =>
  els.map((el) => ({ id: el.id, top: el.offsetTop, height: el.offsetHeight })),
)
const vh = height

let shot = 0
for (const c of chapters) {
  const playable = Math.max(1, c.height - vh)
  for (const frac of [0.25, 0.6, 0.9]) {
    const y = Math.round(c.top + playable * frac)
    await page.evaluate((yy) => window.scrollTo({ top: yy, behavior: "instant" }), y)
    await page.waitForTimeout(320)
    await page.screenshot({ path: `${out}/${String(shot).padStart(2, "0")}-${c.id}-${frac}.png` })
    shot++
  }
}
// Finale bottom
await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" }))
await page.waitForTimeout(350)
await page.screenshot({ path: `${out}/zz-bottom.png` })

console.log(JSON.stringify({ shots: shot + 1, errors }, null, 1))
await browser.close()

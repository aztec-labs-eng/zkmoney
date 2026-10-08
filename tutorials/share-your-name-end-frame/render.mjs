import { readFile, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { loadChromium } from "../../packages/web-wallet/scripts/ui-capture/capture-support.mjs"
const dir = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(dir, "../..")
const font = await readFile(path.join(repo, "packages/web-wallet/public/fonts/Sen-VariableFont.ttf"))
const source = await readFile(path.join(repo, "packages/design-system/src/components/Icon.tsx"), "utf8")
const eye = source.slice(source.indexOf('  "eye-off": {'), source.indexOf('  "filter": {'))
const paths = [...eye.matchAll(/<path d="([^"]+)"/g)].map(m => `<path d="${m[1]}"/>`).join("")
if (!paths) throw Error("Missing eye-off asset")
const svg = `<svg viewBox="0 0 24 24" fill="none" stroke="url(#brand)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><defs><linearGradient id="brand"><stop stop-color="#A000FF"/><stop offset="1" stop-color="#0099FF"/></linearGradient></defs>${paths}</svg>`
const html = (await readFile(path.join(dir, "frame.html"), "utf8")).replace("__SEN__", `data:font/ttf;base64,${font.toString("base64")}`).replace("__EYE__", svg)
await writeFile(path.join(dir, "preview.html"), html)
const browser = await loadChromium(repo).launch({headless:true})
try {
 const page = await browser.newPage({viewport:{width:1080,height:1920},deviceScaleFactor:1})
 await page.setContent(html)
 await page.evaluate(()=>document.fonts.ready)
 await page.screenshot({path:path.join(dir,"end-frame.png")})
 console.log("Saved 1080 × 1920 end-frame.png")
} finally {await browser.close()}

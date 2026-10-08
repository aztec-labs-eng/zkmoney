import { mkdir, readFile, copyFile, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { loadChromium } from "../../packages/web-wallet/scripts/ui-capture/capture-support.mjs"
import spec from "./spec.js"

const dir = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(dir, "../..")
await mkdir(path.join(dir, "shots"), { recursive: true })
const font = (await readFile(path.join(repo, "packages/web-wallet/public/fonts/Sen-VariableFont.ttf"))).toString("base64")
const browser = await loadChromium(repo).launch({ headless: true })
const esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\n", "<br>")
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 })
  for (const [i, scene] of spec.scenes.entries()) {
    let shot = ""
    if (scene.source) {
      const source = path.join(dir, "../onboard-fund-paylink/shots-mobile", scene.source)
      const local = path.join(dir, "shots", `source-${scene.source}`)
      await copyFile(source, local)
      shot = (await readFile(local)).toString("base64")
    }
    await page.setContent(`<style>
      @font-face{font-family:Sen;src:url(data:font/ttf;base64,${font})}*{box-sizing:border-box}body{margin:0;background:#070707;color:#fdfdfd;font-family:Sen;width:1920px;height:1080px;overflow:hidden}
      .glow{position:absolute;width:1000px;height:1000px;right:-220px;top:-130px;background:radial-gradient(ellipse,#a000ff35,transparent 66%)}
      .glow.blue{right:240px;top:430px;background:radial-gradient(ellipse,#0099ff28,transparent 66%)}
      .orbit{position:absolute;width:1050px;height:1050px;border:1px solid #bfc2d721;border-radius:50%;right:-70px;top:15px}.orbit.two{width:790px;height:790px;right:60px;top:145px}
      .brand{position:absolute;left:100px;top:60px;font-size:36px;font-weight:800;letter-spacing:-1px}.brand b{display:inline-flex;width:38px;height:38px;border-radius:12px;background:linear-gradient(135deg,#a000ff,#0099ff);align-items:center;justify-content:center;font-size:29px;margin-right:15px}
      .label{position:absolute;right:90px;top:70px;font-size:18px;letter-spacing:3px;color:#bfc2d7}
      main{position:absolute;left:100px;top:${shot ? 255 : 245}px;width:${shot ? 1080 : 1440}px}
      .kicker{font-size:21px;letter-spacing:4px;color:#bfc2d7;margin-bottom:34px}
      h1{font-size:${scene.id === "outro" ? 106 : 118}px;line-height:1.02;letter-spacing:-6px;margin:0;font-weight:800}
      .sub{font-size:30px;color:#bfc2d7;margin-top:38px}
      .sticker{display:inline-block;margin-top:45px;padding:17px 26px;background:linear-gradient(110deg,#a000ff,#0099ff);font-size:18px;letter-spacing:2px;font-weight:700;border-radius:12px;transform:rotate(-3deg)}
      .phone{position:absolute;right:150px;top:125px;width:390px;height:844px;border-radius:34px;overflow:hidden;box-shadow:0 0 0 2px #bfc2d744,0 35px 110px #0009;background:#181818}.phone img{width:100%;height:100%;object-fit:contain}
      .graphic{position:absolute;right:110px;top:250px;font-size:380px;line-height:1;background:linear-gradient(140deg,#a000ff,#0099ff);color:transparent;background-clip:text;transform:rotate(-12deg)}
      footer{position:absolute;left:100px;right:90px;bottom:48px;display:flex;justify-content:space-between;color:#bfc2d7;font-size:17px;letter-spacing:1px}
      .progress{position:absolute;bottom:0;left:0;height:6px;width:${((i + 1) / spec.scenes.length) * 100}%;background:linear-gradient(90deg,#a000ff,#0099ff)}
    </style><div class="glow"></div><div class="glow blue"></div><div class="orbit"></div><div class="orbit two"></div>
    <div class="brand">zk.money</div><div class="label">PRIVATE BY DEFAULT</div>
    ${shot ? `<div class="phone"><img src="data:image/jpeg;base64,${shot}"></div>` : `<div class="graphic">${scene.graphic}</div>`}
    <main><div class="kicker">${esc(scene.kicker)}</div><h1>${esc(scene.title)}</h1><div class="sub">${esc(scene.sub)}</div><div class="sticker">${esc(scene.sticker)}</div></main>
    <footer><span>PRODUCT DEMO · FICTIONAL FUNDS · SIMULATED OUTCOMES</span><span>${String(i + 1).padStart(2, "0")} / 10</span></footer><div class="progress"></div>`)
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((img) => img.decode())) })
    await page.screenshot({ path: path.join(dir, "shots", `${scene.id}.png`) })
    console.log(`Composed ${scene.id}`)
  }
  await writeFile(path.join(dir, "shots/beats.json"), JSON.stringify(spec.scenes, null, 2) + "\n")
} finally { await browser.close() }

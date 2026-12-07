// Renders the app's icons, launch screen marks and store graphics from the vector master,
// assets/brand-tile.svg, the web wallet's brand tile with its text outlined, and the staging build's
// icons from it and assets/staging/staging-band.svg.
//
//   node scripts/brand-assets.mjs   writes every raster, and assets/brand-assets.json with the hashes of the master,
//                                   this script and each raster, which test/brand.test.ts compares without rendering
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Resvg } from "@resvg/resvg-js"
import { PNG } from "pngjs"

const app = join(dirname(fileURLToPath(import.meta.url)), "..")
const MASTERS = ["assets/brand-tile.svg", "assets/staging/staging-band.svg"]
const defs = "<defs>" + MASTERS.map((file) => readFileSync(join(app, file), "utf8").match(/<defs>([\s\S]*)<\/defs>/)[1]).join("") + "</defs>"

/** The tile's side in the master's units, the web wallet's CSS px. */
const TILE = 44
/** The launch screens' tile, in points on iOS and dp on Android. */
export const LAUNCH_TILE = 120
/** The tile's fill, and the dark page behind the Play feature graphic. */
const FILL = "#181818"
const PAGE = "#070707"

const rect = (width, height, fill) => '<rect width="' + width + '" height="' + height + '" fill="' + fill + '"/>'
/** The master's tile units, placed at x, y and scaled to side. */
const tile = (x, y, side, body) => '<g transform="translate(' + x + " " + y + ") scale(" + side / TILE + ')">' + body + "</g>"
const glow = '<use href="#glow"/>'
const mark = (fill) => '<use href="#mark" fill="' + fill + '"/>'
const band = '<use href="#staging-band"/>'
const label = (fill) => '<use href="#staging-label" fill="' + fill + '"/>'

/** Android's adaptive icon: a 108 dp canvas whose middle 72 dp show through the launcher's mask. */
const ADAPTIVE = 1024
const shown = (ADAPTIVE * 72) / 108
const inset = (ADAPTIVE - shown) / 2

/** Android 12's splash icon: a 288 dp canvas, here at xxxhdpi. */
const SPLASH = 288 * 4

function lockup(width, height, scale) {
  const body = '<use href="#tile"/><use href="#wordmark" x="56" y="30.5" fill="#FDFDFD"/>'
  const bounds = new Resvg(svg(TILE * 8, TILE, body)).getBBox()
  const x = (width - bounds.width * scale) / 2 - bounds.x * scale
  return rect(width, height, PAGE) + tile(x, (height - TILE * scale) / 2, TILE * scale, body)
}

const svg = (width, height, body) =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + " " + height + '">' + defs + body + "</svg>"

/** Every raster: its path under packages/mobile, its size, whether it keeps an alpha channel, and what it draws. */
export const targets = [
  // The iOS icon, and Android's legacy icons: the tile full bleed and opaque. The OS rounds it.
  { file: "assets/icon.png", width: 1024, height: 1024, alpha: false, body: rect(1024, 1024, FILL) + tile(0, 0, 1024, glow + mark("#FDFDFD")) },
  // iOS's dark icon leaves the background to the system, as Apple asks.
  { file: "assets/icon-dark.png", width: 1024, height: 1024, alpha: true, body: tile(0, 0, 1024, glow + mark("#FDFDFD")) },
  // iOS's tinted icon: the same art in grays on black, which the system tints by brightness.
  { file: "assets/icon-tinted.png", width: 1024, height: 1024, alpha: false, gray: true, body: rect(1024, 1024, "#000000") + tile(0, 0, 1024, glow + mark("#FFFFFF")) },
  // Android's adaptive icon. The tile fills the 72 dp the mask shows, and the glow runs on under the
  // mask's edge for the launcher's motion. The text, alone in the foreground, stays in the 66 dp safe zone.
  { file: "assets/adaptive-icon-background.png", width: ADAPTIVE, height: ADAPTIVE, alpha: false, body: rect(ADAPTIVE, ADAPTIVE, FILL) + tile(inset, inset, shown, glow) },
  { file: "assets/adaptive-icon-foreground.png", width: ADAPTIVE, height: ADAPTIVE, alpha: true, body: tile(inset, inset, shown, mark("#FDFDFD")) },
  { file: "assets/adaptive-icon-monochrome.png", width: ADAPTIVE, height: ADAPTIVE, alpha: true, body: tile(inset, inset, shown, mark("#FFFFFF")) },
  // The staging build's icons: the same art with the amber STAGING band under the mark. The band and its label are in
  // the tinted and monochrome icons too, so the two builds still differ when the system drops the colors. On Android
  // the band is in the background layer and its label in the foreground's safe zone.
  { file: "assets/staging/icon.png", width: 1024, height: 1024, alpha: false, body: rect(1024, 1024, FILL) + tile(0, 0, 1024, glow + mark("#FDFDFD") + band + label(FILL)) },
  { file: "assets/staging/icon-dark.png", width: 1024, height: 1024, alpha: true, body: tile(0, 0, 1024, glow + mark("#FDFDFD") + band + label(FILL)) },
  { file: "assets/staging/icon-tinted.png", width: 1024, height: 1024, alpha: false, gray: true, body: rect(1024, 1024, "#000000") + tile(0, 0, 1024, glow + mark("#FFFFFF") + band + label("#000000")) },
  { file: "assets/staging/adaptive-icon-background.png", width: ADAPTIVE, height: ADAPTIVE, alpha: false, body: rect(ADAPTIVE, ADAPTIVE, FILL) + tile(inset, inset, shown, glow + band) },
  { file: "assets/staging/adaptive-icon-foreground.png", width: ADAPTIVE, height: ADAPTIVE, alpha: true, body: tile(inset, inset, shown, mark("#FDFDFD") + label(FILL)) },
  { file: "assets/staging/adaptive-icon-monochrome.png", width: ADAPTIVE, height: ADAPTIVE, alpha: true, body: tile(inset, inset, shown, mark("#FFFFFF") + label("#FFFFFF")) },
  // The launch screens: the rounded tile in the middle of Android 12's splash icon canvas, and iOS's image.
  { file: "assets/splash-icon.png", width: SPLASH, height: SPLASH, alpha: true, body: tile((SPLASH - LAUNCH_TILE * 4) / 2, (SPLASH - LAUNCH_TILE * 4) / 2, LAUNCH_TILE * 4, '<use href="#tile"/>') },
  ...[1, 2, 3].map((scale) => ({
    file: "assets/LaunchMark.imageset/LaunchMark" + (scale > 1 ? "@" + scale + "x" : "") + ".png",
    width: LAUNCH_TILE * scale,
    height: LAUNCH_TILE * scale,
    alpha: true,
    body: tile(0, 0, LAUNCH_TILE * scale, '<use href="#tile"/>'),
  })),
  // Google Play: a 512 icon as a 32-bit PNG, and a 1024 by 500 feature graphic with no alpha.
  { file: "store/play-icon.png", width: 512, height: 512, alpha: true, body: rect(512, 512, FILL) + tile(0, 0, 512, glow + mark("#FDFDFD")) },
  { file: "store/feature-graphic.png", width: 1024, height: 500, alpha: false, body: lockup(1024, 500, 3.5) },
]

/** The target's pixels as RGBA. */
export function render({ width, height, body, gray }) {
  const pixels = new Resvg(svg(width, height, body), { font: { loadSystemFonts: false } }).render().pixels
  if (gray) {
    for (let i = 0; i < pixels.length; i += 4) {
      const y = Math.round(0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2])
      pixels[i] = pixels[i + 1] = pixels[i + 2] = y
    }
  }
  return pixels
}

function encode(target, pixels) {
  const png = new PNG({ width: target.width, height: target.height })
  pixels.copy(png.data)
  return PNG.sync.write(png, { colorType: target.alpha ? 6 : 2, inputHasAlpha: true })
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rasters = {}
  for (const target of targets) {
    const png = encode(target, render(target))
    mkdirSync(dirname(join(app, target.file)), { recursive: true })
    writeFileSync(join(app, target.file), png)
    rasters[target.file] = sha256(png)
    console.log("wrote " + target.file)
  }
  const sources = Object.fromEntries([...MASTERS, "scripts/brand-assets.mjs"].map((file) => [file, sha256(readFileSync(join(app, file)))]))
  writeFileSync(join(app, "assets/brand-assets.json"), JSON.stringify({ sources, rasters }, null, 2) + "\n")
  console.log("wrote assets/brand-assets.json")
}

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { PNG } from "pngjs"
import config from "../app.config.ts"

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")

/** A PNG's size, bit depth and color type (2 is RGB, 6 is RGBA), from its header. */
function header(path: string) {
  const bytes = readFileSync(resolve(app, path))
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), depth: bytes[24], colorType: bytes[25] }
}

const RGB = 2
const RGBA = 6

test("every image app.config.ts names is committed", () => {
  const { light, dark, tinted } = config.ios?.icon as { light: string; dark: string; tinted: string }
  const { foregroundImage, backgroundImage, monochromeImage } = config.android?.adaptiveIcon ?? {}
  for (const path of [config.icon, light, dark, tinted, foregroundImage, backgroundImage, monochromeImage]) {
    assert.ok(path && existsSync(resolve(app, path)), String(path))
  }
})

test("the iOS icons are 1024 squares, opaque with no alpha channel but the dark one", () => {
  const { light, dark, tinted } = config.ios?.icon as { light: string; dark: string; tinted: string }
  assert.deepEqual(header(light), { width: 1024, height: 1024, depth: 8, colorType: RGB })
  assert.deepEqual(header(tinted), { width: 1024, height: 1024, depth: 8, colorType: RGB })
  assert.deepEqual(header(dark), { width: 1024, height: 1024, depth: 8, colorType: RGBA })
  const { data } = PNG.sync.read(readFileSync(resolve(app, tinted)))
  for (let i = 0; i < data.length; i += 4) {
    assert.ok(data[i] === data[i + 1] && data[i] === data[i + 2], "the tinted icon is in grays")
  }
})

test("Android's adaptive layers are one size, and the mark keeps to the 66 dp safe zone of 108", () => {
  const { foregroundImage = "", backgroundImage = "", monochromeImage = "" } = config.android?.adaptiveIcon ?? {}
  const { width, height } = header(backgroundImage)
  assert.equal(width, height)
  for (const layer of [foregroundImage, monochromeImage]) {
    assert.deepEqual(header(layer), { width, height, depth: 8, colorType: RGBA })
    const { data } = PNG.sync.read(readFileSync(resolve(app, layer)))
    const safe = (width * 33) / 108
    let farthest = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue
      const x = ((i / 4) % width) + 0.5 - width / 2
      const y = Math.floor(i / 4 / width) + 0.5 - width / 2
      farthest = Math.max(farthest, Math.hypot(x, y))
    }
    assert.ok(farthest <= safe, layer + " draws " + farthest.toFixed(1) + " px from the middle, past " + safe.toFixed(1))
  }
})

test("Google Play's icon is a 512 PNG of 32 bits, and its feature graphic 1024 by 500 with no alpha", () => {
  assert.deepEqual(header("store/play-icon.png"), { width: 512, height: 512, depth: 8, colorType: RGBA })
  assert.ok(statSync(resolve(app, "store/play-icon.png")).size <= 1024 * 1024)
  assert.deepEqual(header("store/feature-graphic.png"), { width: 1024, height: 500, depth: 8, colorType: RGB })
})

test("the iOS launch screen draws its mark at the size of the mark's image", () => {
  const storyboard = readFileSync(resolve(app, "assets/LaunchScreen.storyboard"), "utf8")
  const [, width, height] = storyboard.match(/<image name="LaunchMark" width="(\d+)" height="(\d+)"/) ?? []
  const image = header("assets/LaunchMark.imageset/LaunchMark.png")
  assert.deepEqual([Number(width), Number(height)], [image.width, image.height])
})

test("the vector master has its text outlined, and every raster matches it", () => {
  assert.doesNotMatch(readFileSync(resolve(app, "assets/brand-tile.svg"), "utf8"), /<text\b/)
  execFileSync(process.execPath, ["scripts/brand-assets.mjs", "--check"], { cwd: app, stdio: "pipe" })
})

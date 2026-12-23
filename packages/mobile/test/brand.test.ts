import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { inflateSync } from "node:zlib"
import config, { VARIANTS } from "../app.config.ts"

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..")

/** A PNG's size, bit depth and color type (2 is RGB, 6 is RGBA), from its header. */
function header(path: string) {
  const bytes = readFileSync(resolve(app, path))
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    depth: bytes[24],
    colorType: bytes[25],
  }
}

const RGB = 2
const RGBA = 6

/** A PNG's pixels, for the 8-bit RGB or RGBA images without interlacing that scripts/brand-assets.mjs writes. CI runs
 * these tests with no install, so they decode with node:zlib rather than a PNG package. */
function pixels(path: string) {
  const bytes = readFileSync(resolve(app, path))
  const { width, height, colorType } = header(path)
  const idat: Buffer[] = []
  for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at) + 12) {
    if (bytes.toString("latin1", at + 4, at + 8) === "IDAT")
      idat.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)))
  }
  const raw = inflateSync(Buffer.concat(idat))
  const channels = colorType === RGBA ? 4 : 3
  const stride = width * channels
  const data = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const left = x >= channels ? data[at - channels] : 0
      const up = y > 0 ? data[at - stride] : 0
      const corner = x >= channels && y > 0 ? data[at - stride - channels] : 0
      const p = left + up - corner
      const paeth =
        Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner)
          ? left
          : Math.abs(p - up) <= Math.abs(p - corner)
          ? up
          : corner
      data[at] = raw[y * (stride + 1) + 1 + x] + [0, left, up, (left + up) >> 1, paeth][filter]
    }
  }
  return { width, channels, data }
}

const sha256 = (path: string) =>
  createHash("sha256")
    .update(readFileSync(resolve(app, path)))
    .digest("hex")

test("every image app.config.ts names is committed, for each build", () => {
  const { light, dark, tinted } = config.ios?.icon as {
    light: string
    dark: string
    tinted: string
  }
  const { foregroundImage, backgroundImage, monochromeImage } = config.android?.adaptiveIcon ?? {}
  const named = [
    config.icon,
    light,
    dark,
    tinted,
    foregroundImage,
    backgroundImage,
    monochromeImage,
  ]
  for (const path of [
    ...named,
    ...Object.values(VARIANTS).flatMap(({ icons }) => Object.values(icons)),
  ]) {
    assert.ok(path && existsSync(resolve(app, path)), String(path))
  }
})

test("each build has its own icons", () => {
  const [staging, production] = [VARIANTS.staging, VARIANTS.production]
  for (const kind of Object.keys(staging.icons) as (keyof typeof staging.icons)[]) {
    assert.notEqual(sha256(staging.icons[kind]), sha256(production.icons[kind]), kind)
  }
})

test("the iOS icons are 1024 squares, opaque with no alpha channel but the dark one", () => {
  for (const { icons } of Object.values(VARIANTS)) {
    const { light, dark, tinted } = icons
    assert.deepEqual(header(light), { width: 1024, height: 1024, depth: 8, colorType: RGB })
    assert.deepEqual(header(tinted), { width: 1024, height: 1024, depth: 8, colorType: RGB })
    assert.deepEqual(header(dark), { width: 1024, height: 1024, depth: 8, colorType: RGBA })
    const { data, channels } = pixels(tinted)
    for (let i = 0; i < data.length; i += channels) {
      assert.ok(data[i] === data[i + 1] && data[i] === data[i + 2], tinted + " is in grays")
    }
  }
})

test("Android's adaptive layers are one size, and the mark keeps to the 66 dp safe zone of 108", () => {
  for (const { icons } of Object.values(VARIANTS)) {
    const { width, height } = header(icons.background)
    assert.equal(width, height)
    for (const layer of [icons.foreground, icons.monochrome]) {
      assert.deepEqual(header(layer), { width, height, depth: 8, colorType: RGBA })
      const { data } = pixels(layer)
      const safe = (width * 33) / 108
      let farthest = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue
        const x = ((i / 4) % width) + 0.5 - width / 2
        const y = Math.floor(i / 4 / width) + 0.5 - width / 2
        farthest = Math.max(farthest, Math.hypot(x, y))
      }
      assert.ok(
        farthest <= safe,
        layer + " draws " + farthest.toFixed(1) + " px from the middle, past " + safe.toFixed(1),
      )
    }
  }
})

test("Google Play's icon is a 512 PNG of 32 bits, and its feature graphic 1024 by 500 with no alpha", () => {
  assert.deepEqual(header("store/play-icon.png"), {
    width: 512,
    height: 512,
    depth: 8,
    colorType: RGBA,
  })
  assert.ok(statSync(resolve(app, "store/play-icon.png")).size <= 1024 * 1024)
  assert.deepEqual(header("store/feature-graphic.png"), {
    width: 1024,
    height: 500,
    depth: 8,
    colorType: RGB,
  })
})

test("the iOS launch screen draws its mark at the size of the mark's image", () => {
  const storyboard = readFileSync(resolve(app, "assets/LaunchScreen.storyboard"), "utf8")
  const [, width, height] =
    storyboard.match(/<image name="LaunchMark" width="(\d+)" height="(\d+)"/) ?? []
  const image = header("assets/LaunchMark.imageset/LaunchMark.png")
  assert.deepEqual([Number(width), Number(height)], [image.width, image.height])
})

test("the vector masters have their text outlined, and every raster is the one rendered from them", () => {
  for (const master of ["assets/brand-tile.svg", "assets/staging/staging-band.svg"]) {
    const svg = readFileSync(resolve(app, master), "utf8")
    assert.doesNotMatch(svg, /<text\b/, master)
    for (const [, d] of svg.matchAll(/\bd="([^"]*)"/g)) {
      assert.match(
        d,
        /^[MmLlHhVvCcSsQqTtAaZz\d\s.,-]*$/,
        master + " has a path that isn't all path data",
      )
    }
  }
  const { sources, rasters } = JSON.parse(
    readFileSync(resolve(app, "assets/brand-assets.json"), "utf8"),
  ) as Record<string, Record<string, string>>
  for (const [path, hash] of Object.entries({ ...sources, ...rasters })) {
    assert.equal(
      sha256(path),
      hash,
      path + " changed since the last render: run pnpm brand:render and commit what it writes",
    )
  }
})

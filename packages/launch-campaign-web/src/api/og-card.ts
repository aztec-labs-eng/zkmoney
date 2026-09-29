// The invite link's OpenGraph card: the campaign's reserved-tag card (TagCardFace in
// src/components/TagCard.tsx, .lcw-tagcard in src/app.css) drawn server-side. Text is set from
// the campaign's own Sen font as glyph outlines, so the tag is spelled exactly and the output does
// not depend on the host's fonts.

import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Resvg, initWasm } from "@resvg/resvg-wasm"
import { create, type Font } from "fontkit"
import { OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH } from "../../lib/invite/constants"
import { debugLog } from "./log"

/** Package-relative runtime assets; scripts/build-api-lambda.ts copies each to the same path. */
export const OG_CARD_ASSETS = {
  background: "lib/invite/og-card-background.jpg",
  font: "src/assets/fonts/Sen-latin.woff2",
  wasm: "node_modules/@resvg/resvg-wasm/index_bg.wasm",
}

// The card is laid out in the campaign card's CSS pixels (414 wide) and scaled to the OG size.
const CARD_WIDTH = 414
const CARD_HEIGHT = (CARD_WIDTH * OG_IMAGE_HEIGHT) / OG_IMAGE_WIDTH
const HEAD_TOP = 0.14 * CARD_HEIGHT
const HEAD_GAP = 12
const LABEL = { text: "I reserved my zk.money tag", size: 13 }
const PILL = { size: 18, padX: 28, padY: 9, border: 1, radius: 22.6, shadowX: -1.5, shadowBlur: 24 }
const BACKDROP_BLUR = 4
// Long tags shrink the pill to keep this margin on each side.
const PILL_MARGIN = 20
const MUTED = "#bfc2d7"

async function readAsset(path: string): Promise<Uint8Array> {
  // Source layout (tests, the vite dev server) first; the Lambda bundle runs from its root, where
  // import.meta may not survive bundling.
  const roots = [process.cwd(), join(process.cwd(), "packages/launch-campaign-web")]
  try {
    roots.unshift(fileURLToPath(new URL("../..", import.meta.url)))
  } catch {
    // bundled runtime; the cwd roots cover it
  }
  for (const root of roots) {
    try {
      return await readFile(join(root, path))
    } catch {
      // try the next layout
    }
  }
  throw new Error(`OG card asset ${path} not found under: ${roots.join(", ")}`)
}

interface Renderer {
  background: string
  medium: Font
  semibold: Font
  regular: Font
}

let renderer: Promise<Renderer> | undefined

function loadRenderer(): Promise<Renderer> {
  renderer ??= (async () => {
    const [background, woff2, wasm] = await Promise.all(
      [OG_CARD_ASSETS.background, OG_CARD_ASSETS.font, OG_CARD_ASSETS.wasm].map(readAsset),
    )
    await initWasm(wasm)
    // fontkit instances variable fonts only from plain sfnt data, not WOFF2. Loaded here because the
    // decoder starts its own wasm runtime on import.
    const { default: decompressWoff2 } = await import("wawoff2/decompress.js")
    const sen = create(Buffer.from(await decompressWoff2(woff2))) as Font
    return {
      background: `data:image/jpeg;base64,${Buffer.from(background).toString("base64")}`,
      regular: sen.getVariation({ wght: 400 }),
      medium: sen.getVariation({ wght: 500 }),
      semibold: sen.getVariation({ wght: 600 }),
    }
  })()
  return renderer
}

/** Outlines of `text` with its baseline start at the origin, in font units (y up). */
function shape(font: Font, text: string): { d: string; advance: number } {
  const run = font.layout(text)
  let x = 0
  let d = ""
  run.glyphs.forEach((glyph, i) => {
    const position = run.positions[i]
    d += glyph.path.translate(x + position.xOffset, position.yOffset).toSVG()
    x += position.xAdvance
  })
  return { d, advance: x }
}

function textPath(font: Font, d: string, size: number, x: number, baseline: number, fill: string) {
  const k = size / font.unitsPerEm
  return `<path fill="${fill}" transform="translate(${x} ${baseline}) scale(${k} ${-k})" d="${d}"/>`
}

/** Blink's line-height: normal box, with ascent and descent rounded to whole pixels. */
function lineBox(font: Font, size: number): { ascent: number; height: number } {
  const ascent = Math.round((font.ascent / font.unitsPerEm) * size)
  return { ascent, height: ascent + Math.round((-font.descent / font.unitsPerEm) * size) }
}

interface Box {
  x: number
  y: number
  w: number
  h: number
}

function inset({ x, y, w, h }: Box, d: number): Box {
  return { x: x + d, y: y + d, w: w - 2 * d, h: h - 2 * d }
}

function rect({ x, y, w, h }: Box, r: number, attrs: string): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" ${attrs}/>`
}

function roundedRectPath({ x, y, w, h }: Box, r: number): string {
  return (
    `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}` +
    `A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}` +
    `V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
  )
}

function blurFilter(id: string, { x, y, w, h }: Box, sigma: number): string {
  return (
    `<filter id="${id}" filterUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" ` +
    `height="${h}"><feGaussianBlur stdDeviation="${sigma}"/></filter>`
  )
}

/** The pill's scale: 1 unless the tag needs it narrower to fit the card. */
export function pillScale(pillWidth: number): number {
  return Math.min(1, (CARD_WIDTH - 2 * PILL_MARGIN) / pillWidth)
}

export async function ogCardSvg(handle: string): Promise<string> {
  const { background, regular, medium, semibold } = await loadRenderer()

  const label = shape(medium, LABEL.text)
  const labelLine = lineBox(medium, LABEL.size)
  const labelX = (CARD_WIDTH - (label.advance / medium.unitsPerEm) * LABEL.size) / 2

  const tag = shape(semibold, `@${handle}`)
  const domain = shape(regular, ".zk.money")
  const tagWidth = (tag.advance / semibold.unitsPerEm) * PILL.size
  const domainWidth = (domain.advance / regular.unitsPerEm) * PILL.size
  const pillLine = lineBox(semibold, PILL.size)
  const fullWidth = 2 * (PILL.border + PILL.padX) + tagWidth + domainWidth
  const fullHeight = 2 * (PILL.border + PILL.padY) + pillLine.height
  const s = pillScale(fullWidth)
  const pillTop = HEAD_TOP + labelLine.height + HEAD_GAP
  const pill: Box = {
    x: (CARD_WIDTH - fullWidth * s) / 2,
    y: pillTop + ((1 - s) * fullHeight) / 2,
    w: fullWidth * s,
    h: fullHeight * s,
  }
  const r = Math.min(PILL.radius, fullHeight / 2) * s
  const b = PILL.border * s
  const padding = inset(pill, b)
  const textX = pill.x + (PILL.border + PILL.padX) * s
  const baseline = pill.y + (PILL.border + PILL.padY + pillLine.ascent) * s
  const shadowSigma = (PILL.shadowBlur / 2) * s
  const shadowArea = inset(pill, -(3 * shadowSigma + Math.abs(PILL.shadowX * s)))
  const { x: sx, y: sy, w: sw, h: sh } = shadowArea
  const shadowPath =
    `M${sx} ${sy}h${sw}v${sh}h${-sw}Z` +
    roundedRectPath({ ...padding, x: padding.x + PILL.shadowX * s }, r - b)

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
      `width="${OG_IMAGE_WIDTH}" height="${OG_IMAGE_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">`,
    "<defs>",
    `<image id="bg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" ` +
      `preserveAspectRatio="xMidYMid slice" xlink:href="${background}"/>`,
    `<clipPath id="pill">${rect(pill, r, "")}</clipPath>`,
    `<clipPath id="padding">${rect(padding, r - b, "")}</clipPath>`,
    blurFilter("backdrop", inset(pill, -3 * BACKDROP_BLUR), BACKDROP_BLUR),
    blurFilter("shadow", shadowArea, shadowSigma),
    "</defs>",
    `<use xlink:href="#bg"/>`,
    textPath(medium, label.d, LABEL.size, labelX, HEAD_TOP + labelLine.ascent, MUTED),
    // The pill in CSS paint order: backdrop-filter, background, inset box-shadow, border, text.
    `<g clip-path="url(#pill)"><use xlink:href="#bg" filter="url(#backdrop)"/></g>`,
    rect(pill, r, `fill="rgb(20,20,24)" fill-opacity="0.55"`),
    `<g clip-path="url(#padding)"><path fill="#fff" fill-opacity="0.18" fill-rule="evenodd" ` +
      `filter="url(#shadow)" d="${shadowPath}"/></g>`,
    rect(
      inset(pill, b / 2),
      r - b / 2,
      `fill="none" stroke="#fff" stroke-opacity="0.12" stroke-width="${b}"`,
    ),
    textPath(semibold, tag.d, PILL.size * s, textX, baseline, "#fff"),
    textPath(regular, domain.d, PILL.size * s, textX + tagWidth * s, baseline, MUTED),
    "</svg>",
  ].join("\n")
}

/** The handle's card as a 1200x630 PNG. */
export async function renderOgCard(handle: string): Promise<Uint8Array> {
  const started = Date.now()
  const svg = await ogCardSvg(handle)
  const png = new Resvg(svg, { fitTo: { mode: "original" } }).render().asPng()
  debugLog("og card for @%s rendered (%d bytes, %dms)", handle, png.length, Date.now() - started)
  return png
}

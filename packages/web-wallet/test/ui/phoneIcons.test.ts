import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { phoneIcons, type IconGlyph, type IconShape } from "@obsidion/design-core/icons"

const folder = join(dirname(fileURLToPath(import.meta.url)), "../../src/assets/phone")
/** DepositArt's illustration, which is no glyph. */
const art = "deposit-token.svg"

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]

/** The glyph an exported SVG draws: its view box, its paths, and the group transform around them. */
function drawn(svg: string) {
  const viewBox = attribute(/<svg[^>]*>/.exec(svg)![0], "viewBox")
  const paths = [...svg.matchAll(/<path[^>]*>/g)].map(([tag]) => attribute(tag, "d"))
  const transform = [...svg.matchAll(/<g[^>]*>/g)]
    .map(([tag]) => attribute(tag, "transform"))
    .find(Boolean)
  const clips = [...svg.matchAll(/<rect[^>]*>/g)].map(
    ([tag]) => `0 0 ${attribute(tag, "width")} ${attribute(tag, "height")}`,
  )
  return { viewBox, paths, transform, clips }
}

function expected(glyph: IconGlyph) {
  const group = glyph.shapes?.[0] as IconShape | undefined
  return {
    viewBox: glyph.viewBox,
    paths: group ? (group[2] ?? []).map(([, attributes]) => attributes.d) : glyph.paths,
    transform: group?.[1].transform,
  }
}

describe("the phone glyphs", () => {
  const files = readdirSync(folder).filter((file) => file.endsWith(".svg") && file !== art)

  it("are @obsidion/design-core's, every one", () => {
    expect(files.map((file) => file.replace(/\.svg$/, "")).sort()).toEqual(
      Object.keys(phoneIcons).sort(),
    )
  })

  it.each(files)("%s draws design-core's glyph", (file) => {
    const { clips, ...svg } = drawn(readFileSync(join(folder, file), "utf8"))
    const name = file.replace(/\.svg$/, "") as keyof typeof phoneIcons
    expect(svg).toEqual(expected(phoneIcons[name]))
    for (const clip of clips) expect(clip).toBe(svg.viewBox)
  })
})

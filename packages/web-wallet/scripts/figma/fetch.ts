/**
 * Saves Figma frames for design-to-code work in one pass over the REST API: a 2x render, a text spec
 * of layout, color and type, its icons as SVG, and its bitmap fills. The Figma MCP seat has a small call limit.
 *
 *   FIGMA_TOKEN=... node scripts/figma/fetch.ts --file KEY --node 13261:2008 --node 13261:3941
 *
 * Output goes to ~/.cache/figma/KEY by default. Cached frames, renders and icons cost no API calls.
 */
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

type Color = { r: number; g: number; b: number; a: number }
type Paint = {
  type: string
  visible?: boolean
  opacity?: number
  color?: Color
  gradientStops?: { color: Color; position: number }[]
  imageRef?: string
  scaleMode?: string
}
type Box = { x: number; y: number; width: number; height: number }
export type FigmaNode = {
  id: string
  name: string
  type: string
  visible?: boolean
  opacity?: number
  characters?: string
  absoluteBoundingBox?: Box | null
  fills?: Paint[]
  strokes?: Paint[]
  strokeWeight?: number
  cornerRadius?: number
  rectangleCornerRadii?: number[]
  layoutMode?: string
  itemSpacing?: number
  paddingTop?: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
  primaryAxisAlignItems?: string
  counterAxisAlignItems?: string
  effects?: {
    type: string
    visible?: boolean
    radius?: number
    color?: Color
    offset?: { x: number; y: number }
  }[]
  style?: {
    fontFamily?: string
    fontWeight?: number
    fontSize?: number
    lineHeightPx?: number
    letterSpacing?: number
    textAlignHorizontal?: string
  }
  children?: FigmaNode[]
}

const round = (n: number) => Math.round(n * 100) / 100

export function hex({ r, g, b, a }: Color, opacity = 1) {
  const byte = (v: number) =>
    Math.round(v * 255)
      .toString(16)
      .padStart(2, "0")
  const alpha = round(a * opacity)
  return `#${byte(r)}${byte(g)}${byte(b)}${alpha < 1 ? `/${alpha}` : ""}`
}

function paints(list: Paint[] | undefined) {
  return (list ?? [])
    .filter((p) => p.visible !== false)
    .map((p) => {
      if (p.type === "SOLID" && p.color) return hex(p.color, p.opacity)
      if (p.gradientStops) {
        const stops = p.gradientStops.map((s) => `${hex(s.color)}@${round(s.position)}`).join(",")
        return `${p.type.replace("GRADIENT_", "").toLowerCase()}(${stops})`
      }
      if (p.type === "IMAGE") return `image(${p.imageRef} ${p.scaleMode})`
      return p.type.toLowerCase()
    })
}

/** One line per visible node, indented by depth, positions relative to the frame. */
export function frameSpec(frame: FigmaNode) {
  const origin = frame.absoluteBoundingBox ?? { x: 0, y: 0 }
  const lines: string[] = []
  const walk = (node: FigmaNode, depth: number) => {
    if (node.visible === false) return
    const box = node.absoluteBoundingBox
    const parts = [`${node.type} ${node.id} "${node.name}"`]
    if (box)
      parts.push(
        `@${round(box.x - origin.x)},${round(box.y - origin.y)} ${round(box.width)}x${round(
          box.height,
        )}`,
      )
    if (node.layoutMode && node.layoutMode !== "NONE") {
      const pad = [node.paddingTop, node.paddingRight, node.paddingBottom, node.paddingLeft].map(
        (v) => v ?? 0,
      )
      parts.push(
        `${node.layoutMode.toLowerCase()} gap=${node.itemSpacing ?? 0} pad=${pad.join(",")} align=${
          node.primaryAxisAlignItems ?? "MIN"
        }/${node.counterAxisAlignItems ?? "MIN"}`,
      )
    }
    const fill = paints(node.fills)
    if (fill.length) parts.push(`fill=${fill.join("+")}`)
    const stroke = paints(node.strokes)
    if (stroke.length) parts.push(`stroke=${stroke.join("+")}w${node.strokeWeight ?? 1}`)
    if (node.rectangleCornerRadii) parts.push(`r=${node.rectangleCornerRadii.join(",")}`)
    else if (node.cornerRadius) parts.push(`r=${node.cornerRadius}`)
    if (node.opacity !== undefined && node.opacity < 1) parts.push(`op=${round(node.opacity)}`)
    for (const e of node.effects ?? []) {
      if (e.visible === false) continue
      const offset = e.offset ? ` ${e.offset.x},${e.offset.y}` : ""
      parts.push(
        `${e.type.toLowerCase()}(${e.radius ?? 0}${offset}${e.color ? ` ${hex(e.color)}` : ""})`,
      )
    }
    if (node.style) {
      const s = node.style
      parts.push(
        `font=${s.fontFamily} ${s.fontWeight} ${s.fontSize}/${round(
          s.lineHeightPx ?? 0,
        )} ls=${round(s.letterSpacing ?? 0)} ${s.textAlignHorizontal?.toLowerCase() ?? ""}`.trim(),
      )
    }
    if (node.characters !== undefined) parts.push(JSON.stringify(node.characters))
    if (isIcon(node)) parts.push(`svg=icons/${iconFile(node)}.svg`)
    lines.push(`${"  ".repeat(depth)}${parts.join(" ")}`)
    if (isIcon(node)) return
    for (const child of node.children ?? []) walk(child, depth + 1)
  }
  walk(frame, 0)
  return `${lines.join("\n")}\n`
}

/** A small component instance, exported as SVG rather than described. */
export const isIcon = (node: FigmaNode) =>
  node.type === "INSTANCE" &&
  !!node.absoluteBoundingBox &&
  node.absoluteBoundingBox.width <= 64 &&
  node.absoluteBoundingBox.height <= 64

/** Per instance: instances of one name can differ in variant or overrides. */
const iconFile = (node: FigmaNode) => `${fileName(node.name)}-${fileName(node.id)}`

/** Icon ids by file name. */
export function icons(node: FigmaNode, found = new Map<string, string>()) {
  if (node.visible === false) return found
  if (isIcon(node)) {
    found.set(iconFile(node), node.id)
    return found
  }
  for (const child of node.children ?? []) icons(child, found)
  return found
}

export function imageRefs(node: FigmaNode, refs = new Set<string>()) {
  if (node.visible === false) return refs
  for (const p of node.fills ?? [])
    if (p.type === "IMAGE" && p.imageRef && p.visible !== false) refs.add(p.imageRef)
  for (const child of node.children ?? []) imageRefs(child, refs)
  return refs
}

export const fileName = (name: string) =>
  name
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  )

async function main() {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      node: { type: "string", multiple: true },
      out: { type: "string" },
      scale: { type: "string", default: "2" },
    },
  })
  if (!values.file || !values.node?.length) {
    throw new Error(
      "Usage: node scripts/figma/fetch.ts --file KEY --node ID [--node ID ...] [--out DIR] [--scale 2]",
    )
  }
  const file = values.file
  // Shared by every checkout and agent, so a frame costs API calls once.
  const out = path.resolve(values.out ?? path.join(homedir(), ".cache/figma", file))
  await mkdir(path.join(out, "images"), { recursive: true })
  await mkdir(path.join(out, "icons"), { recursive: true })
  let calls = 0
  const api = async (route: string) => {
    const token = process.env.FIGMA_TOKEN
    if (!token) throw new Error(`Not cached in ${out}. Set FIGMA_TOKEN to fetch it.`)
    calls++
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(`https://api.figma.com/v1/${route}`, {
        headers: { "X-Figma-Token": token },
      })
      if (response.ok) return response.json()
      // A View seat's limit is a few calls a month and is shared by every agent using the token.
      const wait = Number(response.headers.get("retry-after") ?? 0)
      if (response.status !== 429 || attempt === 4 || wait > 300) {
        throw new Error(`Figma ${route.split("?")[0]}: ${response.status}, retry after ${wait}s`)
      }
      process.stderr.write(`Figma rate limit; retrying in ${wait || 30}s\n`)
      await new Promise((resolve) => setTimeout(resolve, (wait || 30) * 1000))
    }
  }
  const download = async (url: string | null | undefined, target: string) => {
    if (!url) throw new Error(`Figma returned no URL for ${target}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Download ${target}: ${response.status}`)
    // A file in the cache counts as complete, so it appears only once written.
    const temp = `${target}.${process.pid}`
    await writeFile(temp, Buffer.from(await response.arrayBuffer()))
    await rename(temp, target)
  }

  const nodesFile = path.join(out, "nodes.json")
  const readNodes = async (): Promise<Record<string, { document: FigmaNode }>> =>
    (await exists(nodesFile)) ? JSON.parse(await readFile(nodesFile, "utf8")).nodes : {}
  const cached = await readNodes()
  const missing = values.node.filter((id) => !cached[id])
  if (missing.length) {
    const fetched = (await api(`files/${file}/nodes?ids=${missing.join(",")}`)).nodes
    // Re-read: another agent may have added frames during the fetch.
    Object.assign(cached, await readNodes(), fetched)
    const temp = `${nodesFile}.${process.pid}`
    await writeFile(temp, JSON.stringify({ nodes: cached }))
    await rename(temp, nodesFile)
  }

  const frames = values.node.map((id) => {
    const frame = cached[id]?.document
    if (!frame) throw new Error(`No node ${id} in file ${file}`)
    return { id, frame, base: path.join(out, `${fileName(frame.name)}-${fileName(id)}`) }
  })
  const refs = new Set<string>()
  const iconIds = new Map<string, string>()
  for (const { frame, base } of frames) {
    await writeFile(`${base}.spec.txt`, frameSpec(frame))
    imageRefs(frame, refs)
    icons(frame, iconIds)
  }

  // Downloads start after the last API call, so a failed one cannot cut those calls short.
  const jobs: [string | null | undefined, string][] = []
  const unrendered = []
  const png = (base: string) => `${base}@${values.scale}x.png`
  for (const f of frames) if (!(await exists(png(f.base)))) unrendered.push(f)
  if (unrendered.length) {
    const ids = unrendered.map((f) => f.id).join(",")
    const renders = await api(`images/${file}?ids=${ids}&format=png&scale=${values.scale}`)
    for (const f of unrendered) jobs.push([renders.images[f.id], png(f.base)])
  }
  const newRefs = []
  for (const ref of refs) if (!(await exists(path.join(out, "images", ref)))) newRefs.push(ref)
  if (newRefs.length) {
    const fills = await api(`files/${file}/images`)
    for (const ref of newRefs) {
      jobs.push([fills.meta?.images?.[ref], path.join(out, "images", ref)])
    }
  }
  const newIcons = []
  for (const [name, id] of iconIds)
    if (!(await exists(path.join(out, "icons", `${name}.svg`)))) newIcons.push([name, id])
  if (newIcons.length) {
    const svgs = await api(
      `images/${file}?ids=${newIcons.map(([, id]) => id).join(",")}&format=svg`,
    )
    for (const [name, id] of newIcons)
      jobs.push([svgs.images[id], path.join(out, "icons", `${name}.svg`)])
  }
  await Promise.all(jobs.map(([url, target]) => download(url, target)))
  for (const { id, frame, base } of frames)
    process.stdout.write(`${id} ${frame.name}: ${png(base)} ${base}.spec.txt\n`)
  process.stdout.write(
    `${iconIds.size} icons in icons/, ${refs.size} bitmap fills in images/, ${calls} API calls\n`,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`)
    process.exitCode = 1
  })
}

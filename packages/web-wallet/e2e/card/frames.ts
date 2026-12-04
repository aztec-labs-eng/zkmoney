/**
 * The diagram frames of a flow: Excalidraw scenes of its sequence, rendered to PNG with the Excalidraw CLI of
 * mcp-excalidraw-server. Frame 0 shows the actors, frame k + 1 shows step k as the current step, and the last frame
 * shows every step. All frames of a flow have one size.
 */
import { execFile } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { ACTORS, type SequenceFlow } from "./sequences"

const run = promisify(execFile)

const EXCALIDRAW_CLI = ["-y", "mcp-excalidraw-server@2.1.2", "render"]
const LANE = 250
const BOX_W = 200
const BOX_H = 64
const ROW = 64
/** The top of the actor boxes, below the title and a caption of CAPTION_LINES lines. */
const CAPTION_LINES = 2
const CAPTION_FONT = 19
const TOP = 76 + CAPTION_LINES * 1.25 * CAPTION_FONT + 18
const LEFT = 30
const INK = "#1e1e1e"
const PAST = "#868e96"
const ACCENT = "#1971c2"
const OK = "#2f9e44"
const NO = "#e03131"
/** The width of one character, as a share of the font size, for the hand-drawn font. */
const CHAR = 0.52

type Element = Record<string, unknown>

/** A stable seed for the hand-drawn strokes, so each render of a frame looks the same. */
function seed(id: string): number {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 2 ** 31
  return hash
}

function element(type: string, id: string, props: Element): Element {
  return {
    id,
    type,
    seed: seed(id),
    roughness: 1,
    strokeWidth: 2,
    angle: 0,
    fillStyle: "solid",
    strokeStyle: "solid",
    opacity: 100,
    backgroundColor: "transparent",
    strokeColor: INK,
    ...props,
  }
}

function text(
  id: string,
  x: number,
  y: number,
  value: string,
  fontSize = 16,
  color = INK,
  center = false,
): Element {
  const lines = value.split("\n")
  const width = Math.max(...lines.map((line) => line.length)) * CHAR * fontSize
  return element("text", id, {
    x: center ? x - width / 2 : x,
    y,
    width,
    height: lines.length * 1.25 * fontSize,
    text: value,
    originalText: value,
    fontSize,
    fontFamily: 1,
    strokeColor: color,
    textAlign: "left",
    verticalAlign: "top",
  })
}

/** Breaks `value` into lines of at most `max` characters, at spaces. */
export function wrap(value: string, max: number): string[] {
  const lines: string[] = []
  for (const word of value.split(" ")) {
    const last = lines.at(-1)
    if (last !== undefined && `${last} ${word}`.length <= max)
      lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  return lines
}

/** The Excalidraw scene of `flow` with step `upto` current. `upto` -1 shows the actors only. */
export function scene(flow: SequenceFlow, upto: number, final = false) {
  const { lanes, steps } = flow
  const cx = Object.fromEntries(
    lanes.map((key, i) => [key, LEFT + i * LANE + BOX_W / 2]),
  ) as Record<string, number>
  const width = LEFT * 2 + (lanes.length - 1) * LANE + BOX_W
  const firstRow = TOP + BOX_H + 50
  const bottom = firstRow + steps.length * ROW
  const elements: Element[] = [
    element("rectangle", "bg", {
      x: 0,
      y: 0,
      width,
      height: bottom + 30,
      strokeColor: "transparent",
      backgroundColor: "#ffffff",
      roughness: 0,
    }),
    text("title", LEFT, 24, flow.title, 28),
  ]
  for (const key of lanes) {
    const { name, sub } = ACTORS[key]
    const wallet = key === "W"
    elements.push(
      element("line", `life-${key}`, {
        x: cx[key],
        y: TOP + BOX_H,
        width: 0,
        height: bottom - TOP - BOX_H,
        points: [
          [0, 0],
          [0, bottom - TOP - BOX_H],
        ],
        strokeColor: "#ced4da",
        strokeStyle: "dashed",
        strokeWidth: 1.5,
      }),
      element("rectangle", `box-${key}`, {
        x: cx[key]! - BOX_W / 2,
        y: TOP,
        width: BOX_W,
        height: BOX_H,
        strokeColor: wallet ? ACCENT : "#495057",
        backgroundColor: wallet ? "#e3f2fd" : "#f1f3f5",
        roundness: { type: 3 },
      }),
      text(`name-${key}`, cx[key]!, TOP + 10, name, 20, INK, true),
      text(`sub-${key}`, cx[key]!, TOP + 37, `(${sub})`, 14, "#495057", true),
    )
  }
  steps.slice(0, upto + 1).forEach((step, i) => {
    const current = i === upto && !final
    const y = firstRow + i * ROW + 34
    let color = step.outcome === "ok" ? OK : step.outcome === "no" ? NO : current ? ACCENT : PAST
    if (step.outcome && !current && !final) color = PAST
    const labelColor = (current || final || step.outcome) && color !== PAST ? INK : "#495057"
    if (current) {
      elements.push(
        element("rectangle", `band-${i}`, {
          x: 6,
          y: y - 36,
          width: width - 12,
          height: ROW - 4,
          strokeColor: "transparent",
          backgroundColor: "#fff3bf",
          roughness: 0,
        }),
      )
    }
    const x0 = cx[step.from]!
    if (step.kind === "note" || !step.to) {
      elements.push(
        element("rectangle", `note-${i}`, {
          x: x0 - 95,
          y: y - 26,
          width: 190,
          height: 40,
          strokeColor: color,
          backgroundColor: current ? "#fff9db" : "#ffffff",
          roundness: { type: 3 },
        }),
        text(`nl-${i}`, x0, y - 16, step.label, 15, labelColor, true),
      )
      return
    }
    const x1 = cx[step.to]!
    const direction = x1 > x0 ? 1 : -1
    const length = x1 - x0 - direction * 8
    elements.push(
      element("arrow", `arr-${i}`, {
        x: x0 + direction * 4,
        y,
        width: Math.abs(length),
        height: 0,
        points: [
          [0, 0],
          [length, 0],
        ],
        strokeColor: color,
        strokeWidth: current ? 2.5 : 2,
        strokeStyle: step.kind === "ret" ? "dashed" : "solid",
        endArrowhead: "arrow",
        roughness: 0.6,
      }),
    )
    const fontSize = step.label.length * CHAR * 16 < Math.abs(x1 - x0) - 16 ? 16 : 14
    elements.push(text(`al-${i}`, (x0 + x1) / 2, y - 25, step.label, fontSize, labelColor, true))
  })
  const caption = final
    ? `All ${steps.length} steps.`
    : upto < 0
    ? "Actors of the flow."
    : `${upto + 1}/${steps.length}  ${steps[upto]!.caption}`
  const lines = wrap(caption, Math.floor((width - 2 * LEFT) / (CHAR * CAPTION_FONT)))
  if (lines.length > CAPTION_LINES) {
    throw new Error(
      `The caption of "${flow.key}" step ${upto + 1} needs ${
        lines.length
      } lines; shorten it to ${CAPTION_LINES}.`,
    )
  }
  elements.push(text("caption", LEFT, 72, lines.join("\n"), CAPTION_FONT, ACCENT))
  return {
    type: "excalidraw",
    version: 2,
    source: "card-recordings",
    elements,
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  }
}

/** Runs `work` on each item, at most `limit` at a time. */
async function inPool<T>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item)
    }),
  )
}

/**
 * Writes the frames of `flow` to `<dir>/<flow>/fNN.png` and gives their paths in order: the actors, one frame for each
 * step, and the final frame.
 */
export async function renderFrames(flow: SequenceFlow, dir: string): Promise<string[]> {
  const frameDir = join(dir, flow.key)
  mkdirSync(frameDir, { recursive: true })
  const scenes = [
    scene(flow, -1),
    ...flow.steps.map((_, i) => scene(flow, i)),
    scene(flow, flow.steps.length - 1, true),
  ]
  const pngs = scenes.map((_, i) => join(frameDir, `f${String(i).padStart(2, "0")}.png`))
  await inPool(
    scenes.map((s, i) => ({ s, i })),
    8,
    async ({ s, i }) => {
      const source = join(frameDir, `f${String(i).padStart(2, "0")}.excalidraw`)
      writeFileSync(source, JSON.stringify(s))
      await run("npx", [...EXCALIDRAW_CLI, source, "--scale", "1", "--out", pngs[i]!], {
        timeout: 120_000,
      })
    },
  )
  return pngs
}

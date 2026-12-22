import { mkdirSync, writeFileSync } from "node:fs"
import { basename } from "node:path"
import { performance } from "node:perf_hooks"
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest"
import { diff, snapshot } from "./spans.js"
import type { LightWorld } from "./snapshots.js"

const bootMs = performance.now()
const { startWorld } = await import("./world.js")
const importsMs = performance.now() - bootMs

const t0 = performance.now()
const world = await startWorld()
const { l1, node, nodeUrl } = world

process.env.AZTEC_NODE_URL = nodeUrl
process.env.SANDBOX_L1_RPC_URL = l1.url
process.env.L1_RPC_URL = l1.url
const constants = await import("@obsidion/core/constants")
;(constants.L1_RPC_URL as { LOCAL: string }).LOCAL = l1.url
;(globalThis as { __lightNode?: unknown }).__lightNode = node
;(globalThis as { __lightWorld?: LightWorld }).__lightWorld = world
const startMs = performance.now() - t0
console.log(
  `[light-node] imports ${Math.round(importsMs)}ms, world ${Math.round(startMs)}ms`,
  world.timings,
)

interface Segment {
  name: string
  wallMs: number
  idleMs: number
  spans: Record<string, { ms: number; n: number }>
}
const segments: Segment[] = [
  { name: "boot (process start to setup file)", wallMs: bootMs, idleMs: 0, spans: {} },
  { name: "setup imports", wallMs: importsMs, idleMs: 0, spans: {} },
  { name: "light node start", wallMs: startMs, idleMs: 0, spans: {} },
]
let mark = { at: performance.now(), elu: performance.eventLoopUtilization(), spans: snapshot() }
function close(name: string) {
  const now = { at: performance.now(), elu: performance.eventLoopUtilization(), spans: snapshot() }
  const elu = performance.eventLoopUtilization(now.elu, mark.elu)
  segments.push({
    name,
    wallMs: now.at - mark.at,
    idleMs: elu.idle,
    spans: diff(now.spans, mark.spans),
  })
  mark = now
}
let file = "unknown"
beforeAll(() => {
  file = basename(expect.getState().testPath ?? "unknown")
  close("collect (importing the test file)")
})
let first = true
beforeEach((ctx) => {
  if (first) close("beforeAll hooks")
  first = false
  void ctx
})
afterEach((ctx) => close(`test: ${ctx.task.name}`))
afterAll(async () => {
  close("afterAll hooks")
  await world.stop()
  const dir = process.env.LN_PROFILE_DIR
  if (dir) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(`${dir}/${file}.json`, JSON.stringify({ file, segments }, null, 1))
  }
})

/**
 * Measures one flow from outside the page: the renderer's CPU and peak memory, the main thread's
 * long tasks, every request and JSON-RPC call, and when the first contentful paint and boot marks
 * land. With a profile directory it also records a DevTools trace of the flow.
 */
import assert from "node:assert"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { gzip as gzipCallback } from "node:zlib"
import type { Browser, BrowserContext, CDPSession, Page, Request } from "@playwright/test"

/** One flow's measurements. Points are ms from the flow's start. */
export interface FlowSample {
  flow: string
  points: Record<string, number>
  /** Renderer CPU across all its threads: the page, the PXE and prover workers. */
  cpuMs: number
  /** Main-thread time past 50 ms in each long task: the input delay a user would feel. */
  blockingMs: number
  /** The renderer's peak resident memory; null where the OS doesn't expose it. */
  peakMemoryMb: number | null
  requests: number
  /** JSON-RPC calls, a batch's items counted one by one. */
  rpcCalls: number
  /** JSON-RPC calls by `<service> <method>`. */
  rpcMethods: Record<string, number>
  /** A transaction's own split, by phase, in ms. */
  phases?: Record<string, number>
}

/** A performance entry the page reported, at epoch ms. */
interface Entry {
  type: string
  name: string
  at: number
  duration: number
}

const BINDING = "__perfEntry"
const LONG_TASK_MS = 50
const gzip = promisify(gzipCallback)
const TRACE_CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-v8.cpu_profiler",
  "v8.execute",
  "blink.user_timing",
]

/** Reports the first contentful paint, long tasks and boot marks of every document loaded. */
function observeEntries(binding: string): void {
  const send = (globalThis as unknown as Record<string, (e: Entry) => void>)[binding]
  const origin = performance.timeOrigin
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (e.entryType === "longtask" || /^(boot:|first-contentful-paint$)/.test(e.name))
        void send({
          type: e.entryType,
          name: e.name,
          at: origin + e.startTime,
          duration: e.duration,
        })
  })
  for (const type of ["paint", "longtask", "mark"]) observer.observe({ type, buffered: true })
}

/** `node`, `l1`, `account`... for a world placeholder; the host otherwise. */
const service = (url: URL) => url.hostname.replace(/\.e2e\.invalid$/, "")

function rpcMethods(request: Request): string[] {
  if (request.method() !== "POST") return []
  try {
    const body = request.postDataJSON() as unknown
    const calls = (Array.isArray(body) ? body : [body]) as { jsonrpc?: string; method?: string }[]
    return calls.filter((c) => c?.jsonrpc && c.method).map((c) => c.method!)
  } catch {
    // Not JSON: not a JSON-RPC call.
    return []
  }
}

/** Each renderer's CPU seconds, by pid. */
async function rendererCpu(cdp: CDPSession): Promise<Map<number, number>> {
  const { processInfo } = (await cdp.send("SystemInfo.getProcessInfo")) as {
    processInfo: { type: string; id: number; cpuTime: number }[]
  }
  return new Map(processInfo.filter((p) => p.type === "renderer").map((p) => [p.id, p.cpuTime]))
}

const PEAKS = existsSync("/proc/self/clear_refs")

/** Restarts a process's peak memory count; false where the OS has none to restart. */
function resetPeak(pid: number): boolean {
  if (!PEAKS) return false
  try {
    writeFileSync(`/proc/${pid}/clear_refs`, "5")
  } catch (e) {
    // A renderer that exited has no peak left to restart.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return false
  }
  return true
}

/** A process's peak resident memory since its last reset, in MB. */
function peakMb(pid: number): number | undefined {
  try {
    const kb = /^VmHWM:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]
    return kb === undefined ? undefined : Number(kb) / 1024
  } catch {
    // The process exited.
    return undefined
  }
}

export class Probe {
  private readonly entries: Entry[] = []
  private readonly calls: { at: number; service: string; methods: string[] }[] = []
  private current?: {
    flow: string
    start: number
    cpu: Map<number, number>
    peakReset: boolean
    points: Record<string, number>
    trace?: string
  }

  private constructor(
    private readonly browser: Browser,
    private readonly cdp: CDPSession,
    private readonly profileDir: string | undefined,
  ) {}

  /** Starts observing every page the context opens; call before its first navigation. */
  static async attach(browser: Browser, context: BrowserContext, profileDir?: string) {
    const probe = new Probe(browser, await browser.newBrowserCDPSession(), profileDir)
    await context.exposeBinding(BINDING, (_source, entry: Entry) => void probe.entries.push(entry))
    await context.addInitScript(observeEntries, BINDING)
    context.on("request", (request) => {
      const url = new URL(request.url())
      probe.calls.push({ at: Date.now(), service: service(url), methods: rpcMethods(request) })
    })
    return probe
  }

  async start(flow: string, page: Page): Promise<void> {
    const cpu = await rendererCpu(this.cdp)
    const peakReset = [...cpu.keys()].every(resetPeak)
    const trace = this.profileDir && join(this.profileDir, `${flow}.trace.json.gz`)
    if (trace) await this.browser.startTracing(page, { categories: TRACE_CATEGORIES })
    this.current = { flow, start: Date.now(), cpu, peakReset, points: {}, trace }
  }

  /** Records a point the test observes itself, such as the wallet's report of a send. */
  point(name: string, at = Date.now()): void {
    assert(this.current, "no flow started")
    this.current.points[name] = at - this.current.start
  }

  /** Waits for every named entry since the flow's start; returns when the last one landed. */
  async reached(names: string[], timeoutMs: number): Promise<number> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const at = names.map((name) => this.firstSince(name))
      if (at.every((t): t is number => t !== undefined)) return Math.max(...at)
      if (Date.now() > deadline) {
        const missing = names.filter((_, i) => at[i] === undefined)
        assert.fail(`${this.current?.flow}: never reported ${missing.join(", ")}`)
      }
      await new Promise((done) => setTimeout(done, 50))
    }
  }

  async stop(): Promise<FlowSample> {
    const flow = this.current
    assert(flow, "no flow started")
    this.current = undefined
    const end = Date.now()
    const cpu = await rendererCpu(this.cdp)
    const peaks = [...cpu.keys()].map(peakMb).filter((mb) => mb !== undefined)
    if (flow.trace) await writeFile(flow.trace, await gzip(await this.browser.stopTracing()))
    // A renderer that started during the flow counts from zero; one that exited is lost.
    let cpuSeconds = 0
    for (const [pid, seconds] of cpu) cpuSeconds += seconds - (flow.cpu.get(pid) ?? 0)
    const inFlow = <T extends { at: number }>(xs: T[]) =>
      xs.filter((x) => x.at >= flow.start && x.at <= end)
    const methods: Record<string, number> = {}
    const calls = inFlow(this.calls)
    for (const call of calls)
      for (const method of call.methods) {
        const key = `${call.service} ${method}`
        methods[key] = (methods[key] ?? 0) + 1
      }
    const points: Record<string, number> = {}
    let blocking = 0
    for (const e of inFlow(this.entries))
      if (e.type === "longtask") blocking += Math.max(0, e.duration - LONG_TASK_MS)
      else points[e.name] ??= e.at - flow.start
    return {
      flow: flow.flow,
      points: { ...points, ...flow.points },
      cpuMs: Math.round(cpuSeconds * 1000),
      blockingMs: Math.round(blocking),
      peakMemoryMb: flow.peakReset && peaks.length ? Math.round(Math.max(...peaks)) : null,
      requests: calls.length,
      rpcCalls: Object.values(methods).reduce((a, b) => a + b, 0),
      rpcMethods: methods,
    }
  }

  private firstSince(name: string): number | undefined {
    const start = this.current?.start ?? Infinity
    return this.entries.find((e) => e.name === name && e.at >= start)?.at
  }
}

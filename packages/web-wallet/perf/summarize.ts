/**
 * Perf samples as CI3 bench results (docs/web-wallet/performance.md).
 *
 *   node perf/summarize.ts <dir>     reads <dir>/samples/*.json; writes bench.json, meta.json and
 *                                    rpc-methods.md beside them
 */
import assert from "node:assert"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { FlowSample } from "./probe"

export interface Sample {
  run: number
  profiled: boolean
  flows: FlowSample[]
}

export interface BenchResult {
  name: string
  unit: string
  value: number
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** `boot:firstBalance` → `first-balance`. */
const kebab = (name: string) =>
  name.replace(/^boot:/, "").replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

/** Each measure of a flow, by its bench name. */
function measures(flow: FlowSample): Map<string, { unit: string; value: number }> {
  const out = new Map<string, { unit: string; value: number }>()
  const put = (name: string, unit: string, value: number) =>
    out.set(`web-wallet/${flow.flow}/${name}`, { unit, value })
  for (const [point, ms] of Object.entries(flow.points))
    put(point === "ready" ? "ready" : `at/${kebab(point)}`, "ms", ms)
  for (const [phase, ms] of Object.entries(flow.phases ?? {})) put(`phase/${phase}`, "ms", ms)
  put("cpu", "ms", flow.cpuMs)
  put("blocking", "ms", flow.blockingMs)
  if (flow.peakMemoryMb !== null) put("peak-memory", "MB", flow.peakMemoryMb)
  put("rpc-calls", "count", flow.rpcCalls)
  put("requests", "count", flow.requests)
  return out
}

/** The median of every measure over the measured runs that took it. */
export function benchResults(samples: Sample[]): BenchResult[] {
  const values = new Map<string, { unit: string; values: number[] }>()
  for (const sample of samples.filter((s) => !s.profiled))
    for (const flow of sample.flows)
      for (const [name, { unit, value }] of measures(flow)) {
        const entry = values.get(name)
        if (entry) entry.values.push(value)
        else values.set(name, { unit, values: [value] })
      }
  return [...values].map(([name, { unit, values }]) => ({
    name,
    unit,
    value: Math.round(median(values)),
  }))
}

/** Each flow's JSON-RPC calls by method, median over the measured runs, most called first. */
export function rpcTable(samples: Sample[]): string {
  const measured = samples.filter((s) => !s.profiled)
  const flows = [...new Set(measured.flatMap((s) => s.flows.map((f) => f.flow)))]
  const count = `${measured.length} run${measured.length === 1 ? "" : "s"}`
  const lines = [`# JSON-RPC calls by method (median of ${count})`]
  for (const flow of flows) {
    const runs = measured.map((s) => s.flows.find((f) => f.flow === flow)?.rpcMethods ?? {})
    const methods = [...new Set(runs.flatMap((r) => Object.keys(r)))]
    const rows = methods
      .map((m) => [m, median(runs.map((r) => r[m] ?? 0))] as const)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    lines.push("", `## ${flow}`, "", "| Service and method | Calls |", "| --- | ---: |")
    for (const [method, calls] of rows) lines.push(`| \`${method}\` | ${calls} |`)
  }
  return `${lines.join("\n")}\n`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]
  assert(dir, "usage: node perf/summarize.ts <dir>")
  const files = readdirSync(join(dir, "samples")).filter((f) => f.endsWith(".json"))
  const samples = files.map(
    (f) => JSON.parse(readFileSync(join(dir, "samples", f), "utf8")) as Sample,
  )
  const runs = samples.filter((s) => !s.profiled).length
  assert(runs, `no measured run in ${dir}/samples`)
  writeFileSync(join(dir, "meta.json"), `${JSON.stringify({ runs })}\n`)
  writeFileSync(join(dir, "bench.json"), `${JSON.stringify(benchResults(samples), null, 2)}\n`)
  writeFileSync(join(dir, "rpc-methods.md"), rpcTable(samples))
}

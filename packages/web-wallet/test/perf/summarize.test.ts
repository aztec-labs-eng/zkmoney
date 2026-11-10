// @vitest-environment node
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it, onTestFinished } from "vitest"
import type { FlowSample } from "../../perf/probe"
import { benchResults, rpcTable, type Sample } from "../../perf/summarize"

const flow = (over: Partial<FlowSample>): FlowSample => ({
  flow: "boot",
  points: {},
  cpuMs: 0,
  blockingMs: 0,
  peakMemoryMb: null,
  requests: 0,
  rpcCalls: 0,
  rpcMethods: {},
  ...over,
})

const sample = (run: number, flows: FlowSample[], profiled = false): Sample => ({
  run,
  profiled,
  flows,
})

describe("perf summary", () => {
  it("takes each measure's median over the measured runs, leaving out the profiled one and any no run took", () => {
    const results = benchResults([
      sample(0, [flow({ cpuMs: 99_000, points: { ready: 99_000 } })], true),
      sample(1, [flow({ cpuMs: 3_000, points: { "ready": 1_000, "boot:firstBalance": 400 } })]),
      sample(2, [flow({ cpuMs: 1_000, points: { "ready": 2_000, "boot:firstBalance": 600 } })]),
      sample(3, [flow({ cpuMs: 2_000, points: { ready: 4_000 }, phases: { sim: 7 } })]),
    ])
    const by = Object.fromEntries(results.map((r) => [r.name, r]))
    expect(by["web-wallet/boot/cpu"]).toEqual({
      name: "web-wallet/boot/cpu",
      unit: "ms",
      value: 2_000,
    })
    expect(by["web-wallet/boot/ready"].value).toBe(2_000)
    expect(by["web-wallet/boot/at/first-balance"].value).toBe(500)
    expect(by["web-wallet/boot/phase/sim"].value).toBe(7)
    expect(by["web-wallet/boot/peak-memory"]).toBeUndefined()
  })

  it("lists each flow's calls by method, a method one run skipped counting as zero there", () => {
    const table = rpcTable([
      sample(0, [flow({ rpcMethods: { "node getBlock": 99, "l1 eth_call": 99 } })], true),
      sample(1, [flow({ rpcMethods: { "node getBlock": 4, "l1 eth_call": 1 } })]),
      sample(2, [flow({ rpcMethods: { "node getBlock": 6 } })]),
      sample(3, [flow({ rpcMethods: { "node getBlock": 5, "l1 eth_call": 3 } })]),
    ])
    expect(table.split("\n").filter((l) => l.startsWith("| `"))).toEqual([
      "| `node getBlock` | 5 |",
      "| `l1 eth_call` | 1 |",
    ])
  })

  it("writes the results of a samples directory, and refuses one with no measured run", () => {
    const dir = mkdtempSync(join(tmpdir(), "perf-summary-"))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const write = (s: Sample) => {
      mkdirSync(join(dir, "samples"), { recursive: true })
      writeFileSync(join(dir, "samples", `${s.run}.json`), JSON.stringify(s))
    }
    const script = fileURLToPath(new URL("../../perf/summarize.ts", import.meta.url))
    const summarize = () => execFileSync(process.execPath, [script, dir], { stdio: "pipe" })
    write(sample(0, [flow({ cpuMs: 9_000 })], true))
    expect(summarize).toThrow(/no measured run/)
    expect(existsSync(join(dir, "meta.json"))).toBe(false)

    write(sample(1, [flow({ cpuMs: 1_000 })]))
    write(sample(2, [flow({ cpuMs: 3_000 })]))
    summarize()
    const read = (file: string) => JSON.parse(readFileSync(join(dir, file), "utf8")) as unknown
    expect(read("meta.json")).toEqual({ runs: 2 })
    expect(read("bench.json")).toContainEqual({
      name: "web-wallet/boot/cpu",
      unit: "ms",
      value: 2_000,
    })
  })
})

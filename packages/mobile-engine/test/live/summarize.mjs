// Prints the median and range of each lifecycle step, and of the PXE calls inside it, by PXE.
import { readFileSync } from "node:fs"

const runs = readFileSync(process.argv[2], "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
const modes = ["rs", "ts-native", "ts-wasm"].filter((mode) => runs.some((run) => run.mode === mode))
const of = (mode) => runs.filter((run) => run.mode === mode)
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const cell = (values) => {
  if (values.length === 0) return "-"
  const time = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`)
  return `${time(median(values))} (${time(Math.min(...values))}-${time(Math.max(...values))})`
}
const row = (cells) => console.log(`| ${cells.join(" | ")} |`)

console.log(`Runs: ${modes.map((mode) => `${mode} ${of(mode).length}`).join(", ")}\n`)
row(["Step", ...modes])
row(["---", ...modes.map(() => "---")])
for (const name of Object.keys(runs[0].phases)) {
  row([
    name,
    ...modes.map((mode) =>
      cell(
        of(mode)
          .map((run) => run.phases[name]?.ms ?? NaN)
          .filter(Number.isFinite),
      ),
    ),
  ])
  if (runs.some((run) => run.phases[name]?.submitMs !== undefined))
    row([
      "  until the node took the tx",
      ...modes.map((mode) =>
        cell(
          of(mode)
            .map((run) => run.phases[name]?.submitMs ?? NaN)
            .filter(Number.isFinite),
        ),
      ),
    ])
  const methods = new Set(of(modes[0]).flatMap((run) => Object.keys(run.phases[name]?.calls ?? {})))
  for (const method of methods) {
    const values = (mode) => of(mode).map((run) => run.phases[name]?.calls[method]?.ms ?? 0)
    if (modes.some((mode) => median(values(mode)) >= 200))
      row([`  ${method}`, ...modes.map((mode) => cell(values(mode)))])
  }
}
console.log("")
for (const mode of modes) {
  const kinds = [...new Set(of(mode).flatMap((run) => Object.keys(run.memory.peakByKind)))]
  const peaks = kinds.map(
    (kind) => `${kind} ${median(of(mode).map((run) => run.memory.peakByKind[kind] ?? 0))} MB`,
  )
  const cpu = kinds.map(
    (kind) => `${kind} ${median(of(mode).map((run) => run.cpuByKind[kind] ?? 0)).toFixed(1)} s`,
  )
  console.log(`${mode}: peak RSS ${peaks.join(", ")}; CPU ${cpu.join(", ")}`)
  for (const run of of(mode))
    if (Object.keys(run.errors).length) console.log(`  run ${run.run} errors:`, run.errors)
}

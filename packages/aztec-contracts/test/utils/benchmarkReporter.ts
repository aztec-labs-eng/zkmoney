/**
 * Benchmark reporter that collects profile (gate counts) and fee benchmark
 * results, then writes them to a markdown + JSON file.
 */

import { writeFileSync, mkdirSync } from "fs"
import { resolve } from "path"
import type { TxInspection } from "./txInspector.js"

export interface ProfileStep {
  method: string
  gateCount: number
}

export interface BenchmarkEntry {
  flowName: string
  functionName: string
  // Profile data (gate counts)
  profileSteps?: ProfileStep[]
  totalGates?: number
  // Fee / tx effect data
  txInspection?: TxInspection
}

const OUTPUT_DIR = resolve(__dirname, "../../benchmark-results")

/**
 * Print a summary table to stdout and write results to disk.
 */
export function writeBenchmarkReport(entries: BenchmarkEntry[], filename: string) {
  mkdirSync(OUTPUT_DIR, { recursive: true })

  // ── Console table ──
  printSummaryTable(entries)

  // ── JSON output ──
  const jsonPath = resolve(OUTPUT_DIR, `${filename}.json`)
  writeFileSync(jsonPath, JSON.stringify(entries, bigintReplacer, 2))
  console.log(`\nJSON results written to: ${jsonPath}`)

  // ── Markdown output ──
  const mdPath = resolve(OUTPUT_DIR, `${filename}.md`)
  writeFileSync(mdPath, buildMarkdown(entries))
  console.log(`Markdown results written to: ${mdPath}`)
}

function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value
}

function printSummaryTable(entries: BenchmarkEntry[]) {
  const col = {
    flow: 18,
    fn: 30,
    gates: 12,
    fee: 15,
    nullifiers: 11,
    noteHashes: 11,
    privLogs: 10,
    pubWrites: 11,
  }

  const widths = Object.values(col)
  const totalWidth = widths.reduce((a, b) => a + b, 0) + widths.length + 1

  const hr = (l: string, m: string, r: string) =>
    `${l}${widths.map((w) => "\u2500".repeat(w)).join(m)}${r}`

  const pad = (s: string, w: number, right = false) =>
    right ? s.padStart(w - 2) + "  " : " " + s.padEnd(w - 1)

  console.log("\n" + "=".repeat(totalWidth))
  console.log("FLOW BENCHMARK")
  console.log("=".repeat(totalWidth))

  console.log(hr("\u250c", "\u252c", "\u2510"))
  console.log(
    `\u2502${pad("Flow", col.flow)}\u2502${pad("Function", col.fn)}\u2502${pad("Gates", col.gates, true)}\u2502${pad("Tx Fee", col.fee, true)}\u2502${pad("Nullifiers", col.nullifiers, true)}\u2502${pad("NoteHashes", col.noteHashes, true)}\u2502${pad("PrivLogs", col.privLogs, true)}\u2502${pad("PubWrites", col.pubWrites, true)}\u2502`,
  )
  console.log(hr("\u251c", "\u253c", "\u2524"))

  for (const e of entries) {
    const gates = e.totalGates?.toString() ?? "-"
    const fee = e.txInspection?.transactionFee.toString() ?? "-"
    const nullifiers = e.txInspection?.nullifierCount.toString() ?? "-"
    const noteHashes = e.txInspection?.noteHashCount.toString() ?? "-"
    const privLogs = e.txInspection?.privateLogCount.toString() ?? "-"
    const pubWrites = e.txInspection?.publicDataWriteCount.toString() ?? "-"

    console.log(
      `\u2502${pad(e.flowName, col.flow)}\u2502${pad(e.functionName, col.fn)}\u2502${pad(gates, col.gates, true)}\u2502${pad(fee, col.fee, true)}\u2502${pad(nullifiers, col.nullifiers, true)}\u2502${pad(noteHashes, col.noteHashes, true)}\u2502${pad(privLogs, col.privLogs, true)}\u2502${pad(pubWrites, col.pubWrites, true)}\u2502`,
    )
  }

  console.log(hr("\u2514", "\u2534", "\u2518"))
  console.log("=".repeat(totalWidth) + "\n")
}

function buildMarkdown(entries: BenchmarkEntry[]): string {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ")
  const lines: string[] = [
    `# Flow Benchmark Results`,
    ``,
    `Generated: ${now}`,
    ``,
    `## Summary`,
    ``,
    `| Flow | Function | Total Gates | Tx Fee | Nullifiers | Note Hashes | Private Logs | Public Writes |`,
    `|------|----------|------------|--------|------------|-------------|--------------|---------------|`,
  ]

  for (const e of entries) {
    const gates = e.totalGates?.toString() ?? "-"
    const fee = e.txInspection?.transactionFee.toString() ?? "-"
    const nullifiers = e.txInspection?.nullifierCount.toString() ?? "-"
    const noteHashes = e.txInspection?.noteHashCount.toString() ?? "-"
    const privLogs = e.txInspection?.privateLogCount.toString() ?? "-"
    const pubWrites = e.txInspection?.publicDataWriteCount.toString() ?? "-"

    lines.push(`| ${e.flowName} | ${e.functionName} | ${gates} | ${fee} | ${nullifiers} | ${noteHashes} | ${privLogs} | ${pubWrites} |`)
  }

  // Detailed gate profiles
  const profiledEntries = entries.filter((e) => e.profileSteps && e.profileSteps.length > 0)
  if (profiledEntries.length > 0) {
    lines.push(``, `## Gate Count Details`, ``)

    for (const e of profiledEntries) {
      lines.push(`### ${e.flowName}: ${e.functionName}`, ``)
      lines.push(`| Step | Method | Gate Count |`)
      lines.push(`|------|--------|-----------|`)

      for (let i = 0; i < e.profileSteps!.length; i++) {
        const step = e.profileSteps![i]
        lines.push(`| ${i + 1} | ${step.method} | ${step.gateCount} |`)
      }

      lines.push(`| | **TOTAL** | **${e.totalGates}** |`)
      lines.push(``)
    }
  }

  return lines.join("\n") + "\n"
}



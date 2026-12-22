import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { Gas } from "@aztec-labs/stdlib/gas"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type { PayloadFinalizer } from "../../../src/obsidion/stagedExecution.js"
import type { ClaimFpcMeasuredTx } from "../../../src/feePaymentMethod/claimFpc/gas/claimFpcGasTable.js"

const TABLE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../src/feePaymentMethod/claimFpc/gas/claimFpcGasTable.ts",
)
const TABLE_START = "/* TABLE_START */"
const TABLE_END = "/* TABLE_END */"

const enabled = () => !!process.env.CLAIMFPC_GAS_REPORT

const recordedThisRun = new Map<string, ClaimFpcMeasuredTx>()

function readTable(): Record<string, ClaimFpcMeasuredTx> {
  const src = readFileSync(TABLE_PATH, "utf8")
  const start = src.indexOf(TABLE_START)
  const end = src.indexOf(TABLE_END)
  if (start === -1 || end === -1) throw new Error(`gas table markers missing in ${TABLE_PATH}`)
  const literal = src
    .slice(start + TABLE_START.length, end)
    .replace(/(\b\w+):/g, '"$1":')
    .replace(/,(\s*[}\]])/g, "$1")
  return JSON.parse(literal.trim())
}

function writeTable(table: Record<string, ClaimFpcMeasuredTx>) {
  const src = readFileSync(TABLE_PATH, "utf8")
  const start = src.indexOf(TABLE_START)
  const end = src.indexOf(TABLE_END)
  const rows = Object.entries(table)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([k, g]) => `  ${JSON.stringify(k)}: {\n    daGas: ${g.daGas},\n    l2Gas: ${g.l2Gas},\n  },`,
    )
  writeFileSync(
    TABLE_PATH,
    src.slice(0, start + TABLE_START.length) + ` {\n${rows.join("\n")}\n} ` + src.slice(end),
  )
}

function record(flavor: string, measured: ClaimFpcMeasuredTx) {
  const prev = recordedThisRun.get(flavor)
  const next = prev
    ? { daGas: Math.max(prev.daGas, measured.daGas), l2Gas: Math.max(prev.l2Gas, measured.l2Gas) }
    : measured
  recordedThisRun.set(flavor, next)
  const table = readTable()
  table[flavor] = next
  writeTable(table)
  console.log(`[claimfpc-gas] ${flavor}: daGas=${next.daGas} l2Gas=${next.l2Gas}`)
}

export function withClaimFpcGasCapture<T>(
  payload: ExecutionPayload,
  opts: T,
  sink: (gas: ClaimFpcMeasuredTx) => void,
): T {
  const inner = (opts as { finalize?: PayloadFinalizer }).finalize
  const finalize: PayloadFinalizer = async (simResult) => {
    const finalized = inner ? await inner(simResult) : { payload }
    const delta = finalized.gasDelta ?? Gas.empty()
    const total = simResult.gasUsed.totalGas.add(simResult.gasUsed.teardownGas).add(delta)
    sink({ daGas: total.daGas, l2Gas: total.l2Gas })
    return finalized
  }
  return { ...opts, finalize }
}

export function withClaimFpcGasRecord<T>(flavor: string, payload: ExecutionPayload, opts: T): T {
  if (!enabled()) return opts
  return withClaimFpcGasCapture(payload, opts, (gas) => record(flavor, gas))
}

export async function withRecordedSends<T>(
  wallet: object,
  flavor: string,
  run: () => Promise<T>,
): Promise<T> {
  if (!enabled()) return run()
  const target = wallet as { sendTx: (payload: ExecutionPayload, opts: object) => Promise<unknown> }
  const original = target.sendTx
  target.sendTx = (payload, opts) =>
    original.call(wallet, payload, withClaimFpcGasRecord(flavor, payload, opts))
  try {
    return await run()
  } finally {
    target.sendTx = original
  }
}

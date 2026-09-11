/**
 * Walks the corpus, keeps the truth record, and formats the baseline.
 *
 * Split from the test so the numbers are producible without running an assertion, and so the truth
 * record has one writer.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  measurePdf,
  truthFromPdf,
  type Cause,
  type Measured,
  type Refusal,
  type TruthRecord,
} from "./measure"

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), "..")

/** `test/corpus` unless `INVOICE_CORPUS` names another directory holding `web/` and `invoices/`. */
export const CORPUS = process.env.INVOICE_CORPUS ? resolve(process.env.INVOICE_CORPUS) : HERE
/** Beside the PDFs it describes, so pointing at another corpus does not read the wrong truth. */
export const TRUTH_PATH = join(CORPUS, "truth.json")

export interface TruthFile {
  version: 1
  derivedAt: string
  /** Keyed by path relative to the corpus root, e.g. `web/de-din5008-invoice.pdf`. */
  records: Record<string, TruthRecord>
}

interface Shadow {
  shadowed: number[]
  scanFallback: boolean
}

export const corpusFiles = (root = CORPUS): string[] => {
  const out: string[] = []
  for (const dir of ["web", "invoices"]) {
    const at = join(root, dir)
    if (!existsSync(at)) continue
    for (const name of readdirSync(at)) {
      if (name.toLowerCase().endsWith(".pdf")) out.push(join(dir, name))
    }
  }
  return out.sort()
}

export function loadTruth(): TruthFile {
  try {
    return JSON.parse(readFileSync(TRUTH_PATH, "utf8")) as TruthFile
  } catch {
    return { version: 1, derivedAt: "", records: {} }
  }
}

/**
 * Re-reads every PDF's embedded XML and rewrites the truth record.
 *
 * Records a human marked `"origin": "manual"` survive untouched: they are the only truth a document
 * with no embedded XML has, and re-deriving would drop them.
 */
export async function deriveTruth(
  files: string[],
): Promise<{ truth: TruthFile; shadows: Map<string, Shadow> }> {
  const previous = loadTruth().records
  const records: Record<string, TruthRecord> = {}
  const shadows = new Map<string, Shadow>()

  for (const name of files) {
    const found = await truthFromPdf(new Uint8Array(readFileSync(join(CORPUS, name))))
    shadows.set(name, { shadowed: found.shadowed, scanFallback: found.scanFallback })

    const manual = previous[name]
    if (manual?.origin === "manual") {
      records[name] = manual
      continue
    }
    if (found.truth?.amount) {
      records[name] = {
        amount: found.truth.amount,
        currency: found.truth.currency,
        payee: found.truth.payee,
        grandTotal: found.truth.grandTotal,
        prepaid: found.truth.prepaid,
        origin: "xml",
        source: found.source,
        syntax: found.truth.syntax,
      }
    }
  }
  // Manual records for files no longer in the corpus are kept, so a corpus refetch is not a loss.
  for (const [name, record] of Object.entries(previous)) {
    if (record.origin === "manual" && !records[name]) records[name] = record
  }
  return { truth: { version: 1, derivedAt: new Date().toISOString(), records }, shadows }
}

export async function measureCorpus(refresh: boolean): Promise<Measured[]> {
  const files = corpusFiles()
  if (files.length === 0) return []

  let truth = loadTruth()
  let shadows = new Map<string, Shadow>()
  if (refresh || Object.keys(truth.records).length === 0) {
    const derived = await deriveTruth(files)
    truth = derived.truth
    shadows = derived.shadows
    writeFileSync(TRUTH_PATH, `${JSON.stringify(truth, null, 2)}\n`)
  }

  const out: Measured[] = []
  for (const name of files) {
    const bytes = new Uint8Array(readFileSync(join(CORPUS, name)))
    let shadow = shadows.get(name)
    if (!shadow) {
      const found = await truthFromPdf(bytes)
      shadow = { shadowed: found.shadowed, scanFallback: found.scanFallback }
    }
    out.push(await measurePdf(name, bytes, truth.records[name] ?? null, shadow))
  }
  return out
}

// -- the table ------------------------------------------------------------------------------

const REFUSALS: Refusal[] = [
  "pdf-unreadable",
  "no-text",
  "glyph-gate",
  "no-currency",
  "no-candidates",
  "margin",
]
const CAUSES: Cause[] = ["prepayment", "label", "unreadable", "currency", "other"]

const pad = (n: number): string => String(n).padStart(4)
const pct = (n: number, of: number): string =>
  of === 0 ? "    " : `${((n / of) * 100).toFixed(0).padStart(3)}%`

export function formatBaseline(rows: Measured[], verbose: boolean): string {
  const out: string[] = []
  const say = (line = ""): void => void out.push(line)

  const known = rows.filter((r) => r.outcome !== "no-truth")
  const match = known.filter((r) => r.outcome === "match")
  const mismatch = known.filter((r) => r.outcome === "mismatch")
  const refused = known.filter((r) => r.outcome === "refused")
  const answered = match.length + mismatch.length

  const rawMatch = known.filter((r) => r.rawOutcome === "match")
  const rawMismatch = known.filter((r) => r.rawOutcome === "mismatch")
  const rawRefused = known.filter((r) => r.rawOutcome === "refused")

  const fromXml = known.filter((r) => r.truthSource).length
  say(`corpus          ${pad(rows.length)} PDFs`)
  say(
    `authoritative   ${pad(
      known.length,
    )} carry a payable amount (${fromXml} from embedded EN 16931 XML, ${
      known.length - fromXml
    } entered by hand)`,
  )

  // Two levels, because the two are different questions and get quoted interchangeably. The
  // classifier's accuracy is what a change to the model moves; the pipeline's is what a payer sees.
  say()
  say("THE CLASSIFIER — `classify()` alone, both gates ignored (BT-115 + BT-5):")
  say(`  match         ${pad(rawMatch.length)}  ${pct(rawMatch.length, known.length)} of the set`)
  say(
    `  mismatch      ${pad(rawMismatch.length)}  ${pct(
      rawMismatch.length,
      known.length,
    )} of the set`,
  )
  say(
    `  no pick       ${pad(rawRefused.length)}  ${pct(rawRefused.length, known.length)} of the set`,
  )
  say(
    `  precision     ${pad(rawMatch.length)}/${rawMatch.length + rawMismatch.length} picks right` +
      `  ${pct(rawMatch.length, rawMatch.length + rawMismatch.length)}`,
  )
  say()
  say("  by cause:")
  for (const cause of CAUSES) {
    const at = rawMismatch.filter((r) => r.rawCause === cause)
    if (at.length) say(`    ${cause.padEnd(12)}${pad(at.length)}`)
  }

  say()
  say("THE PIPELINE — past the glyph gate and MIN_MARGIN, which is what a payer is shown:")
  say(`  match         ${pad(match.length)}  ${pct(match.length, known.length)} of the set`)
  say(`  mismatch      ${pad(mismatch.length)}  ${pct(mismatch.length, known.length)} of the set`)
  say(`  refused       ${pad(refused.length)}  ${pct(refused.length, known.length)} of the set`)
  say(
    `  precision     ${pad(match.length)}/${answered} answers right  ${pct(
      match.length,
      answered,
    )}`,
  )

  say()
  say("  mismatches by cause:")
  for (const cause of CAUSES) {
    const at = mismatch.filter((r) => r.cause === cause)
    if (at.length) say(`    ${cause.padEnd(12)}${pad(at.length)}`)
  }

  say()
  say("  refusals by the stage that refused:")
  for (const stage of REFUSALS) {
    const at = refused.filter((r) => r.refusal === stage)
    if (at.length) say(`    ${stage.padEnd(12)}${pad(at.length)}`)
  }

  // A refusal that hid a wrong pick is not a save: the same model change that fixes the pick
  // removes the refusal, so these are the mismatches the pipeline's own numbers do not show.
  const hidden = refused.filter((r) => r.rawOutcome === "mismatch")
  const saved = refused.filter((r) => r.rawOutcome === "match")
  say()
  say(
    `  of the ${refused.length} refusals, ${hidden.length} hid a WRONG pick and ${saved.length} hid a right one`,
  )

  // The ceiling on re-ranking: no weighting reaches a figure that is not on the page.
  const reachable = known.filter((r) => r.truthOnPage)
  const wrongButReachable = known.filter((r) => r.rawOutcome === "mismatch" && r.truthOnPage)
  say()
  say("Head-room, before any weights change:")
  say(
    `  payable is a figure on the page   ${pad(reachable.length)} of ${known.length}  ${pct(
      reachable.length,
      known.length,
    )}`,
  )
  say(
    `  wrong picks a re-rank could fix   ${pad(wrongButReachable.length)} of ${rawMismatch.length}`,
  )

  // The whole of the difference between the two rates anyone quotes for this reader.
  const raw = rows.filter((r) => r.raw)
  const rawReadable = rows.filter((r) => r.raw && r.readable)
  const shown = rows.filter((r) => r.answer)
  say()
  say("Over the whole corpus, stage by stage:")
  say(`  classify() non-null       ${pad(raw.length)}  ${pct(raw.length, rows.length)}`)
  say(
    `  ... page readable         ${pad(rawReadable.length)}  ${pct(
      rawReadable.length,
      rows.length,
    )}`,
  )
  say(
    `  ... and margin >= MIN     ${pad(shown.length)}  ${pct(
      shown.length,
      rows.length,
    )}   <- what a payer is shown`,
  )

  const shadowed = rows.filter((r) => r.shadowed.length > 0)
  // A truth the cross-reference reaches and the shipped reader does not is a document the extension
  // currently treats as carrying no e-invoice at all, and falls back to guessing at the page.
  const lostByScan = known.filter((r) => r.truthSource && !r.shippedXmlAmount)
  say()
  say("Object shadowing (`N G obj` redefined in the raw bytes):")
  say(`  PDFs affected                       ${pad(shadowed.length)}`)
  say(
    `  of those, in the authoritative set  ${pad(
      shadowed.filter((r) => r.outcome !== "no-truth").length,
    )}`,
  )
  say(`  PDFs needing the scan fallback      ${pad(rows.filter((r) => r.scanFallback).length)}`)
  say(`  truths the shipped reader misses    ${pad(lostByScan.length)}`)
  for (const r of lostByScan) say(`      ${r.file}  (owed ${r.truth!.currency} ${r.truth!.amount})`)

  if (rawMismatch.length) {
    say()
    say(`Every wrong pick (${rawMismatch.length}), whether or not a gate caught it:`)
    const order: Record<string, number> = {
      prepayment: 0,
      label: 1,
      unreadable: 2,
      currency: 3,
      other: 4,
    }
    const sorted = [...rawMismatch].sort(
      (a, b) => order[a.rawCause!]! - order[b.rawCause!]! || a.file.localeCompare(b.file),
    )
    for (const r of sorted) {
      const t = r.truth!
      const paid = t.prepaid && t.prepaid !== "0.00" ? `, prepaid ${t.prepaid}` : ""
      const gross = t.grandTotal && t.grandTotal !== t.amount ? `, gross ${t.grandTotal}` : ""
      const gate = r.outcome === "mismatch" ? "SHOWN" : `caught by ${r.refusal}`
      const reach = r.truthOnPage ? "" : "  (the payable is not a figure on the page)"
      say(`  ${r.rawCause!.padEnd(10)} ${r.file}`)
      say(`    owed ${t.currency} ${t.amount}${gross}${paid}${reach}`)
      say(`    said ${r.raw!.currency} ${r.raw!.amount} at margin ${r.raw!.margin}  [${gate}]`)
    }
  }

  if (verbose && refused.length) {
    say()
    say(`Every refusal (${refused.length}):`)
    for (const r of [...refused].sort((a, b) => a.file.localeCompare(b.file))) {
      const would = r.raw
        ? `  classify() said ${r.raw.currency} ${r.raw.amount} m=${r.raw.margin}`
        : ""
      say(
        `  ${r.refusal!.padEnd(14)} ${r.file}  owed ${r.truth!.currency} ${
          r.truth!.amount
        }${would}`,
      )
    }
  }

  // The margin gate's refusals nobody has scored yet: each is a page to read and a truth record to
  // add by hand, which is how the set above grows.
  const unscored = rows.filter((r) => r.outcome === "no-truth" && r.readable && r.raw && !r.answer)
  if (verbose && unscored.length) {
    say()
    say(`Margin refusals without truth (${unscored.length}):`)
    for (const r of [...unscored].sort((a, b) => a.file.localeCompare(b.file))) {
      say(`  ${r.file}  classify() said ${r.raw!.currency} ${r.raw!.amount} m=${r.raw!.margin}`)
    }
  }

  const payee = rows.filter((r) => r.payeeOutcome !== "no-truth")
  if (payee.length) {
    say()
    say(`Payee (BT-84 IBAN), on the ${payee.length} documents whose XML names one:`)
    for (const outcome of ["match", "mismatch", "refused"] as const) {
      const at = payee.filter((r) => r.payeeOutcome === outcome)
      say(`  ${outcome.padEnd(10)}${pad(at.length)}  ${pct(at.length, payee.length)}`)
    }
  }
  return out.join("\n")
}

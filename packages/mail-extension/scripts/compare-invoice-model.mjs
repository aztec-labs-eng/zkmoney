/** Paired local comparison. Only aggregate measurements leave each bounded PDF worker. */
import { fork } from "node:child_process"
import { readFile, stat } from "node:fs/promises"
import { dirname, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import {
  errorCode,
  loadLabels,
  pdfFiles,
  safeMeasurement,
  summarize,
} from "./evaluate-invoice-corpus.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const MAX_BYTES = 20 * 1024 * 1024
const OUTCOMES = ["match", "mismatch", "refused", "unlabelled"]
const STATUSES = ["proof-preflight", "review-required", "error"]
const INVARIANTS = ["candidates", "contexts", "records", "scorer", "authorization"]
const ERROR_CODES = new Set([
  "PDF_BYTE_LIMIT",
  "PDF_PAGE_LIMIT",
  "PDF_TOKEN_LIMIT",
  "CANDIDATE_LIMIT",
  "PDF_PASSWORD",
  "PDF_INVALID",
  "EXTRACTION_ERROR",
  "MODEL_CLASSIFICATION_ERROR",
  "MODEL_PREFLIGHT_ERROR",
  "COMPARISON_INVARIANT_FAILURE",
  "COMPARISON_ERROR",
  "TIMEOUT",
  "WORKER_ERROR",
  "HARNESS_STARTUP_ERROR",
  "WORKER_ABORT",
  "WORKER_RESOURCE_KILL",
  "WORKER_EXIT",
])

// Native deep equality preserves BigInt type and array order without allocating duplicate
// serialized evidence in the bounded worker. Object-key insertion order is immaterial.
const same = isDeepStrictEqual
const emptyChanges = () => ({ compared: 0, labels: 0, abstentions: 0, either: 0 })
const unchecked = () => ({
  checked: false,
  candidates: true,
  contexts: true,
  records: true,
  scorer: true,
  authorization: true,
})

/** A failed stage still contributes one row and preserves all known-label denominators. */
export function failedComparison(truth, code, baseline = null) {
  const safeCode = ERROR_CODES.has(code) ? code : "COMPARISON_ERROR"
  const invariants = unchecked()
  if (baseline && baseline.settlementAuthorized !== false) {
    invariants.authorization = false
    return {
      baseline: safeMeasurement(null, truth, "COMPARISON_INVARIANT_FAILURE"),
      trained: safeMeasurement(null, truth, "COMPARISON_INVARIANT_FAILURE"),
      invariants,
      moneyChanges: emptyChanges(),
    }
  }
  return {
    baseline: safeMeasurement(baseline, truth, baseline ? null : safeCode),
    trained: safeMeasurement(null, truth, safeCode),
    invariants,
    moneyChanges: emptyChanges(),
  }
}

/** Sanitize results before IPC. An invariant failure discards the trained selection. */
export function safeComparison(baseline, trained, truth) {
  const before = baseline.classified.evidence
  const after = trained.classified.evidence
  const invariants = {
    checked: true,
    candidates: same(before.candidates, after.candidates),
    contexts: same(before.contexts, after.contexts),
    records: same(baseline.records, trained.records),
    scorer: same(baseline.scorer, trained.scorer),
    authorization:
      baseline.settlementAuthorized === false && trained.settlementAuthorized === false,
  }
  const valid = Object.values(invariants).every(Boolean)
  const moneyChanges = emptyChanges()
  if (valid) {
    const oldLabels = new Map(
      baseline.classified.classifications.map((label) => [label.candidateId, label]),
    )
    const newLabels = new Map(
      trained.classified.classifications.map((label) => [label.candidateId, label]),
    )
    for (const candidate of before.candidates) {
      if (candidate.type !== "money") continue
      const a = oldLabels.get(candidate.id)
      const b = newLabels.get(candidate.id)
      if (!a || !b) throw new Error("Incomplete classification comparison")
      moneyChanges.compared++
      const label = a.label !== b.label
      const abstention = a.abstained !== b.abstained
      moneyChanges.labels += Number(label)
      moneyChanges.abstentions += Number(abstention)
      moneyChanges.either += Number(label || abstention)
    }
  }
  return {
    baseline:
      baseline.settlementAuthorized === false
        ? safeMeasurement(baseline, truth)
        : safeMeasurement(null, truth, "COMPARISON_INVARIANT_FAILURE"),
    trained: valid
      ? safeMeasurement(trained, truth)
      : safeMeasurement(null, truth, "COMPARISON_INVARIANT_FAILURE"),
    invariants,
    moneyChanges,
  }
}

/** Rows are already stripped of values, filenames, model IDs and candidate IDs. */
export function summarizeComparisons(rows) {
  const matrix = (key, states = OUTCOMES) =>
    Object.fromEntries(
      states.map((before) => [
        before,
        Object.fromEntries(
          states.map((after) => [
            after,
            rows.filter((row) => row.baseline[key] === before && row.trained[key] === after).length,
          ]),
        ),
      ]),
    )
  return {
    documents: rows.length,
    baseline: summarize(rows.map((row) => row.baseline)),
    trained: summarize(rows.map((row) => row.trained)),
    paired: {
      status: matrix("status", STATUSES),
      rawScorerAmount: matrix("rawAmount"),
      finalAmount: matrix("finalAmount"),
      finalIban: matrix("finalIban"),
    },
    invariants: {
      checked: rows.filter((row) => row.invariants.checked).length,
      failedDocuments: rows.filter((row) => INVARIANTS.some((key) => !row.invariants[key])).length,
      ...Object.fromEntries(
        INVARIANTS.map((key) => [
          key + "Failures",
          rows.filter((row) => !row.invariants[key]).length,
        ]),
      ),
    },
    changedMoneyLabels: {
      documents: rows.filter((row) => row.moneyChanges.either > 0).length,
      ...Object.fromEntries(
        ["compared", "labels", "abstentions", "either"].map((key) => [
          key,
          rows.reduce((total, row) => total + row.moneyChanges[key], 0),
        ]),
      ),
    },
  }
}

async function worker() {
  const { createServer } = await import("vite")
  const { classifyInvoiceEvidence, createLinearInvoiceClassifier } = await import(
    "@obsidion/front-core/invoice-evidence"
  )
  const server = await createServer({
    root: resolve(HERE, ".."),
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  const { extractAndPreflightInvoice, preflightInvoiceEvidence } = await server.ssrLoadModule(
    "/src/invoice/evidenceAdapter.ts",
  )
  process.once("message", async ({ path, truth, artifact }) => {
    let row,
      baseline = null,
      stage = "extraction"
    try {
      if ((await stat(path)).size > MAX_BYTES) throw new Error("PDF byte limit exceeded")
      const bytes = new Uint8Array(await readFile(path))
      baseline = await extractAndPreflightInvoice(bytes)
      if (baseline.settlementAuthorized !== false) row = safeComparison(baseline, baseline, truth)
      else {
        stage = "classifier"
        const model = createLinearInvoiceClassifier(artifact)
        const classified = await classifyInvoiceEvidence(baseline.classified.evidence, model)
        // Check the model-facing evidence before the adapter independently rebuilds it.
        if (
          !same(baseline.classified.evidence.candidates, classified.evidence.candidates) ||
          !same(baseline.classified.evidence.contexts, classified.evidence.contexts)
        ) {
          row = safeComparison(baseline, { ...baseline, classified }, truth)
        } else {
          stage = "preflight"
          const trained = await preflightInvoiceEvidence(bytes, classified)
          row = safeComparison(baseline, trained, truth)
        }
      }
    } catch (error) {
      row = failedComparison(
        truth,
        stage === "extraction"
          ? errorCode(error)
          : stage === "classifier"
          ? "MODEL_CLASSIFICATION_ERROR"
          : "MODEL_PREFLIGHT_ERROR",
        baseline,
      )
    }
    process.send(row, () => process.exit(0))
  })
  process.send({ ready: true })
}

export function isolatedCompare(path, truth, artifact, timeoutMs = 60_000) {
  return new Promise((resolveRow) => {
    const child = fork(fileURLToPath(import.meta.url), ["--worker"], {
      execArgv: ["--max-old-space-size=512"],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    })
    let done = false,
      ready = false
    const finish = (row) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.kill("SIGKILL")
      resolveRow(row)
    }
    const timer = setTimeout(() => finish(failedComparison(truth, "TIMEOUT")), timeoutMs)
    child.on("message", (message) => {
      if (message.ready) {
        ready = true
        child.send({ path, truth, artifact }, (error) => {
          if (error) finish(failedComparison(truth, "WORKER_ERROR"))
        })
      } else finish(message)
    })
    child.on("error", () => finish(failedComparison(truth, "WORKER_ERROR")))
    child.on("exit", (code, signal) =>
      finish(
        failedComparison(
          truth,
          !ready
            ? "HARNESS_STARTUP_ERROR"
            : signal === "SIGABRT" || code === 134
            ? "WORKER_ABORT"
            : signal === "SIGKILL"
            ? "WORKER_RESOURCE_KILL"
            : "WORKER_EXIT",
        ),
      ),
    )
  })
}

export async function compareModelCorpus({ corpus, model, timeoutMs = 60_000, concurrency = 2 }) {
  if (typeof corpus !== "string" || !corpus || typeof model !== "string" || !model)
    throw new Error("Explicit local corpus and model paths are required")
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 120_000 ||
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 4
  )
    throw new Error("Use a 1000–120000 ms timeout and 1–4 workers")
  const root = resolve(corpus)
  const modelPath = resolve(model)
  if ((await stat(modelPath)).size > MAX_BYTES) throw new Error("Local model byte limit exceeded")
  const untrusted = JSON.parse(await readFile(modelPath, "utf8"))
  const { validateLinearInvoiceModel } = await import("@obsidion/front-core/invoice-evidence")
  // Validate once before discovering or launching any invoice work. Workers instantiate this same artifact.
  const artifact = validateLinearInvoiceModel(untrusted)
  const files = await pdfFiles(root)
  const labels = await loadLabels(root)
  const rows = []
  let next = 0
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < files.length) {
        const path = files[next++]
        rows.push(
          await isolatedCompare(
            path,
            labels.get(relative(root, path).split("\\").join("/")),
            artifact,
            timeoutMs,
          ),
        )
        if (rows.length % 25 === 0)
          process.stderr.write(`Compared ${rows.length}/${files.length} local PDFs\n`)
      }
    }),
  )
  return {
    version: 1,
    measurement:
      "Paired development comparison on identical deterministic candidates and existing circuit/scorer records; no payment authorization",
    labelCaveat:
      "Cached document-level labels are not independently revalidated occurrence semantics. Known-value presence is not candidate recall or classification accuracy. These previously inspected documents are development data, not held-out test data.",
    occurrenceCandidateRecall: null,
    fieldClassificationAccuracy: null,
    productionReady: false,
    limits: { timeoutMs, concurrency, workerHeapMb: 512, maxBytes: MAX_BYTES },
    ...summarizeComparisons(rows),
  }
}

async function main() {
  if (process.argv[2] === "--worker") return worker()
  const args = process.argv.slice(2)
  const options = { corpus: "", model: "", timeoutMs: 60_000, concurrency: 2 }
  for (let i = 0; i < args.length; i += 2) {
    const [key, value] = [args[i], args[i + 1]]
    if (key === "--corpus" && value) options.corpus = value
    else if (key === "--model" && value) options.model = value
    else if (key === "--timeout-ms" && /^\d+$/.test(value)) options.timeoutMs = Number(value)
    else if (key === "--concurrency" && /^\d+$/.test(value)) options.concurrency = Number(value)
    else throw new Error("Invalid local comparison arguments")
  }
  const report = await compareModelCorpus(options)
  console.log(JSON.stringify(report, null, 2))
  if (report.invariants.failedDocuments > 0) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error(
      "Local model comparison failed; check the explicit corpus/model paths, cached labels, and compiled runtime",
    )
    process.exitCode = 1
  })
}

/** Local-only corpus evaluator. Standard output contains aggregates, never document values or names. */
import { fork } from "node:child_process"
import { readFile, readdir, stat } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const TYPES = [
  "money",
  "currency",
  "iban",
  "sort_code",
  "account_number",
  "reference",
  "date",
  "name",
]
const PAYABLE = new Set(["AMOUNT_DUE", "BALANCE_DUE", "INVOICE_TOTAL"])

export function decimalKey(value) {
  if (typeof value !== "string" || !/^-?\d+(?:\.\d+)?$/.test(value)) return null
  const negative = value.startsWith("-")
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".")
  const integer = whole.replace(/^0+(?=\d)/, "")
  const tail = fraction.replace(/0+$/, "")
  return (negative && (integer !== "0" || tail) ? "-" : "") + integer + (tail ? "." + tail : "")
}

function minorKey(value) {
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) return null
  const minor = BigInt(value)
  const bare = minor < 0n ? -minor : minor
  return decimalKey(
    `${minor < 0n ? "-" : ""}${bare / 100n}.${String(bare % 100n).padStart(2, "0")}`,
  )
}

function amountOutcome(value, truth) {
  if (!truth?.amount || !truth.currency) return "unlabelled"
  if (!value) return "refused"
  return minorKey(value.minor ?? value.amountMinor) === decimalKey(truth.amount) &&
    value.currency === truth.currency
    ? "match"
    : "mismatch"
}

function knownAmountSyntax(evidence, truth) {
  const key = decimalKey(truth?.amount)
  if (key === null) return "unlabelled"
  if (!evidence) return "not-extracted"
  const bare = key.replace(/^-/, "")
  const [whole, fraction = ""] = bare.split(".")
  const decimal = fraction.padEnd(2, "0")
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const visible = (values) =>
    evidence.lines?.some((line) =>
      values.some((value) => new RegExp(`(?<![\\d.,])${escape(value)}(?!\\d)`).test(line.text)),
    )
  const commaGrouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  const dotGrouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
  const spaceGrouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ")
  if (visible([`${whole}.${decimal}`, `${commaGrouped}.${decimal}`, `${spaceGrouped}.${decimal}`]))
    return "dot-decimal-visible"
  if (visible([`${whole},${decimal}`, `${dotGrouped},${decimal}`, `${spaceGrouped},${decimal}`]))
    return "comma-decimal-visible"
  if (!fraction && visible([whole, commaGrouped, spaceGrouped])) return "integer-visible"
  return "not-located-in-line-text"
}

/** Strip all document values before crossing the worker boundary or producing diagnostics. */
export function safeMeasurement(result, truth, error = null) {
  const candidates = result?.classified.evidence.candidates ?? []
  const labels = new Map((result?.classified.classifications ?? []).map((c) => [c.candidateId, c]))
  const matchingAmount = truth?.amount
    ? candidates.filter(
        (c) => c.type === "money" && decimalKey(c.normalizedValue) === decimalKey(truth.amount),
      )
    : []
  const bank = truth?.payee?.replace(/\s+/g, "").toUpperCase()
  const extractionIssues = result?.classified.evidence.issues ?? []
  const extractionCategories = extractionIssues.map((issue) =>
    /no extractable text/i.test(issue)
      ? "NO_TEXT_OCR_UNSUPPORTED"
      : /rotated pages/i.test(issue)
      ? "ROTATED_PAGE"
      : /orientation/i.test(issue)
      ? "TEXT_ORIENTATION"
      : /geometry/i.test(issue)
      ? "TEXT_GEOMETRY"
      : /unmapped/i.test(issue)
      ? "UNMAPPED_TEXT"
      : "OTHER_EXTRACTION_ISSUE",
  )
  return {
    status: error ? "error" : result.status,
    error,
    origin: !truth
      ? "unlabelled"
      : ["xml", "manual", "legacy-manual"].includes(truth.origin)
      ? truth.origin
      : "other",
    extracted: Boolean(result),
    extractionSupported: Boolean(result) && extractionIssues.length === 0,
    pages: result?.classified.evidence.pages.length ?? 0,
    tokens: result?.classified.evidence.tokens.length ?? 0,
    candidateCounts: Object.fromEntries(
      TYPES.map((type) => [type, candidates.filter((c) => c.type === type).length]),
    ),
    issues: [...new Set(result?.issues.map((i) => i.code) ?? [])],
    extractionIssues: [...new Set(extractionCategories)],
    knownAmount: Boolean(truth?.amount),
    knownAmountSyntax: knownAmountSyntax(result?.classified.evidence, truth),
    amountValuePresent: matchingAmount.length > 0,
    // Value-level support only: the corpus has no labelled occurrences or semantic classes.
    payableLabelPresent: matchingAmount.some(
      (c) => !labels.get(c.id)?.abstained && PAYABLE.has(labels.get(c.id)?.label),
    ),
    knownCurrency: Boolean(truth?.currency),
    currencyValuePresent:
      Boolean(truth?.currency) &&
      candidates.some((c) => c.type === "currency" && c.normalizedValue === truth.currency),
    knownIban: Boolean(bank),
    ibanValuePresent:
      Boolean(bank) && candidates.some((c) => c.type === "iban" && c.normalizedValue === bank),
    rawAmount: amountOutcome(result?.scorer, truth),
    finalAmount: amountOutcome(result?.amount, truth),
    finalIban: !bank
      ? "unlabelled"
      : !result?.destination
      ? "refused"
      : result.destination.kind === "iban" &&
        result.destination.value.replace(/\s+/g, "").toUpperCase() === bank
      ? "match"
      : "mismatch",
    settlementAuthorized: result?.settlementAuthorized ?? false,
  }
}

export function summarize(rows) {
  const count = (key) => rows.filter((r) => r[key]).length
  const histogram = (values) =>
    Object.fromEntries(
      [...new Set(values)].sort().map((value) => [value, values.filter((v) => v === value).length]),
    )
  const outcomes = (key) =>
    Object.fromEntries(
      ["match", "mismatch", "refused", "unlabelled"].map((value) => [
        value,
        rows.filter((r) => r[key] === value).length,
      ]),
    )
  return {
    documents: rows.length,
    statuses: histogram(rows.map((r) => r.status)),
    errors: histogram(rows.flatMap((r) => (r.error ? [r.error] : []))),
    labelOrigins: histogram(rows.map((r) => r.origin)),
    extraction: {
      completed: count("extracted"),
      withoutParserIssues: count("extractionSupported"),
      issueDocuments: histogram(rows.flatMap((r) => r.extractionIssues)),
      pages: rows.reduce((n, r) => n + r.pages, 0),
      tokens: rows.reduce((n, r) => n + r.tokens, 0),
      candidateCounts: Object.fromEntries(
        TYPES.map((type) => [type, rows.reduce((n, r) => n + r.candidateCounts[type], 0)]),
      ),
    },
    knownValuePresence: {
      amount: { present: count("amountValuePresent"), labelled: count("knownAmount") },
      currency: { present: count("currencyValuePresent"), labelled: count("knownCurrency") },
      iban: { present: count("ibanValuePresent"), labelled: count("knownIban") },
      payableLabelOnKnownAmount: {
        present: count("payableLabelPresent"),
        labelled: count("knownAmount"),
      },
    },
    knownAmountSyntax: histogram(rows.filter((r) => r.knownAmount).map((r) => r.knownAmountSyntax)),
    missingKnownAmountSyntax: histogram(
      rows.filter((r) => r.knownAmount && !r.amountValuePresent).map((r) => r.knownAmountSyntax),
    ),
    knownAmountsByOrigin: Object.fromEntries(
      ["xml", "manual", "legacy-manual", "other"].map((origin) => {
        const selected = rows.filter((r) => r.origin === origin && r.knownAmount)
        return [
          origin,
          {
            labelled: selected.length,
            present: selected.filter((r) => r.amountValuePresent).length,
          },
        ]
      }),
    ),
    rawAdapterScorerAmount: outcomes("rawAmount"),
    finalPreflightAmount: outcomes("finalAmount"),
    finalPreflightIban: outcomes("finalIban"),
    refusalIssueDocuments: histogram(rows.flatMap((r) => r.issues)),
    settlementAuthorizations: count("settlementAuthorized"),
  }
}

export async function pdfFiles(root) {
  const out = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    // Do not follow links out of the explicitly selected local corpus.
    if (entry.isDirectory()) out.push(...(await pdfFiles(path)))
    else if (entry.isFile() && /\.pdf$/i.test(entry.name)) out.push(path)
  }
  return out.sort()
}

async function readJson(path) {
  try {
    if ((await stat(path)).size > 10 * 1024 * 1024) throw new Error("label-size-limit")
    return JSON.parse(await readFile(path, "utf8"))
  } catch (error) {
    if (error?.code === "ENOENT") return null
    throw new Error("The selected corpus contains an unreadable label file")
  }
}

export async function loadLabels(root) {
  const truth = await readJson(join(root, "truth.json"))
  if (truth && (truth.version !== 1 || !truth.records || typeof truth.records !== "object"))
    throw new Error("Unsupported corpus label format")
  const records = new Map(Object.entries(truth?.records ?? {}))
  const legacy = await readJson(join(root, "invoices", "expected.json"))
  for (const [name, record] of Object.entries(legacy ?? {})) {
    const key = `invoices/${name}`
    if (!records.has(key))
      records.set(key, { amount: record.total, currency: record.currency, origin: "legacy-manual" })
  }
  for (const record of records.values()) {
    if (
      (record.amount != null && decimalKey(record.amount) === null) ||
      (record.currency != null && !/^[A-Z]{3}$/.test(record.currency)) ||
      (record.payee != null &&
        (typeof record.payee !== "string" || !/^[A-Z]{2}\d{2}[A-Z0-9\s]+$/i.test(record.payee)))
    )
      throw new Error("Invalid corpus label value")
  }
  return records
}

export function errorCode(error) {
  const message = String(error?.message ?? error)
  return /byte limit/i.test(message)
    ? "PDF_BYTE_LIMIT"
    : /page limit/i.test(message)
    ? "PDF_PAGE_LIMIT"
    : /token limit/i.test(message)
    ? "PDF_TOKEN_LIMIT"
    : /candidate limit/i.test(message)
    ? "CANDIDATE_LIMIT"
    : /password/i.test(message)
    ? "PDF_PASSWORD"
    : /not a pdf|invalid pdf/i.test(message)
    ? "PDF_INVALID"
    : "EXTRACTION_ERROR"
}

async function worker() {
  const { createServer } = await import("vite")
  const server = await createServer({
    root: resolve(HERE, ".."),
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  const { extractAndPreflightInvoice } = await server.ssrLoadModule(
    "/src/invoice/evidenceAdapter.ts",
  )
  process.once("message", async ({ path, truth }) => {
    let row
    try {
      if ((await stat(path)).size > 20 * 1024 * 1024) throw new Error("PDF byte limit exceeded")
      const bytes = new Uint8Array(await readFile(path))
      row = safeMeasurement(await extractAndPreflightInvoice(bytes), truth)
    } catch (error) {
      row = safeMeasurement(null, truth, errorCode(error))
    }
    process.send(row, () => process.exit(0))
  })
  process.send({ ready: true })
}

export async function isolatedMeasure(path, truth, timeoutMs) {
  return new Promise((resolveRow) => {
    const child = fork(fileURLToPath(import.meta.url), ["--worker"], {
      execArgv: ["--max-old-space-size=512"],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    })
    let done = false
    let ready = false
    const finish = (row) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.kill("SIGKILL")
      resolveRow(row)
    }
    const timer = setTimeout(() => finish(safeMeasurement(null, truth, "TIMEOUT")), timeoutMs)
    child.on("message", (message) => {
      if (message.ready) {
        ready = true
        child.send({ path, truth })
      } else finish(message)
    })
    child.on("error", () => finish(safeMeasurement(null, truth, "WORKER_ERROR")))
    child.on("exit", (code, signal) =>
      finish(
        safeMeasurement(
          null,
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

export async function evaluateCorpus({ corpus, timeoutMs = 30_000, concurrency = 2 }) {
  const root = resolve(corpus)
  const files = await pdfFiles(root)
  const labels = await loadLabels(root)
  const rows = []
  let next = 0
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < files.length) {
        const path = files[next++]
        rows.push(
          await isolatedMeasure(
            path,
            labels.get(relative(root, path).split("\\").join("/")),
            timeoutMs,
          ),
        )
        if (rows.length % 25 === 0)
          process.stderr.write(`Evaluated ${rows.length}/${files.length} local PDFs\n`)
      }
    }),
  )
  return {
    version: 1,
    scope:
      "All local PDFs; English language and born-digital status are not independently labelled",
    measurement:
      "Local extraction and existing scorer preflight; no cryptographic proofs or settlement",
    labelCaveat:
      "Existing cached manual/XML labels, not refreshed or independently revalidated; known value presence is not complete candidate recall or semantic accuracy",
    occurrenceCandidateRecall: null,
    fieldClassificationAccuracy: null,
    limits: {
      timeoutMs,
      concurrency,
      workerHeapMb: 512,
      maxBytes: 20 * 1024 * 1024,
      maxPages: 64,
      maxTokens: 100_000,
    },
    ...summarize(rows),
  }
}

async function main() {
  if (process.argv[2] === "--worker") return worker()
  const args = process.argv.slice(2)
  const options = { corpus: "", timeoutMs: 30_000, concurrency: 2 }
  for (let i = 0; i < args.length; i += 2) {
    const [key, value] = [args[i], args[i + 1]]
    if (key === "--corpus" && value) options.corpus = value
    else if (key === "--timeout-ms" && /^\d+$/.test(value)) options.timeoutMs = Number(value)
    else if (key === "--concurrency" && /^\d+$/.test(value)) options.concurrency = Number(value)
    else
      throw new Error(
        "Usage: node scripts/evaluate-invoice-corpus.mjs --corpus PATH [--timeout-ms 30000] [--concurrency 2]",
      )
  }
  if (!options.corpus)
    throw new Error("An explicit --corpus PATH is required; no documents are fetched")
  if (
    options.timeoutMs < 1000 ||
    options.timeoutMs > 120_000 ||
    options.concurrency < 1 ||
    options.concurrency > 4
  )
    throw new Error("Use a 1000–120000 ms timeout and 1–4 workers")
  console.log(JSON.stringify(await evaluateCorpus(options), null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    // Errors from PDF parsers or filesystem operations can contain private values and paths.
    console.error(
      "Corpus evaluation failed; verify the explicit corpus path, label format and local build",
    )
    process.exitCode = 1
  })
}

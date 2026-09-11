import { describe, expect, it } from "vitest"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { makeSyntheticPdf } from "../../front-core/test/invoice-evidence/fixtures"
import {
  compareModelCorpus,
  failedComparison,
  safeComparison,
  summarizeComparisons,
} from "../scripts/compare-invoice-model.mjs"

const runFile = promisify(execFile)
const truth = { amount: "42.50", currency: "GBP", origin: "manual" }
const artifact = {
  schemaVersion: 1,
  featureVersion: "invoice-context-hash-v1",
  id: "private-model-name",
  featureDimensions: 128,
  policy: { minimumProbability: 0.7, minimumMargin: 0.2 },
  heads: {},
}

/** Only fictitious values. These mocks exercise sanitization without running invoice parsers. */
function result() {
  return {
    status: "review-required",
    settlementAuthorized: false,
    classified: {
      evidence: {
        candidates: [
          { id: 0, type: "money", rawValue: "PRIVATE-CONTENT", normalizedValue: "42.50" },
        ],
        contexts: [{ candidateId: 0, value: "PRIVATE-CONTENT", left: "Amount due" }],
        issues: [],
        lines: [],
        pages: [{ page: 1 }],
        tokens: [{ text: "PRIVATE-TOKEN" }],
      },
      classifications: [{ candidateId: 0, label: "AMOUNT_DUE", abstained: false }],
    },
    records: [{ offset: 7, minor: 4250n, currency: 4670032, labelBiased: 10, emph: false }],
    issues: [{ code: "REFERENCE_UNSUPPORTED", detail: "PRIVATE-DETAIL" }],
    scorer: { amountMinor: "4250", currency: "GBP", margin: 100 },
    amount: null as null | { minor: string; currency: string; candidateId: number },
    destination: null,
  }
}

describe("paired local model comparison", () => {
  it("counts label and abstention changes without exposing document values", () => {
    const baseline = result()
    const trained = structuredClone(baseline)
    trained.classified.classifications[0] = {
      candidateId: 0,
      label: "OTHER_AMOUNT",
      abstained: true,
    }
    const row = safeComparison(baseline, trained, truth)
    expect(row.invariants).toEqual({
      checked: true,
      candidates: true,
      contexts: true,
      records: true,
      scorer: true,
      authorization: true,
    })
    expect(row.moneyChanges).toEqual({ compared: 1, labels: 1, abstentions: 1, either: 1 })
    expect(row.baseline.payableLabelPresent).toBe(true)
    expect(row.trained.payableLabelPresent).toBe(false)
    expect(JSON.stringify(row)).not.toContain("PRIVATE")
    expect(JSON.stringify(row)).not.toContain("42.50")
    expect(JSON.stringify(row)).not.toContain("4250")
  })

  it.each(["candidates", "contexts", "records", "scorer", "authorization"])(
    "quarantines %s invariant failures",
    (kind) => {
      const baseline = result()
      const trained = structuredClone(baseline)
      trained.status = "proof-preflight"
      trained.amount = { minor: "4250", currency: "GBP", candidateId: 0 }
      if (kind === "candidates") trained.classified.evidence.candidates[0].normalizedValue = "99.99"
      if (kind === "contexts")
        trained.classified.evidence.contexts[0].left = "PRIVATE-CHANGED-CONTEXT"
      if (kind === "records") trained.records[0].minor = 9999n
      if (kind === "scorer") trained.scorer.amountMinor = "9999"
      if (kind === "authorization") trained.settlementAuthorized = true
      const row = safeComparison(baseline, trained, truth)
      expect(row.invariants[kind]).toBe(false)
      expect(row.trained.error).toBe("COMPARISON_INVARIANT_FAILURE")
      expect(row.trained.finalAmount).toBe("refused")
      expect(row.trained.settlementAuthorized).toBe(false)
      expect(row.moneyChanges.compared).toBe(0)
      const report = summarizeComparisons([row])
      expect(report.invariants.failedDocuments).toBe(1)
      expect(report.invariants[kind + "Failures"]).toBe(1)
    },
  )

  it("compares integer types and record order exactly, independent of object-key order", () => {
    const baseline = result()
    baseline.records.push({ ...baseline.records[0], offset: 8, minor: 1000n })
    const reordered = structuredClone(baseline)
    reordered.records[0] = {
      emph: false,
      labelBiased: 10,
      currency: 4670032,
      minor: 4250n,
      offset: 7,
    }
    expect(safeComparison(baseline, reordered, truth).invariants.records).toBe(true)
    reordered.records.reverse()
    expect(safeComparison(baseline, reordered, truth).invariants.records).toBe(false)
    const typed = structuredClone(baseline)
    Object.assign(typed.records[0], { minor: "4250" })
    expect(safeComparison(baseline, typed, truth).invariants.records).toBe(false)
    Object.assign(typed.records[0], { minor: { bigint: "4250" } })
    expect(safeComparison(baseline, typed, truth).invariants.records).toBe(false)
  })

  it("keeps errors and unlabelled documents in both denominators and the transition matrices", () => {
    const baseline = result()
    const trained = structuredClone(baseline)
    trained.status = "proof-preflight"
    trained.amount = { minor: "4250", currency: "GBP", candidateId: 0 }
    const wrong = structuredClone(baseline)
    wrong.status = "proof-preflight"
    wrong.amount = { minor: "9900", currency: "GBP", candidateId: 0 }
    const rows = [
      safeComparison(baseline, trained, truth),
      safeComparison(wrong, baseline, truth),
      safeComparison(baseline, baseline, undefined),
      failedComparison(truth, "TIMEOUT"),
      failedComparison(truth, "MODEL_CLASSIFICATION_ERROR", baseline),
    ]
    const report = summarizeComparisons(rows)
    expect(report.documents).toBe(5)
    expect(report.baseline.documents).toBe(5)
    expect(report.trained.documents).toBe(5)
    expect(report.baseline.knownValuePresence.amount.labelled).toBe(4)
    expect(report.trained.knownValuePresence.amount.labelled).toBe(4)
    expect(report.paired.finalAmount.refused.match).toBe(1)
    expect(report.paired.finalAmount.mismatch.refused).toBe(1)
    expect(report.paired.finalAmount.unlabelled.unlabelled).toBe(1)
    expect(report.paired.finalAmount.refused.refused).toBe(2)
    const transitions = Object.values(report.paired.finalAmount).flatMap((row) =>
      Object.values(row),
    )
    expect(transitions.reduce((sum, count) => sum + count, 0)).toBe(5)
    expect(report.invariants.checked).toBe(3)
    expect(report.invariants.failedDocuments).toBe(0)
    expect(report.trained.errors).toEqual({ MODEL_CLASSIFICATION_ERROR: 1, TIMEOUT: 1 })
    expect(failedComparison(truth, "PRIVATE-ERROR").trained.error).toBe("COMPARISON_ERROR")
  })

  it("runs both classifiers through isolated local synthetic PDFs and retains processing errors", async () => {
    const directory = await mkdtemp(join(tmpdir(), "synthetic-paired-model-"))
    const modelPath = join(directory, "PRIVATE-MODEL.json")
    const file = "PRIVATE-DOCUMENT.pdf"
    const badFile = "PRIVATE-DAMAGED.pdf"
    try {
      await writeFile(modelPath, JSON.stringify(artifact))
      await writeFile(
        join(directory, file),
        makeSyntheticPdf([
          "Fictitious Example Ltd",
          "Amount Due GBP 42.50",
          "IBAN: GB82 WEST 1234 5698 7654 32",
        ]),
      )
      await writeFile(join(directory, badFile), "PRIVATE-INVALID-DOCUMENT")
      await writeFile(
        join(directory, "truth.json"),
        JSON.stringify({ version: 1, records: { [file]: truth, [badFile]: truth } }),
      )
      const report = await compareModelCorpus({
        corpus: directory,
        model: modelPath,
        concurrency: 1,
        timeoutMs: 60_000,
      })
      expect(report.documents).toBe(2)
      expect(report.baseline.extraction.completed).toBe(1)
      expect(report.trained.extraction.completed).toBe(1)
      expect(report.baseline.knownValuePresence.amount).toEqual({ present: 1, labelled: 2 })
      expect(report.trained.knownValuePresence.amount).toEqual({ present: 1, labelled: 2 })
      expect(report.baseline.errors).toEqual({ PDF_INVALID: 1 })
      expect(report.invariants).toEqual({
        checked: 1,
        failedDocuments: 0,
        candidatesFailures: 0,
        contextsFailures: 0,
        recordsFailures: 0,
        scorerFailures: 0,
        authorizationFailures: 0,
      })
      expect(report.changedMoneyLabels.either).toBe(0)
      expect(report.baseline.settlementAuthorizations).toBe(0)
      expect(report.trained.settlementAuthorizations).toBe(0)
      expect(report.fieldClassificationAccuracy).toBeNull()
      expect(JSON.stringify(report)).not.toContain("PRIVATE")
      expect(JSON.stringify(report)).not.toContain(artifact.id)
      expect(JSON.stringify(report)).not.toContain(directory)
      expect(JSON.stringify(report)).not.toContain("GB82")
      expect(JSON.stringify(report)).not.toContain("42.50")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 120_000)

  it("prints a fixed CLI failure instead of private JSON parse errors or paths", async () => {
    const directory = await mkdtemp(join(tmpdir(), "synthetic-model-error-"))
    try {
      const modelPath = join(directory, "PRIVATE-MODEL.json")
      await writeFile(modelPath, "PRIVATE-INVALID-MODEL")
      const script = fileURLToPath(new URL("../scripts/compare-invoice-model.mjs", import.meta.url))
      let output = { stdout: "", stderr: "", code: 0 }
      try {
        const completed = await runFile(process.execPath, [
          script,
          "--corpus",
          directory,
          "--model",
          modelPath,
        ])
        output = { ...completed, code: 0 }
      } catch (error) {
        const failed = error as { stdout: string; stderr: string; code: number }
        output = { stdout: failed.stdout, stderr: failed.stderr, code: failed.code }
      }
      expect(output.code).toBe(1)
      expect(output.stdout).toBe("")
      expect(output.stderr).toContain("Local model comparison failed")
      expect(output.stderr).not.toContain("PRIVATE")
      expect(output.stderr).not.toContain(directory)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

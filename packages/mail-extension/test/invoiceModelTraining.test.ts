import { beforeAll, describe, expect, it } from "vitest"
import type { SemanticLabel } from "@obsidion/core/types"
import {
  extractInvoiceEvidence,
  SEMANTIC_LABELS,
  trainLinearInvoiceModel,
  type InvoiceEvidenceClassifier,
} from "@obsidion/front-core/invoice-evidence"
import { makeSyntheticPdf } from "../../front-core/test/invoice-evidence/fixtures"
import { evaluateModelDocuments, fitAndEvaluateModel } from "../scripts/train-invoice-model.mjs"
import { syntheticModelDataset } from "../scripts/invoice-model-fixtures.mjs"

/** Every document is generated in memory here; no corpus or artifact files are opened. */
async function syntheticDocument(serial: number, split: string, above = false) {
  const entries = [
    { cue: "Balance due", value: `${100 + serial}.25`, label: "BALANCE_DUE" },
    { cue: "Subtotal", value: `${200 + serial}.50`, label: "SUBTOTAL" },
    { cue: "Tax", value: `${300 + serial}.75`, label: "TAX" },
    { cue: "Example amount", value: `${400 + serial}.95`, label: "OTHER_AMOUNT" },
  ]
  const evidence = await extractInvoiceEvidence(
    makeSyntheticPdf([
      "FICTITIOUS TRAINING TEST - NOT PAYABLE",
      "Synthetic Example Widgets Ltd",
      ...entries.flatMap((entry) =>
        above ? [entry.cue, `£${entry.value}`] : [`${entry.cue} £${entry.value}`],
      ),
    ]),
  )
  expect(evidence.issues).toEqual([])
  const annotations = entries.map((entry) => {
    const found = evidence.candidates.filter(
      (candidate) => candidate.type === "money" && candidate.normalizedValue === entry.value,
    )
    expect(found).toHaveLength(1)
    return { candidateId: found[0].id, label: entry.label as SemanticLabel }
  })
  return {
    id: evidence.documentSha256,
    groupId: `synthetic-training-test-${serial}`,
    split,
    provenance: "synthetic",
    candidates: evidence.candidates,
    contexts: evidence.contexts,
    labels: annotations.slice(0, 2),
    allAnnotations: annotations,
  }
}

let tiny: { version: number; documents: Awaited<ReturnType<typeof syntheticDocument>>[] }
beforeAll(async () => {
  tiny = {
    version: 1,
    documents: await Promise.all([
      syntheticDocument(1, "train"),
      syntheticDocument(2, "validation"),
      syntheticDocument(3, "test"),
    ]),
  }
})

describe("local semantic model training orchestration", () => {
  it("evaluates every candidate but excludes unlabelled values from every metric denominator", async () => {
    const document = structuredClone(tiny.documents[0])
    document.labels = document.allAnnotations.slice(0, 3)
    const [correct, abstained, wrong] = document.labels
    let calls = 0
    const classifier: InvoiceEvidenceClassifier = {
      id: "synthetic-metric-probe",
      async classify(input) {
        calls++
        expect(input.candidates).toEqual(document.candidates)
        expect(input.contexts).toEqual(document.contexts)
        expect(input.candidates.length).toBeGreaterThan(document.labels.length)
        expect(Object.isFrozen(input.candidates)).toBe(true)
        expect(input.candidates.every(Object.isFrozen)).toBe(true)
        return input.candidates
          .map((candidate) => {
            let label = SEMANTIC_LABELS[candidate.type][0]
            if (candidate.id === correct.candidateId) label = correct.label
            if (candidate.id === abstained.candidateId) label = abstained.label
            if (candidate.id === wrong.candidateId) label = "BALANCE_DUE"
            // Unannotated money also receives a payable label; it must not become a false positive.
            if (
              candidate.type === "money" &&
              !document.labels.some((row) => row.candidateId === candidate.id)
            )
              label = "BALANCE_DUE"
            return {
              candidateId: candidate.id,
              label,
              abstained: candidate.id === abstained.candidateId,
              scores: SEMANTIC_LABELS[candidate.type].map((allowed) => ({
                label: allowed,
                score: Number(allowed === label),
              })),
            }
          })
          .reverse()
      },
    }
    const report = await evaluateModelDocuments([document], classifier)
    expect(calls).toBe(1)
    expect(report).toMatchObject({
      documents: 1,
      groups: 1,
      correct: 1,
      wrong: 1,
      falsePayable: 1,
      annotatedPayable: 1,
    })
    expect(report.semantics).toMatchObject({
      annotated: 3,
      correct: 1,
      abstained: 1,
      wrongNonAbstained: 1,
      coverage: 2 / 3,
      accuracy: 1 / 3,
      conditionalAccuracy: 0.5,
    })
    expect(report.semantics.perClass["money:SUBTOTAL"]).toMatchObject({
      support: 1,
      truePositive: 0,
      falseNegative: 1,
      predicted: 0,
    })
    expect(report.semantics.perClass["money:BALANCE_DUE"]).toMatchObject({
      support: 1,
      truePositive: 1,
      falsePositive: 1,
      predicted: 2,
    })
    expect(Object.keys(report.semantics.perClass)).toEqual([
      "money:BALANCE_DUE",
      "money:SUBTOTAL",
      "money:TAX",
    ])
  })

  it("rejects incomplete classifier output even when every annotated candidate was returned", async () => {
    const document = structuredClone(tiny.documents[0])
    const classifier: InvoiceEvidenceClassifier = {
      id: "synthetic-incomplete-probe",
      async classify() {
        return document.labels.map((annotation) => ({
          ...annotation,
          abstained: false,
          scores: SEMANTIC_LABELS.money.map((label) => ({
            label,
            score: Number(label === annotation.label),
          })),
        }))
      },
    }
    await expect(evaluateModelDocuments([document], classifier)).rejects.toThrow(/omitted or added/)
  })

  it("trains exactly the explicit train annotations and leaves the test locked when validation cannot improve", async () => {
    const options = { featureDimensions: 128, epochs: 5, learningRate: 2 }
    const original = structuredClone(tiny)
    const { artifact, report } = await fitAndEvaluateModel(tiny, options)
    const train = tiny.documents[0]
    const expected = await trainLinearInvoiceModel(
      train.labels.map((annotation) => ({
        candidate: train.candidates.find((candidate) => candidate.id === annotation.candidateId)!,
        context: train.contexts.find((context) => context.candidateId === annotation.candidateId)!,
        label: annotation.label,
      })),
      options,
    )
    expect(artifact.heads).toEqual(expected.heads)
    expect(artifact.heads.money).toMatchObject({
      sampleCount: 2,
      trainedLabels: ["BALANCE_DUE", "SUBTOTAL"],
    })
    expect(Object.keys(artifact.heads)).toEqual(["money"])
    expect(report.baseline.validation.correct).toBe(2)
    expect(report).toMatchObject({
      validationGatePassed: false,
      testEvaluated: false,
      heldOutRegressionPassed: false,
      productionReady: false,
      settlementAuthorized: false,
    })
    expect(report.trained.test).toBeNull()
    expect(report.baseline.test).toBeNull()
    expect(artifact.policy).toEqual({ minimumProbability: 1, minimumMargin: 1 })
    expect(report.trained.validation.semantics).toMatchObject({
      annotated: 2,
      abstained: 2,
      coverage: 0,
    })
    expect(tiny).toEqual(original)
    expect(Object.isFrozen(tiny.documents[0].candidates)).toBe(false)
  })

  it("chooses weights and thresholds without consulting synthetic test annotations", async () => {
    const input = {
      version: 1,
      documents: await Promise.all([
        syntheticDocument(11, "train", true),
        syntheticDocument(12, "validation", true),
        syntheticDocument(13, "test", true),
      ]),
    }
    const options = { featureDimensions: 128, epochs: 150, learningRate: 2 }
    const result = await fitAndEvaluateModel(input, options)
    expect(result.report.validationGatePassed).toBe(true)
    expect(result.report.testEvaluated).toBe(true)
    expect(result.report.trained.validation.correct).toBe(2)
    expect(result.report.baseline.validation.correct).toBe(0)
    const altered = structuredClone(input)
    altered.documents[2].labels = altered.documents[2].labels.map((annotation) => ({
      ...annotation,
      label: "TAX",
    }))
    const counterfactual = await fitAndEvaluateModel(altered, options)
    expect(counterfactual.artifact).toEqual(result.artifact)
    expect(counterfactual.report.trained.validation).toEqual(result.report.trained.validation)
    expect(counterfactual.report.selectedPolicy).toEqual(result.report.selectedPolicy)
    expect(counterfactual.report.trained.test.correct).toBe(0)
    expect(counterfactual.report.trained.test.wrong).toBe(2)
    expect(result.report.trained.test.correct).toBe(2)
    expect(counterfactual.report.heldOutRegressionPassed).toBe(false)
  })

  it("keeps generated layout families separate and leaves extra extracted candidates unlabelled", async () => {
    const dataset = await syntheticModelDataset(makeSyntheticPdf, { documentsPerFamily: 1 })
    expect(dataset.documents).toHaveLength(12)
    expect(dataset.documents.filter((document) => document.split === "train")).toHaveLength(8)
    expect(dataset.documents.filter((document) => document.split === "validation")).toHaveLength(2)
    expect(dataset.documents.filter((document) => document.split === "test")).toHaveLength(2)
    expect(new Set(dataset.documents.map((document) => document.groupId)).size).toBe(12)
    expect(new Set(dataset.documents.map((document) => document.id)).size).toBe(12)
    for (const document of dataset.documents) {
      expect(document.labels).toHaveLength(6)
      expect(document.candidates.length).toBeGreaterThan(document.labels.length)
      expect(document.contexts).toHaveLength(document.candidates.length)
      expect(
        document.labels.every(
          (annotation) =>
            document.candidates.find((candidate) => candidate.id === annotation.candidateId)
              ?.type === "money",
        ),
      ).toBe(true)
      expect(document.provenance).toBe("synthetic")
    }
  })
})

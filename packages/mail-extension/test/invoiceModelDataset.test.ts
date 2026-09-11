import { describe, expect, it } from "vitest"
import {
  deterministicGroupSplit,
  partitionModelDataset,
  semanticMetrics,
  validateModelDataset,
} from "../scripts/invoice-model-dataset.mjs"

/** Fictitious DTOs only. The suite never opens invoices or private annotation files. */
function document(number = 1, split = "train") {
  const bbox = { x: 0.6, y: 0.7, width: 0.2, height: 0.02 }
  return {
    id: number.toString(16).padStart(64, "0"),
    groupId: `synthetic-group-${number}`,
    split,
    provenance: "synthetic",
    candidates: [0, 1].map((id) => ({
      id,
      type: "money",
      rawValue: "GBP 42.50",
      normalizedValue: "42.50",
      page: 1,
      tokenIds: [id],
      bbox: { ...bbox },
      span: { lineId: id, start: 11, end: 20 },
    })),
    contexts: [0, 1].map((candidateId) => ({
      candidateId,
      type: "money",
      value: "GBP 42.50",
      sameLine: "Amount Due GBP 42.50",
      left: "Amount Due",
      right: "",
      above: "",
      below: "",
      page: 1,
      bbox: { ...bbox },
      fontSize: 12,
      fontRelative: 1,
      bold: null,
      text: 'TYPE: "money"',
    })),
    labels: [{ candidateId: 0, label: "AMOUNT_DUE" }],
  }
}

const dataset = () => ({
  version: 1,
  documents: [document(1, "train"), document(2, "validation"), document(3, "test")],
})

describe("invoice model dataset", () => {
  it("keeps full inference batches and partial annotations in separate document groups", () => {
    const original = dataset()
    original.documents[0].contexts.reverse()
    const parts = partitionModelDataset(original)
    expect(
      Object.fromEntries(Object.entries(parts).map(([split, rows]) => [split, rows.length])),
    ).toEqual({ train: 1, validation: 1, test: 1, development: 0 })
    expect(parts.train[0].candidates).toHaveLength(2)
    expect(parts.train[0].contexts.map((context) => context.candidateId)).toEqual([0, 1])
    expect(parts.train[0].labels).toEqual([{ candidateId: 0, label: "AMOUNT_DUE" }])
    parts.train[0].candidates[0].rawValue = "changed copy"
    expect(original.documents[0].candidates[0].rawValue).toBe("GBP 42.50")
  })

  it("rejects both group leakage and duplicate documents, including hex-case aliases", () => {
    const grouped = dataset()
    grouped.documents[1].groupId = grouped.documents[0].groupId
    expect(() => validateModelDataset(grouped)).toThrow(/group crosses/)
    const duplicate = dataset()
    duplicate.documents[0].id = "a".repeat(64)
    duplicate.documents[1].id = "A".repeat(64)
    expect(() => validateModelDataset(duplicate)).toThrow(/Duplicate document/)
    const sameSplit = dataset()
    sameSplit.documents.push(structuredClone(sameSplit.documents[0]))
    expect(() => validateModelDataset(sameSplit)).toThrow(/Duplicate document/)
  })

  it("allows multiple documents from one group only within the same split", () => {
    const input = dataset()
    const sibling = document(4, "train")
    sibling.groupId = input.documents[0].groupId
    input.documents.push(sibling)
    expect(partitionModelDataset(input).train).toHaveLength(2)
  })

  it.each(["validation", "test"])("rejects weak %s gold while allowing weak training", (split) => {
    const input = dataset()
    input.documents[0].provenance = "weak"
    expect(partitionModelDataset(input).train[0].provenance).toBe("weak")
    input.documents.find((row) => row.split === split)!.provenance = "weak"
    expect(() => validateModelDataset(input)).toThrow(/Weak labels/)
  })

  it("requires annotated train, validation and test partitions", () => {
    const input = dataset()
    input.documents[2].split = "development"
    expect(() => partitionModelDataset(input)).toThrow(/annotated train/)
    input.documents[2].split = "test"
    input.documents[2].labels = []
    expect(validateModelDataset(input).documents[2].labels).toEqual([])
    expect(() => partitionModelDataset(input)).toThrow(/annotated train/)
  })

  it("retains unlabelled development documents without treating candidates as negatives", () => {
    const input = dataset()
    const development = document(4, "development")
    development.labels = []
    input.documents.push(development)
    const row = partitionModelDataset(input).development[0]
    expect(row.labels).toEqual([])
    expect(row.candidates).toHaveLength(2)
    expect(row.contexts).toHaveLength(2)
  })

  it.each(["missing", "duplicate", "foreign"])("rejects a %s context", (kind) => {
    const input = dataset()
    const row = input.documents[0]
    if (kind === "missing") row.contexts.pop()
    else row.contexts[1].candidateId = kind === "duplicate" ? 0 : 99
    expect(() => validateModelDataset(input)).toThrow(/context|batch/)
  })

  it("rejects candidate duplicates, foreign annotations and ambiguous labels", () => {
    const duplicated = dataset()
    duplicated.documents[0].candidates[1].id = 0
    expect(() => validateModelDataset(duplicated)).toThrow(/Duplicate candidate/)
    const missing = dataset()
    missing.documents[0].labels[0].candidateId = 99
    expect(() => validateModelDataset(missing)).toThrow(/Missing candidate/)
    const ambiguous = dataset()
    ambiguous.documents[0].labels.push({ candidateId: 0, label: "INVOICE_TOTAL" })
    expect(() => validateModelDataset(ambiguous)).toThrow(/duplicate semantic/)
    const wrongType = dataset()
    wrongType.documents[0].labels[0].label = "PAYMENT_IBAN"
    expect(() => validateModelDataset(wrongType)).toThrow(/not allowed/)
    const arrayLabel = dataset()
    Object.assign(arrayLabel.documents[0].labels[0], { label: ["AMOUNT_DUE", "INVOICE_TOTAL"] })
    expect(() => validateModelDataset(arrayLabel)).toThrow(/not allowed/)
  })

  it.each([NaN, Infinity, -1])("rejects invalid dimensions (%s)", (dimension) => {
    const input = dataset()
    input.documents[0].candidates[0].bbox.width = dimension
    expect(() => validateModelDataset(input)).toThrow(/geometry/)
    const context = dataset()
    context.documents[0].contexts[0].fontRelative = dimension
    expect(() => validateModelDataset(context)).toThrow(/font dimensions/)
  })

  it("rejects context/value disagreement and invalid source provenance", () => {
    const input = dataset()
    input.documents[0].contexts[0].value = "GBP 99.99"
    expect(() => validateModelDataset(input)).toThrow(/does not describe/)
    const source = dataset()
    source.documents[0].candidates[0].span.end = 10
    expect(() => validateModelDataset(source)).toThrow(/source span/)
    source.documents[0].candidates[0].span.end = 20
    source.documents[0].candidates[0].tokenIds = []
    expect(() => validateModelDataset(source)).toThrow(/token provenance/)
  })

  it("reports fixed validation errors without echoing document content or identifiers", () => {
    const input = dataset()
    input.documents[0].groupId = "PRIVATE-GROUP"
    input.documents[0].labels[0].label = "PRIVATE-LABEL"
    let message = ""
    try {
      validateModelDataset(input)
    } catch (error) {
      message = String(error)
    }
    expect(message).toContain("not allowed")
    expect(message).not.toContain("PRIVATE")
    expect(message).not.toContain(input.documents[0].id)
  })

  it("assigns groups deterministically without depending on document order or contents", () => {
    const groups = Array.from({ length: 100 }, (_, i) => `fictitious-template-${i}`)
    const first = groups.map((group) => deterministicGroupSplit(group))
    expect(first.slice(0, 6)).toEqual(["train", "train", "train", "train", "validation", "train"])
    const reverse = [...groups]
      .reverse()
      .map((group) => deterministicGroupSplit(group))
      .reverse()
    expect(reverse).toEqual(first)
    expect(new Set(first)).toEqual(new Set(["train", "validation", "test"]))
    expect(
      groups.map((group) => deterministicGroupSplit(group, "another-frozen-seed")),
    ).not.toEqual(first)
    expect(() => deterministicGroupSplit("")).toThrow(/nonempty/)
  })
})

describe("semantic metrics", () => {
  const gold = [
    { documentId: "synthetic-a", candidateId: 0, type: "money", label: "AMOUNT_DUE" },
    { documentId: "synthetic-a", candidateId: 1, type: "money", label: "AMOUNT_DUE" },
    { documentId: "synthetic-b", candidateId: 0, type: "money", label: "TAX" },
  ]
  const predictions = [
    { documentId: "synthetic-a", candidateId: 0, label: "AMOUNT_DUE", abstained: false },
    { documentId: "synthetic-a", candidateId: 1, label: "TAX", abstained: false },
    { documentId: "synthetic-b", candidateId: 0, label: "TAX", abstained: true },
    { documentId: "synthetic-b", candidateId: 1, label: "OTHER_AMOUNT", abstained: false },
  ]

  it("excludes unlabelled candidates and treats abstention as uncovered, not correct", () => {
    const result = semanticMetrics(gold, predictions)
    expect(result).toMatchObject({
      annotated: 3,
      correct: 1,
      abstained: 1,
      wrongNonAbstained: 1,
      coverage: 2 / 3,
      accuracy: 1 / 3,
      conditionalAccuracy: 1 / 2,
      macroF1: 1 / 3,
    })
    expect(result.perClass["money:AMOUNT_DUE"]).toMatchObject({
      support: 2,
      predicted: 1,
      precision: 1,
      recall: 0.5,
      f1: 2 / 3,
    })
    expect(result.perClass["money:TAX"]).toMatchObject({
      support: 1,
      predicted: 1,
      precision: 0,
      recall: 0,
      f1: 0,
    })
    expect(Object.keys(result.perClass)).toHaveLength(2)
    expect(JSON.stringify(result)).not.toContain("synthetic-")
  })

  it("uses null for undefined accuracy and zero F1 when every annotated field is abstained", () => {
    const result = semanticMetrics(
      gold,
      predictions.map((prediction) => ({ ...prediction, abstained: true })),
    )
    expect(result).toMatchObject({
      annotated: 3,
      correct: 0,
      abstained: 3,
      wrongNonAbstained: 0,
      coverage: 0,
      conditionalAccuracy: null,
      macroF1: 0,
    })
    expect(result.perClass["money:AMOUNT_DUE"].precision).toBeNull()
    expect(semanticMetrics([], predictions)).toMatchObject({
      annotated: 0,
      coverage: null,
      accuracy: null,
      conditionalAccuracy: null,
      perClass: {},
      macroF1: null,
    })
  })

  it("rejects missing or duplicate predictions and conflicting gold", () => {
    expect(() => semanticMetrics(gold, predictions.slice(1))).toThrow(/Missing prediction/)
    expect(() => semanticMetrics(gold, [...predictions, predictions[0]])).toThrow(
      /Duplicate semantic prediction/,
    )
    expect(() => semanticMetrics([...gold, { ...gold[0], label: "TAX" }], predictions)).toThrow(
      /ambiguous/,
    )
    expect(() =>
      semanticMetrics(
        gold,
        predictions.map((prediction) => ({ ...prediction, label: "PAYMENT_IBAN" })),
      ),
    ).toThrow(/not allowed/)
  })

  it("keeps shared label names separate by candidate type", () => {
    const labelled = [
      { documentId: "synthetic-a", candidateId: 0, type: "money", label: "IRRELEVANT" },
      { documentId: "synthetic-a", candidateId: 1, type: "name", label: "IRRELEVANT" },
    ]
    const result = semanticMetrics(
      labelled,
      labelled.map((row) => ({ ...row, abstained: false })),
    )
    expect(Object.keys(result.perClass)).toEqual(["money:IRRELEVANT", "name:IRRELEVANT"])
    expect(result.macroF1).toBe(1)
  })
})

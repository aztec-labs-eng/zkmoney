// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest"
import type { ClassifiedInvoiceEvidence } from "@obsidion/core/types"
import {
  classifyInvoiceEvidence,
  extractInvoiceEvidence,
  localBaselineClassifier,
} from "../../src/invoice-evidence/index.js"
import { makeSyntheticPdf, measureLabelledEvidence, syntheticInvoices } from "./fixtures.js"

describe("synthetic local invoice pipeline", () => {
  const results = new Map<string, ClassifiedInvoiceEvidence>()
  beforeAll(async () => {
    for (const fixture of syntheticInvoices) {
      results.set(
        fixture.id,
        await classifyInvoiceEvidence(
          await extractInvoiceEvidence(makeSyntheticPdf(fixture.lines)),
        ),
      )
    }
  }, 30_000)

  it.each(syntheticInvoices)("enumerates every annotated occurrence in $id", (fixture) => {
    const metrics = measureLabelledEvidence(fixture, results.get(fixture.id)!)
    expect(metrics.missed).toEqual([])
    expect(metrics.found).toBe(fixture.expected.length)
  })

  it.each(syntheticInvoices)("classifies the labelled fields in $id", (fixture) => {
    expect(measureLabelledEvidence(fixture, results.get(fixture.id)!).misclassified).toEqual([])
  })

  it("retains all six integer monetary candidates instead of choosing an amount", () => {
    const { evidence } = results.get("integer-balance")!
    expect(
      evidence.candidates
        .filter((value) => value.type === "money")
        .map((value) => value.normalizedValue),
    ).toEqual(
      expect.arrayContaining([
        "100000.00",
        "20000.00",
        "120000.00",
        "30000.00",
        "10000.00",
        "80000.00",
      ]),
    )
    expect(evidence).not.toHaveProperty("payment")
  })

  it("keeps candidate spans connected to PDF tokens and the document hash", () => {
    for (const { evidence } of results.values()) {
      expect(evidence.documentSha256).toMatch(/^[a-f0-9]{64}$/)
      expect(evidence.issues).toEqual([])
      for (const candidate of evidence.candidates) {
        const line = evidence.lines.find((value) => value.id === candidate.span.lineId)!
        expect(line.text.slice(candidate.span.start, candidate.span.end)).toBe(candidate.rawValue)
        expect(candidate.tokenIds.length).toBeGreaterThan(0)
        for (const id of candidate.tokenIds) {
          const token = evidence.tokens.find((value) => value.id === id)!
          expect(token.page).toBe(candidate.page)
          expect(token.source.documentSha256).toBe(evidence.documentSha256)
          expect(token.source.charEnd).toBeGreaterThan(token.source.charStart)
        }
      }
    }
  })

  it("has identical tokens, candidates and fixed contexts across repeated parses", async () => {
    const fixture = syntheticInvoices.find((value) => value.id === "split-money")!
    const again = await extractInvoiceEvidence(makeSyntheticPdf(fixture.lines))
    expect(again).toEqual(results.get(fixture.id)!.evidence)
    for (const context of again.contexts) {
      expect(context.text).toContain(context.value)
      expect(context.page).toBe(1)
      expect(context.fontRelative).toBeGreaterThan(0)
    }
    const amount = again.candidates.find(
      (value) => value.type === "money" && value.normalizedValue === "7000.00",
    )!
    expect(amount.tokenIds.length).toBeGreaterThanOrEqual(2)
    const context = again.contexts.find((value) => value.candidateId === amount.id)!
    expect(context.left).toContain("Balance Due")
    expect(context.below).toContain("Payment details")
  })

  it("passes every deterministic candidate and matching context to a replaceable model", async () => {
    const evidence = results.get("decimal-balance")!.evidence
    let calls = 0
    const classified = await classifyInvoiceEvidence(evidence, {
      id: "complete-batch-test",
      async classify(input) {
        calls++
        expect(input.candidates).toEqual(evidence.candidates)
        expect(input.contexts).toEqual(evidence.contexts)
        return localBaselineClassifier.classify(input)
      },
    })
    expect(calls).toBe(1)
    expect(classified.classifications).toHaveLength(evidence.candidates.length)
    expect(classified).not.toHaveProperty("payment")
  })

  it("rejects missing, duplicated, invented, and value-bearing model outputs", async () => {
    const evidence = results.get("decimal-balance")!.evidence
    const labels = results.get("decimal-balance")!.classifications
    const outputs = [
      labels.slice(1),
      [...labels.slice(1), labels[1]],
      [{ ...labels[0], candidateId: 999999 }, ...labels.slice(1)],
      [{ ...labels[0], normalizedValue: "0.01" }, ...labels.slice(1)],
    ]
    for (const output of outputs) {
      await expect(
        classifyInvoiceEvidence(evidence, {
          id: "invalid-test",
          async classify() {
            return output
          },
        }),
      ).rejects.toThrow()
    }
  })
})

// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest"
import type {
  CandidateContext,
  CandidateType,
  InvoiceCandidate,
  SemanticLabel,
} from "@obsidion/core/types"
import { localBaselineClassifier, SEMANTIC_LABELS } from "../../src/invoice-evidence/classifier.js"
import {
  createLinearInvoiceClassifier,
  encodeInvoiceFeatures,
  trainLinearInvoiceModel,
  validateLinearInvoiceModel,
  type LinearInvoiceModelArtifact,
  type LinearInvoiceTrainingSample,
} from "../../src/invoice-evidence/linearModel.js"

function sample(
  label: SemanticLabel,
  cue: string,
  position: "left" | "right" | "above" = "above",
  id = 0,
  value = "£12.50",
  type: CandidateType = "money",
): LinearInvoiceTrainingSample {
  const bbox = { x: 0.6, y: 0.5, width: 0.15, height: 0.02 }
  const candidate: InvoiceCandidate = {
    id,
    type,
    rawValue: value,
    normalizedValue: value.replace("£", ""),
    tokenIds: [id],
    page: 1,
    bbox,
    span: { lineId: id, start: 0, end: value.length },
  }
  const context: CandidateContext = {
    candidateId: id,
    type,
    value,
    sameLine: position === "above" ? value : `${cue} ${value}`,
    left: "",
    right: "",
    above: "",
    below: "Thank you for your business",
    page: 1,
    bbox,
    fontSize: 12,
    fontRelative: 1,
    bold: false,
    text: "Not an encoded channel",
  }
  context[position] = cue
  return { candidate, context, label }
}

function batch(samples: readonly LinearInvoiceTrainingSample[]) {
  return { candidates: samples.map((s) => s.candidate), contexts: samples.map((s) => s.context) }
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

const annotationPhrases: [SemanticLabel, string[]][] = [
  ["BALANCE_DUE", ["Balance Due", "Outstanding balance", "Remaining balance"]],
  ["SUBTOTAL", ["Subtotal", "Net subtotal", "Total before tax"]],
  ["AMOUNT_PAID", ["Deposit received", "Amount paid", "Payment received"]],
]
const training = annotationPhrases.flatMap(([label, cues], labelIndex) =>
  cues.flatMap((cue, cueIndex) =>
    (["above", "left", "right"] as const).map((position, positionIndex) =>
      sample(
        label,
        cue,
        position,
        labelIndex * 9 + cueIndex * 3 + positionIndex,
        `£${13 + labelIndex + cueIndex}.00`,
      ),
    ),
  ),
)

let artifact: LinearInvoiceModelArtifact
beforeAll(async () => {
  artifact = await trainLinearInvoiceModel(training, {
    id: "synthetic-linear-test",
    epochs: 300,
    learningRate: 2,
    policy: { minimumProbability: 0.65, minimumMargin: 0.15 },
  })
})

describe("deterministic invoice features", () => {
  it("masks amounts, numeric references and source identifiers in every text channel", () => {
    const a = sample("BALANCE_DUE", "Balance Due", "above", 1, "£1.25")
    const b = sample("BALANCE_DUE", "Balance Due", "above", 92, "£98765.43")
    for (const [entry, reference] of [
      [a, "INV-2026-1234"],
      [b, "INV-2099-9876"],
    ] as const) {
      for (const channel of ["left", "right", "above", "below", "sameLine"] as const)
        entry.context[channel] = `Balance due ${entry.candidate.rawValue} invoice ${reference}`
    }
    expect(encodeInvoiceFeatures(a.candidate, a.context)).toEqual(
      encodeInvoiceFeatures(b.candidate, b.context),
    )
    const nameA = sample("SUPPLIER_NAME", "Supplier", "left", 1, "Synthetic Apple Ltd", "name")
    const nameB = sample("SUPPLIER_NAME", "Supplier", "left", 2, "Synthetic Berry Ltd", "name")
    expect(encodeInvoiceFeatures(nameA.candidate, nameA.context)).toEqual(
      encodeInvoiceFeatures(nameB.candidate, nameB.context),
    )
  })

  it("preserves nearby direction, separate above/below cues and bounded geometry", () => {
    const a = sample("BALANCE_DUE", "Balance Due", "above")
    const encoded = encodeInvoiceFeatures(a.candidate, a.context)
    const below = structuredClone(a)
    below.context.below = below.context.above
    below.context.above = ""
    expect(encodeInvoiceFeatures(below.candidate, below.context)).not.toEqual(encoded)
    const moved = structuredClone(a)
    moved.context.bbox = { x: 10, y: -2, width: 2, height: 3 }
    moved.context.fontRelative = 20
    const features = encodeInvoiceFeatures(moved.candidate, moved.context)
    expect(features.values.every((value) => Number.isFinite(value) && Math.abs(value) <= 1)).toBe(
      true,
    )
    expect(features.indices).toEqual([...features.indices].sort((x, y) => x - y))
    expect(new Set(features.indices).size).toBe(features.indices.length)
    expect(features).not.toEqual(encoded)
    expect(() => encodeInvoiceFeatures(a.candidate, a.context, 127)).toThrow()
  })
})

describe("trainable local linear classifier", () => {
  it("learns semantic distinctions on separate synthetic values and label positions", async () => {
    const heldOut = annotationPhrases.flatMap(([label, cues], i) =>
      (["above", "left", "right"] as const).map((position, j) =>
        sample(label, `Current ${cues[j]}`, position, i * 3 + j, `£${50000 + i * 37 + j}.83`),
      ),
    )
    const baseline = await localBaselineClassifier.classify(batch(heldOut))
    expect(baseline.filter((result, i) => i % 3 === 0 && result.abstained)).toHaveLength(3)
    const results = await createLinearInvoiceClassifier(artifact).classify(batch(heldOut))
    expect(results.map((result) => result.label)).toEqual(heldOut.map((entry) => entry.label))
    expect(results.every((result) => !result.abstained)).toBe(true)
  })

  it("learns the nearest cue in a row containing competing distant labels", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => {
      const near = i % 2 ? "Subtotal" : "Balance Due"
      const far = i % 2 ? "Balance Due" : "Subtotal"
      return sample(
        i % 2 ? "SUBTOTAL" : "BALANCE_DUE",
        `${far} £1000 description units rate details ${near}`,
        "left",
        i,
        `£${20 + i}.00`,
      )
    })
    const model = await trainLinearInvoiceModel(rows, {
      epochs: 200,
      learningRate: 2,
      policy: { minimumProbability: 0.65, minimumMargin: 0.15 },
    })
    const heldOut = rows.slice(0, 2).map((entry) => {
      const value = "£951.97"
      const next = structuredClone(entry)
      next.candidate.rawValue = next.context.value = value
      next.candidate.normalizedValue = "951.97"
      next.context.sameLine = `${next.context.left} ${value}`
      return next
    })
    const results = await createLinearInvoiceClassifier(model).classify(batch(heldOut))
    expect(results.map((result) => result.label)).toEqual(heldOut.map((entry) => entry.label))
    expect(results.every((result) => !result.abstained)).toBe(true)
  })

  it("matches the serialized training parameters exactly at runtime and is reproducible", async () => {
    const options = { featureDimensions: 128, epochs: 25, learningRate: 2 }
    const a = await trainLinearInvoiceModel(training.slice(0, 18), options)
    const b = await trainLinearInvoiceModel(training.slice(0, 18), options)
    expect(a).toEqual(b)
    const entry = sample("BALANCE_DUE", "Balance Due", "left", 90, "£991.80")
    const features = encodeInvoiceFeatures(entry.candidate, entry.context, a.featureDimensions)
    const head = a.heads.money!
    const expected = head.weights.map((weights, label) =>
      features.indices.reduce(
        (sum, index, i) => sum + weights[index] * features.values[i],
        head.bias[label],
      ),
    )
    const [result] = await createLinearInvoiceClassifier(JSON.parse(JSON.stringify(a))).classify(
      batch([entry]),
    )
    expect(result.scores.map((score) => score.score)).toEqual(expected)
    expect(result.scores.map((score) => score.label)).toEqual(SEMANTIC_LABELS.money)
    const serialized = JSON.stringify(a)
    expect(serialized).not.toContain("Deposit received")
    expect(serialized).not.toContain("£")
    expect(serialized).not.toContain("vocabulary")
  })

  it("preserves the complete batch and uses unchanged baseline decisions for untrained types", async () => {
    const entries = [
      sample("BALANCE_DUE", "Balance Due", "above", 8),
      sample("PAYMENT_IBAN", "IBAN", "left", 3, "GB82 WEST 1234 5698 7654 32", "iban"),
      sample("PAYMENT_REFERENCE", "Payment reference", "left", 17, "SYNTH-572", "reference"),
    ]
    const input = freeze(batch(entries))
    const before = structuredClone(input)
    const expected = await localBaselineClassifier.classify(input)
    const spy = vi.spyOn(localBaselineClassifier, "classify")
    try {
      const output = await createLinearInvoiceClassifier(artifact).classify(input)
      expect(spy).toHaveBeenCalledTimes(1)
      expect(spy.mock.calls[0][0]).toEqual(input)
      expect(output.map((result) => result.candidateId)).toEqual([8, 3, 17])
      expect(output.slice(1)).toEqual(expected.slice(1))
      expect(
        output.every(
          (result) => Object.keys(result).sort().join(",") === "abstained,candidateId,label,scores",
        ),
      ).toBe(true)
      expect(input).toEqual(before)
    } finally {
      spy.mockRestore()
    }
  })

  it("copies artifacts and input before asynchronous processing", async () => {
    const loaded = structuredClone(artifact)
    const classifier = createLinearInvoiceClassifier(loaded)
    loaded.heads.money!.bias.fill(64)
    loaded.heads.money!.weights.forEach((row) => row.fill(-64))
    const input = batch([sample("BALANCE_DUE", "Balance Due", "above")])
    const expected = await createLinearInvoiceClassifier(artifact).classify(structuredClone(input))
    const pending = classifier.classify(input)
    input.candidates[0].rawValue = "mutated"
    input.contexts[0].above = "Subtotal"
    expect(await pending).toEqual(expected)
    const copied = validateLinearInvoiceModel(artifact)
    copied.heads.money!.bias[0] = 64
    expect(artifact.heads.money!.bias[0]).not.toBe(64)
  })

  it("abstains on tied logits and explicit policy thresholds", async () => {
    const tied = structuredClone(artifact)
    tied.heads.money!.bias.fill(0)
    tied.heads.money!.weights.forEach((row) => row.fill(0))
    tied.policy = { minimumProbability: 0, minimumMargin: 0 }
    const input = batch([sample("BALANCE_DUE", "Balance Due")])
    const [result] = await createLinearInvoiceClassifier(tied).classify(input)
    expect(result).toMatchObject({ abstained: true, label: "OTHER_AMOUNT" })
    const strict = { ...artifact, policy: { minimumProbability: 1, minimumMargin: 1 } }
    expect((await createLinearInvoiceClassifier(strict).classify(input))[0].abstained).toBe(true)
  })

  it("keeps disabled heads abstaining when finite logits saturate softmax", async () => {
    const saturated = structuredClone(artifact)
    const head = saturated.heads.money!
    head.weights.forEach((row) => row.fill(0))
    head.bias.fill(-64)
    head.bias[head.labels.indexOf("BALANCE_DUE")] = 64
    const input = batch([sample("BALANCE_DUE", "Balance Due")])
    for (const policy of [
      { minimumProbability: 1, minimumMargin: 0 },
      { minimumProbability: 0, minimumMargin: 1 },
      { minimumProbability: 1, minimumMargin: 1 },
    ]) {
      const [result] = await createLinearInvoiceClassifier({ ...saturated, policy }).classify(input)
      expect(result).toMatchObject({ abstained: true, label: "OTHER_AMOUNT" })
    }
    const [enabled] = await createLinearInvoiceClassifier({
      ...saturated,
      policy: { minimumProbability: 0.9, minimumMargin: 0.2 },
    }).classify(input)
    expect(enabled).toMatchObject({ abstained: false, label: "BALANCE_DUE" })
  })

  it("keeps one-class training on the baseline and never mutates annotations", async () => {
    const samples = freeze(training.slice(0, 9))
    const trained = await trainLinearInvoiceModel(samples, { epochs: 1 })
    expect(trained.heads).toEqual({})
    expect(await createLinearInvoiceClassifier(trained).classify(batch(samples))).toEqual(
      await localBaselineClassifier.classify(batch(samples)),
    )
  })

  it("rejects incomplete batches and invalid explicit gold labels", async () => {
    const classifier = createLinearInvoiceClassifier(artifact)
    const input = batch(training.slice(0, 2))
    await expect(
      classifier.classify({ ...input, contexts: input.contexts.slice(0, 1) }),
    ).rejects.toThrow()
    await expect(
      classifier.classify({ ...input, contexts: [input.contexts[0], input.contexts[0]] }),
    ).rejects.toThrow()
    await expect(
      classifier.classify({
        candidates: [input.candidates[0], input.candidates[0]],
        contexts: input.contexts,
      }),
    ).rejects.toThrow()
    const wrong = structuredClone(training.slice(0, 1))
    wrong[0].label = "PAYMENT_IBAN"
    await expect(trainLinearInvoiceModel(wrong)).rejects.toThrow()
    await expect(trainLinearInvoiceModel([])).rejects.toThrow()
    await expect(trainLinearInvoiceModel(training, { learningRate: NaN })).rejects.toThrow()
  })

  it("honors cancellation before and during inference and training", async () => {
    const already = new AbortController()
    already.abort()
    await expect(trainLinearInvoiceModel(training, {}, already.signal)).rejects.toMatchObject({
      name: "AbortError",
    })
    await expect(
      createLinearInvoiceClassifier(artifact).classify(batch(training), already.signal),
    ).rejects.toMatchObject({ name: "AbortError" })
    const duringTrain = new AbortController()
    const pendingTrain = trainLinearInvoiceModel(training, { epochs: 1000 }, duringTrain.signal)
    setTimeout(() => duringTrain.abort(), 0)
    await expect(pendingTrain).rejects.toMatchObject({ name: "AbortError" })
    const duringInference = new AbortController()
    const pendingInference = createLinearInvoiceClassifier(artifact).classify(
      batch(training),
      duringInference.signal,
    )
    queueMicrotask(() => duringInference.abort())
    await expect(pendingInference).rejects.toMatchObject({ name: "AbortError" })
  })
})

describe("untrusted learned artifacts", () => {
  it.each([
    [
      "schema",
      (value: any) => {
        value.schemaVersion = 2
      },
    ],
    [
      "feature version",
      (value: any) => {
        value.featureVersion = "unknown"
      },
    ],
    [
      "unbounded dimensions",
      (value: any) => {
        value.featureDimensions = 1e9
      },
    ],
    [
      "extra payment field",
      (value: any) => {
        value.payment = { amount: 123 }
      },
    ],
    [
      "foreign type",
      (value: any) => {
        value.heads.payment = value.heads.money
      },
    ],
    [
      "foreign label",
      (value: any) => {
        value.heads.money.labels[0] = "PAYMENT_IBAN"
      },
    ],
    [
      "reordered labels",
      (value: any) => {
        value.heads.money.labels.reverse()
      },
    ],
    [
      "untrained foreign label",
      (value: any) => {
        value.heads.money.trainedLabels[0] = "PAYMENT_IBAN"
      },
    ],
    [
      "nonfinite bias",
      (value: any) => {
        value.heads.money.bias[0] = Infinity
      },
    ],
    [
      "nonfinite weight",
      (value: any) => {
        value.heads.money.weights[0][0] = NaN
      },
    ],
    [
      "unbounded weight",
      (value: any) => {
        value.heads.money.weights[0][0] = 65
      },
    ],
    [
      "missing weight",
      (value: any) => {
        value.heads.money.weights[0].pop()
      },
    ],
    [
      "sparse weights",
      (value: any) => {
        delete value.heads.money.weights[0][0]
      },
    ],
    [
      "invalid policy",
      (value: any) => {
        value.policy.minimumMargin = -1
      },
    ],
    [
      "stored vocabulary",
      (value: any) => {
        value.heads.money.vocabulary = ["private text"]
      },
    ],
  ])("fails closed for %s", (_, mutate) => {
    const invalid = structuredClone(artifact)
    mutate(invalid)
    expect(() => validateLinearInvoiceModel(invalid)).toThrow()
    expect(() => createLinearInvoiceClassifier(invalid)).toThrow()
  })
})

import type {
  CandidateContext,
  CandidateType,
  InvoiceCandidate,
  SemanticLabel,
} from "@obsidion/core/types"
import {
  localBaselineClassifier,
  SEMANTIC_LABELS,
  type InvoiceEvidenceClassifier,
} from "./classifier.js"

export const LINEAR_INVOICE_FEATURE_VERSION = "invoice-context-hash-v1" as const
const TYPES = Object.keys(SEMANTIC_LABELS) as CandidateType[]
const LAYOUT_DIMENSIONS = 24
const MAX_PARAMETER = 64
const FALLBACK: Record<CandidateType, SemanticLabel> = {
  money: "OTHER_AMOUNT",
  currency: "OTHER_CURRENCY",
  iban: "OTHER_IBAN",
  sort_code: "OTHER_SORT_CODE",
  account_number: "OTHER_ACCOUNT_NUMBER",
  reference: "OTHER_REFERENCE",
  date: "OTHER_DATE",
  name: "OTHER_NAME",
}

export type LinearInvoicePolicy = {
  /** Uncalibrated abstention thresholds. Either threshold at 1 disables all trained heads. */
  minimumProbability: number
  minimumMargin: number
}

export type LinearInvoiceHead = {
  labels: SemanticLabel[]
  trainedLabels: SemanticLabel[]
  weights: number[][]
  bias: number[]
  sampleCount: number
}

/** Contains no training text or vocabulary. Hashed parameters are not a privacy guarantee. */
export type LinearInvoiceModelArtifact = {
  schemaVersion: 1
  featureVersion: typeof LINEAR_INVOICE_FEATURE_VERSION
  id: string
  featureDimensions: number
  policy: LinearInvoicePolicy
  heads: Partial<Record<CandidateType, LinearInvoiceHead>>
}

export type LinearInvoiceTrainingSample = {
  candidate: InvoiceCandidate
  context: CandidateContext
  label: SemanticLabel
}

export type LinearInvoiceTrainOptions = {
  id?: string
  /** Power of two, 128–8192. Default 1024. */
  featureDimensions?: number
  /** Deterministic full-batch gradient descent, 1–2000 epochs. Default 200. */
  epochs?: number
  /** (0, 10]. Default 1. */
  learningRate?: number
  /** L2 coefficient in [0, 1]. Default .001. */
  l2?: number
  balanceClasses?: boolean
  /** Defaults to probability .7 and margin .2; neither threshold implies calibration. */
  policy?: LinearInvoicePolicy
}

export type SparseInvoiceFeatures = { indices: number[]; values: number[] }

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

function keys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return (
    Object.keys(value).length === expected.length &&
    Object.keys(value).every((k) => expected.includes(k))
  )
}

function finite(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
}

function dimensions(value: unknown): value is number {
  return finite(value, 128, 8192) && Number.isInteger(value) && (value & (value - 1)) === 0
}

function policy(value: unknown): LinearInvoicePolicy {
  if (
    !object(value) ||
    !keys(value, ["minimumProbability", "minimumMargin"]) ||
    !finite(value.minimumProbability, 0, 1) ||
    !finite(value.minimumMargin, 0, 1)
  )
    throw new Error("Invalid linear model abstention policy")
  return { minimumProbability: value.minimumProbability, minimumMargin: value.minimumMargin }
}

function vector(value: unknown, length: number): number[] {
  if (!Array.isArray(value) || value.length !== length)
    throw new Error("Invalid linear model vector")
  return Array.from(value, (entry) => {
    if (!finite(entry, -MAX_PARAMETER, MAX_PARAMETER))
      throw new Error("Invalid linear model parameter")
    return entry
  })
}

/** Validates an untrusted JSON artifact and returns independent, serializable parameter arrays. */
export function validateLinearInvoiceModel(value: unknown): LinearInvoiceModelArtifact {
  if (
    !object(value) ||
    !keys(value, [
      "schemaVersion",
      "featureVersion",
      "id",
      "featureDimensions",
      "policy",
      "heads",
    ]) ||
    value.schemaVersion !== 1 ||
    value.featureVersion !== LINEAR_INVOICE_FEATURE_VERSION ||
    typeof value.id !== "string" ||
    !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(value.id) ||
    !dimensions(value.featureDimensions) ||
    !object(value.heads) ||
    Object.keys(value.heads).some((type) => !TYPES.includes(type as CandidateType))
  )
    throw new Error("Invalid linear invoice model artifact")
  const heads: LinearInvoiceModelArtifact["heads"] = {}
  for (const type of TYPES) {
    if (!Object.hasOwn(value.heads, type)) continue
    const head = value.heads[type]
    const labels = SEMANTIC_LABELS[type]
    if (
      !object(head) ||
      !keys(head, ["labels", "trainedLabels", "weights", "bias", "sampleCount"]) ||
      !Array.isArray(head.labels) ||
      head.labels.length !== labels.length ||
      labels.some((label, index) => (head.labels as unknown[])[index] !== label) ||
      !Array.isArray(head.trainedLabels) ||
      head.trainedLabels.length < 2 ||
      head.trainedLabels.length > labels.length ||
      new Set(head.trainedLabels).size !== head.trainedLabels.length ||
      Array.from(head.trainedLabels).some((label) => !labels.includes(label)) ||
      !Number.isSafeInteger(head.sampleCount) ||
      (head.sampleCount as number) < head.trainedLabels.length ||
      (head.sampleCount as number) > 20_000 ||
      !Array.isArray(head.weights) ||
      head.weights.length !== labels.length
    )
      throw new Error("Invalid linear invoice model head")
    heads[type] = {
      labels: [...labels],
      trainedLabels: labels.filter((label) =>
        (head.trainedLabels as SemanticLabel[]).includes(label),
      ),
      weights: Array.from(head.weights, (row) => vector(row, value.featureDimensions as number)),
      bias: vector(head.bias, labels.length),
      sampleCount: head.sampleCount as number,
    }
  }
  return {
    schemaVersion: 1,
    featureVersion: LINEAR_INVOICE_FEATURE_VERSION,
    id: value.id,
    featureDimensions: value.featureDimensions,
    policy: policy(value.policy),
    heads,
  }
}

function validatePair(candidate: InvoiceCandidate, context: CandidateContext): void {
  if (
    !candidate ||
    !context ||
    !Number.isSafeInteger(candidate.id) ||
    candidate.id < 0 ||
    !TYPES.includes(candidate.type) ||
    context.candidateId !== candidate.id ||
    context.type !== candidate.type ||
    typeof candidate.rawValue !== "string" ||
    typeof candidate.normalizedValue !== "string" ||
    candidate.rawValue.length > 16_384 ||
    candidate.normalizedValue.length > 16_384 ||
    context.value !== candidate.rawValue ||
    context.page !== candidate.page ||
    !Number.isSafeInteger(candidate.page) ||
    candidate.page < 1 ||
    [context.left, context.right, context.above, context.below, context.sameLine].some(
      (text) => typeof text !== "string",
    ) ||
    !context.bbox ||
    [context.bbox.x, context.bbox.y, context.bbox.width, context.bbox.height].some(
      (n) => !Number.isFinite(n),
    ) ||
    (context.fontRelative !== null && !finite(context.fontRelative, 0, 1e6)) ||
    (context.fontSize !== null && !finite(context.fontSize, 0, 1e6)) ||
    (context.bold !== null && typeof context.bold !== "boolean")
  )
    throw new Error("Invalid linear classifier candidate/context pair")
}

// Hashing avoids a learned vocabulary; changing any tokenization/layout rule needs a new feature version.
function hash(text: string): number {
  let result = 2166136261
  for (let i = 0; i < text.length; i++) result = Math.imul(result ^ text.charCodeAt(i), 16777619)
  return result >>> 0
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+(?:[\/._:@-][a-z0-9]+)*|[£€$¥]/g) ?? []
}

function maskedWords(text: string, masks: readonly string[][]): string[] {
  const tokens = words(text.slice(0, 4096))
  const result: string[] = []
  for (let i = 0; i < tokens.length; ) {
    const mask = masks.find(
      (parts) => parts.length > 0 && parts.every((part, offset) => tokens[i + offset] === part),
    )
    if (mask) {
      result.push("<value>")
      i += mask.length
    } else {
      result.push(/[0-9]/.test(tokens[i]) ? "<number>" : tokens[i])
      i++
    }
  }
  return result
}

/** Fixed, bounded context/layout encoding. Never consumes context.text or candidate identifiers as features. */
export function encodeInvoiceFeatures(
  candidate: InvoiceCandidate,
  context: CandidateContext,
  featureDimensions = 1024,
): SparseInvoiceFeatures {
  if (!dimensions(featureDimensions)) throw new Error("Invalid linear feature dimensions")
  validatePair(candidate, context)
  const masks = [words(candidate.rawValue), words(candidate.normalizedValue)].sort(
    (a, b) => b.length - a.length,
  )
  const left = maskedWords(context.left, masks)
  const right = maskedWords(context.right, masks)
  const above = maskedWords(context.above, masks)
  const below = maskedWords(context.below, masks)
  const line = maskedWords(context.sameLine, masks)
  const channels: [string, string[]][] = [
    ["left", left.slice(-80)],
    ["right", right.slice(0, 80)],
    ["near-left", left.slice(-6)],
    ["near-right", right.slice(0, 6)],
    ["above", above.slice(0, 80)],
    ["below", below.slice(0, 80)],
    ["line", line.slice(0, 120)],
  ]
  const features = new Map<number, number>()
  const seen = new Set<string>()
  const add = (key: string) => {
    if (seen.has(key)) return
    seen.add(key)
    const code = hash(key)
    const index = LAYOUT_DIMENSIONS + ((code >>> 1) % (featureDimensions - LAYOUT_DIMENSIONS))
    features.set(index, (features.get(index) ?? 0) + (code & 1 ? 1 : -1))
  }
  for (const [channel, tokens] of channels) {
    for (let i = 0; i < tokens.length; i++) {
      add(`${channel}:u:${tokens[i]}`)
      if (i > 0) add(`${channel}:b:${tokens[i - 1]} ${tokens[i]}`)
      // Shared cue features transfer evidence across label positions; channel features retain direction.
      if (channel !== "line") {
        add(`cue:u:${tokens[i]}`)
        if (i > 0) add(`cue:b:${tokens[i - 1]} ${tokens[i]}`)
      }
    }
  }
  const norm = Math.sqrt([...features.values()].reduce((sum, n) => sum + n * n, 0)) || 1
  for (const [index, value] of features) features.set(index, value / norm)
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  const layout = [
    clamp(context.bbox.x),
    clamp(context.bbox.y),
    clamp(context.bbox.width),
    clamp(context.bbox.height),
    clamp((context.fontRelative ?? 1) / 4),
    clamp((context.fontSize ?? 0) / 72),
    Number(context.bold === true),
    Number(context.bold !== null),
    Number(context.fontRelative !== null),
    Number(context.page === 1),
    clamp(context.page / 64),
    Number(!left.length),
    Number(!right.length),
    Number(!above.length),
    Number(!below.length),
  ]
  layout.forEach((value, index) => {
    if (value) features.set(index, value * 0.25)
  })
  const indices = [...features.keys()]
    .filter((index) => features.get(index) !== 0)
    .sort((a, b) => a - b)
  return { indices, values: indices.map((index) => features.get(index)!) }
}

function logits(head: LinearInvoiceHead, features: SparseInvoiceFeatures): number[] {
  return head.weights.map((weights, label) => {
    let result = head.bias[label]
    for (let i = 0; i < features.indices.length; i++)
      result += weights[features.indices[i]] * features.values[i]
    return result
  })
}

function softmax(scores: readonly number[]): number[] {
  const max = Math.max(...scores)
  const exp = scores.map((score) => Math.exp(score - max))
  const sum = exp.reduce((total, score) => total + score, 0)
  return exp.map((score) => score / sum)
}

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** Swappable opt-in semantic model. The existing scorer/proofs remain the only field-selection authority. */
export function createLinearInvoiceClassifier(artifact: unknown): InvoiceEvidenceClassifier {
  // Copy once; caller changes to the loaded artifact cannot affect inference in flight.
  const model = validateLinearInvoiceModel(artifact)
  return {
    id: model.id,
    async classify(input, signal) {
      signal?.throwIfAborted()
      const snapshot = structuredClone(input)
      if (
        !Array.isArray(snapshot.candidates) ||
        !Array.isArray(snapshot.contexts) ||
        snapshot.candidates.length !== snapshot.contexts.length
      )
        throw new Error("Incomplete linear classifier batch")
      const candidates: readonly InvoiceCandidate[] = snapshot.candidates
      const candidateContexts: readonly CandidateContext[] = snapshot.contexts
      const contexts = new Map(candidateContexts.map((context) => [context.candidateId, context]))
      if (
        contexts.size !== candidateContexts.length ||
        new Set(candidates.map((c) => c.id)).size !== candidates.length
      )
        throw new Error("Duplicate linear classifier candidate/context")
      for (const candidate of candidates) validatePair(candidate, contexts.get(candidate.id)!)
      // The fallback also receives the complete batch. No candidate is omitted before either classifier runs.
      const output = await localBaselineClassifier.classify(snapshot, signal)
      await yieldTask()
      for (let i = 0; i < candidates.length; i++) {
        signal?.throwIfAborted()
        const candidate = candidates[i]
        const head = model.heads[candidate.type]
        if (head) {
          const scores = logits(
            head,
            encodeInvoiceFeatures(candidate, contexts.get(candidate.id)!, model.featureDimensions),
          )
          const probabilities = softmax(scores)
          const ranking = probabilities
            .map((score, index) => ({ score, index }))
            .sort((a, b) => b.score - a.score || a.index - b.index)
          const winner = head.labels[ranking[0].index]
          const abstained =
            // Finite logits have probability and margin below 1 mathematically, but floating-point
            // softmax can round both to 1. Preserve the explicit disabled policy under saturation.
            model.policy.minimumProbability === 1 ||
            model.policy.minimumMargin === 1 ||
            !head.trainedLabels.includes(winner) ||
            ranking[0].score < model.policy.minimumProbability ||
            ranking[0].score - ranking[1].score < model.policy.minimumMargin ||
            ranking[0].score === ranking[1].score
          output[i] = {
            candidateId: candidate.id,
            label: abstained ? FALLBACK[candidate.type] : winner,
            scores: head.labels.map((label, index) => ({ label, score: scores[index] })),
            abstained,
          }
        }
        if ((i + 1) % 128 === 0) await yieldTask()
      }
      signal?.throwIfAborted()
      return output
    },
  }
}

/** Trains only explicitly supplied annotations. Zero initialization and fixed input order make training reproducible. */
export async function trainLinearInvoiceModel(
  samples: readonly LinearInvoiceTrainingSample[],
  options: LinearInvoiceTrainOptions = {},
  signal?: AbortSignal,
): Promise<LinearInvoiceModelArtifact> {
  signal?.throwIfAborted()
  const { epochs = 200, learningRate = 1, l2 = 0.001, balanceClasses = true } = options
  if (
    !Number.isInteger(epochs) ||
    epochs < 1 ||
    epochs > 2000 ||
    !finite(learningRate, Number.MIN_VALUE, 10) ||
    !finite(l2, 0, 1) ||
    typeof balanceClasses !== "boolean" ||
    !Array.isArray(samples) ||
    !samples.length ||
    samples.length > 20_000
  )
    throw new Error("Invalid linear model training options/samples")
  const model = validateLinearInvoiceModel({
    schemaVersion: 1,
    featureVersion: LINEAR_INVOICE_FEATURE_VERSION,
    id: options.id ?? "invoice-semantic-trained-linear-v1",
    featureDimensions: options.featureDimensions ?? 1024,
    policy: options.policy ?? { minimumProbability: 0.7, minimumMargin: 0.2 },
    heads: {},
  })
  const snapshot: readonly LinearInvoiceTrainingSample[] = structuredClone(samples)
  const encoded: Partial<
    Record<CandidateType, { features: SparseInvoiceFeatures; label: SemanticLabel }[]>
  > = {}
  for (let i = 0; i < snapshot.length; i++) {
    signal?.throwIfAborted()
    const sample = snapshot[i]
    if (
      !sample ||
      !sample.candidate ||
      !TYPES.includes(sample.candidate.type) ||
      !SEMANTIC_LABELS[sample.candidate.type].includes(sample.label)
    )
      throw new Error("Invalid linear model training label")
    const features = encodeInvoiceFeatures(
      sample.candidate,
      sample.context,
      model.featureDimensions,
    )
    ;(encoded[sample.candidate.type] ??= []).push({ features, label: sample.label })
    if ((i + 1) % 128 === 0) await yieldTask()
  }
  for (const type of TYPES) {
    const examples = encoded[type]
    if (!examples) continue
    const labels = [...SEMANTIC_LABELS[type]]
    const counts = labels.map((label) => examples.filter((sample) => sample.label === label).length)
    const trainedLabels = labels.filter((_, index) => counts[index] > 0)
    // One-class data cannot teach a distinction. Preserve the existing baseline for this type.
    if (trainedLabels.length < 2) continue
    const head: LinearInvoiceHead = {
      labels,
      trainedLabels,
      sampleCount: examples.length,
      weights: labels.map(() => Array<number>(model.featureDimensions).fill(0)),
      bias: labels.map(() => 0),
    }
    const labelled = examples.map((example) => ({
      ...example,
      target: labels.indexOf(example.label),
    }))
    for (let epoch = 0; epoch < epochs; epoch++) {
      signal?.throwIfAborted()
      const gradient = labels.map(() => new Float64Array(model.featureDimensions))
      const biasGradient = new Float64Array(labels.length)
      for (const example of labelled) {
        const probabilities = softmax(logits(head, example.features))
        const weight = balanceClasses
          ? 1 / (trainedLabels.length * counts[example.target])
          : 1 / examples.length
        for (let label = 0; label < labels.length; label++) {
          const error = (probabilities[label] - Number(label === example.target)) * weight
          biasGradient[label] += error
          for (let j = 0; j < example.features.indices.length; j++)
            gradient[label][example.features.indices[j]] += error * example.features.values[j]
        }
      }
      const bounded = (value: number) => Math.max(-MAX_PARAMETER, Math.min(MAX_PARAMETER, value))
      for (let label = 0; label < labels.length; label++) {
        head.bias[label] = bounded(head.bias[label] - learningRate * biasGradient[label])
        for (let j = 0; j < model.featureDimensions; j++)
          head.weights[label][j] = bounded(
            head.weights[label][j] -
              learningRate * (gradient[label][j] + l2 * head.weights[label][j]),
          )
      }
      if (epoch % 8 === 0) await yieldTask()
    }
    model.heads[type] = head
  }
  signal?.throwIfAborted()
  return validateLinearInvoiceModel(model)
}

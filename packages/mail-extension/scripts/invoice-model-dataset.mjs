/** Private dataset utilities. Errors and metrics never include document values or identifiers. */
import { createHash } from "node:crypto"
import { SEMANTIC_LABELS } from "@obsidion/front-core/invoice-evidence"

const SPLITS = ["train", "validation", "test", "development"]
const PROVENANCE = ["synthetic", "reviewed", "weak"]
const ALL_LABELS = new Set(Object.values(SEMANTIC_LABELS).flat())
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const integer = (value) => Number.isSafeInteger(value) && value >= 0
const string = (value) => typeof value === "string" && value.length > 0
const fail = (message) => {
  throw new Error(message)
}
const assert = (condition, message) => {
  if (!condition) fail(message)
}
const allowed = (type, label) =>
  Object.hasOwn(SEMANTIC_LABELS, type) && SEMANTIC_LABELS[type].includes(label)
const sameBox = (a, b) => ["x", "y", "width", "height"].every((key) => a[key] === b[key])

function box(value) {
  return (
    object(value) &&
    ["x", "y", "width", "height"].every((key) => Number.isFinite(value[key])) &&
    value.width >= 0 &&
    value.height >= 0
  )
}

function span(value) {
  return (
    object(value) &&
    integer(value.lineId) &&
    integer(value.start) &&
    integer(value.end) &&
    value.end > value.start
  )
}

function validateCandidate(candidate) {
  assert(object(candidate) && integer(candidate.id), "Invalid candidate identifier")
  assert(Object.hasOwn(SEMANTIC_LABELS, candidate.type), "Invalid candidate type")
  assert(string(candidate.rawValue) && string(candidate.normalizedValue), "Invalid candidate value")
  assert(
    integer(candidate.page) && candidate.page > 0 && box(candidate.bbox),
    "Invalid candidate geometry",
  )
  assert(
    Array.isArray(candidate.tokenIds) &&
      candidate.tokenIds.length > 0 &&
      candidate.tokenIds.every(integer) &&
      new Set(candidate.tokenIds).size === candidate.tokenIds.length,
    "Invalid candidate token provenance",
  )
  assert(span(candidate.span), "Invalid candidate source span")
  if (candidate.spans !== undefined) {
    assert(
      Array.isArray(candidate.spans) && candidate.spans.length > 0 && candidate.spans.every(span),
      "Invalid wrapped candidate source spans",
    )
    assert(
      ["lineId", "start", "end"].every((key) => candidate.spans[0][key] === candidate.span[key]),
      "Wrapped candidate has a different first source span",
    )
  }
}

function validateContext(context, candidate) {
  assert(object(context) && integer(context.candidateId), "Invalid context identifier")
  assert(
    context.type === candidate.type &&
      context.value === candidate.rawValue &&
      context.page === candidate.page,
    "Context does not describe its candidate",
  )
  assert(
    box(context.bbox) && sameBox(context.bbox, candidate.bbox),
    "Context geometry does not describe its candidate",
  )
  assert(
    ["value", "sameLine", "left", "right", "above", "below", "text"].every(
      (key) => typeof context[key] === "string",
    ),
    "Invalid context text",
  )
  assert(
    ["fontSize", "fontRelative"].every(
      (key) => context[key] === null || (Number.isFinite(context[key]) && context[key] > 0),
    ),
    "Invalid context font dimensions",
  )
  assert(context.bold === null || typeof context.bold === "boolean", "Invalid context boldness")
}

/**
 * Validate version 1 annotations without inventing labels for unannotated candidates.
 * Every document retains its complete candidate/context batch for inference. Completeness against
 * the original PDF requires separately regenerating extraction; this DTO alone cannot prove it.
 * Contexts are reordered to candidate order in the returned detached copy.
 * Training consumers use only explicitly annotated pairs; inference still receives every candidate.
 */
export function validateModelDataset(input) {
  assert(
    object(input) && input.version === 1 && Array.isArray(input.documents),
    "Invalid model dataset version or documents",
  )
  const documents = []
  const documentIds = new Set()
  const groups = new Map()
  for (const document of input.documents) {
    assert(
      object(document) && typeof document.id === "string" && /^[a-fA-F0-9]{64}$/.test(document.id),
      "Document identifier must be a SHA-256 hex digest",
    )
    const id = document.id.toLowerCase()
    assert(!documentIds.has(id), "Duplicate document or exact-document split leakage")
    documentIds.add(id)
    assert(
      string(document.groupId) && document.groupId === document.groupId.trim(),
      "Invalid document group identifier",
    )
    assert(SPLITS.includes(document.split), "Invalid document split")
    assert(PROVENANCE.includes(document.provenance), "Invalid annotation provenance")
    assert(
      document.provenance !== "weak" || !["validation", "test"].includes(document.split),
      "Weak labels cannot be validation or test gold",
    )
    assert(
      !groups.has(document.groupId) || groups.get(document.groupId) === document.split,
      "Document group crosses dataset splits",
    )
    groups.set(document.groupId, document.split)
    assert(
      Array.isArray(document.candidates) &&
        Array.isArray(document.contexts) &&
        Array.isArray(document.labels),
      "Missing document candidates, contexts, or labels",
    )
    const candidates = new Map()
    for (const candidate of document.candidates) {
      validateCandidate(candidate)
      assert(!candidates.has(candidate.id), "Duplicate candidate identifier")
      candidates.set(candidate.id, candidate)
    }
    const contexts = new Map()
    assert(document.contexts.length === candidates.size, "Incomplete candidate/context batch")
    for (const context of document.contexts) {
      assert(
        object(context) &&
          candidates.has(context.candidateId) &&
          !contexts.has(context.candidateId),
        "Missing, foreign, or duplicate candidate context",
      )
      validateContext(context, candidates.get(context.candidateId))
      contexts.set(context.candidateId, context)
    }
    const annotated = new Set()
    for (const annotation of document.labels) {
      assert(
        object(annotation) &&
          Object.keys(annotation).length === 2 &&
          Object.hasOwn(annotation, "candidateId") &&
          Object.hasOwn(annotation, "label"),
        "Invalid or ambiguous semantic annotation",
      )
      const candidate = candidates.get(annotation.candidateId)
      assert(
        candidate && !annotated.has(annotation.candidateId),
        "Missing candidate or duplicate semantic annotation",
      )
      assert(
        allowed(candidate.type, annotation.label),
        "Semantic annotation is not allowed for candidate type",
      )
      annotated.add(annotation.candidateId)
    }
    documents.push({
      id,
      groupId: document.groupId,
      split: document.split,
      provenance: document.provenance,
      candidates: document.candidates,
      contexts: document.candidates.map((candidate) => contexts.get(candidate.id)),
      labels: document.labels,
    })
  }
  // Do not alias mutable candidate/context objects supplied by the caller.
  return structuredClone({ version: 1, documents })
}

/** Returns whole documents, never candidate-level splits. Every required split needs annotations. */
export function partitionModelDataset(dataset) {
  const valid = validateModelDataset(dataset)
  const partitions = Object.fromEntries(
    SPLITS.map((split) => [split, valid.documents.filter((document) => document.split === split)]),
  )
  for (const split of ["train", "validation", "test"])
    assert(
      partitions[split].some((document) => document.labels.length > 0),
      "Training requires annotated train, validation, and test document groups",
    )
  return partitions
}

/** Fixed 60/20/20 allocation. Persist the group IDs and seed; never choose them after seeing scores. */
export function deterministicGroupSplit(groupId, seed = "invoice-model-split-v1") {
  assert(
    string(groupId) && groupId === groupId.trim() && string(seed) && seed === seed.trim(),
    "Split group and seed must be nonempty strings without surrounding whitespace",
  )
  const value =
    createHash("sha256")
      .update(JSON.stringify([seed, groupId]))
      .digest()
      .readUInt32BE(0) /
    2 ** 32
  return value < 0.6 ? "train" : value < 0.8 ? "validation" : "test"
}

/**
 * Gold: { documentId, candidateId, type, label }[]. Predictions:
 * { documentId, candidateId, label, abstained }[] (score fields are ignored).
 * Predictions may cover unannotated candidates; those are excluded from every metric denominator.
 * Missing predictions are an invalid inference batch, not an abstention. Class keys include type
 * because IRRELEVANT is shared across candidate types. Macro F1 averages classes observed as gold
 * or non-abstained predictions on annotated candidates; abstentions count as false negatives.
 */
export function semanticMetrics(gold, predictions) {
  assert(
    Array.isArray(gold) && Array.isArray(predictions),
    "Metrics require gold and prediction arrays",
  )
  const key = (row) => JSON.stringify([row.documentId, row.candidateId])
  const identity = (row) => object(row) && string(row.documentId) && integer(row.candidateId)
  const predicted = new Map()
  for (const prediction of predictions) {
    assert(
      identity(prediction) &&
        ALL_LABELS.has(prediction.label) &&
        typeof prediction.abstained === "boolean",
      "Invalid semantic prediction",
    )
    assert(!predicted.has(key(prediction)), "Duplicate semantic prediction")
    predicted.set(key(prediction), prediction)
  }
  const seen = new Set()
  const classes = new Map()
  const getClass = (type, label) => {
    const name = `${type}:${label}`
    if (!classes.has(name))
      classes.set(name, {
        type,
        label,
        support: 0,
        predicted: 0,
        truePositive: 0,
        falsePositive: 0,
        falseNegative: 0,
      })
    return classes.get(name)
  }
  let correct = 0,
    abstained = 0,
    wrong = 0
  for (const annotation of gold) {
    assert(
      identity(annotation) && allowed(annotation.type, annotation.label),
      "Invalid semantic metric gold",
    )
    const id = key(annotation)
    assert(!seen.has(id), "Duplicate or ambiguous semantic metric gold")
    seen.add(id)
    const prediction = predicted.get(id)
    assert(prediction, "Missing prediction for annotated candidate")
    assert(
      allowed(annotation.type, prediction.label),
      "Prediction label is not allowed for candidate type",
    )
    const actual = getClass(annotation.type, annotation.label)
    actual.support++
    if (prediction.abstained) {
      abstained++
      actual.falseNegative++
      continue
    }
    const selected = getClass(annotation.type, prediction.label)
    selected.predicted++
    if (prediction.label === annotation.label) {
      correct++
      actual.truePositive++
    } else {
      wrong++
      actual.falseNegative++
      selected.falsePositive++
    }
  }
  const perClass = Object.fromEntries(
    [...classes]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, row]) => {
        const denominator = 2 * row.truePositive + row.falsePositive + row.falseNegative
        return [
          name,
          {
            ...row,
            precision: row.predicted ? row.truePositive / row.predicted : null,
            recall: row.support ? row.truePositive / row.support : null,
            f1: denominator ? (2 * row.truePositive) / denominator : null,
          },
        ]
      }),
  )
  const f1s = Object.values(perClass).flatMap((row) => (row.f1 === null ? [] : [row.f1]))
  const answered = correct + wrong
  return {
    annotated: gold.length,
    correct,
    abstained,
    wrongNonAbstained: wrong,
    coverage: gold.length ? answered / gold.length : null,
    accuracy: gold.length ? correct / gold.length : null,
    conditionalAccuracy: answered ? correct / answered : null,
    perClass,
    macroF1: f1s.length ? f1s.reduce((a, b) => a + b, 0) / f1s.length : null,
  }
}

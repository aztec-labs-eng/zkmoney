/** Local training/evaluation. Private datasets and model artifacts are never printed or uploaded. */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  createLinearInvoiceClassifier,
  localBaselineClassifier,
  trainLinearInvoiceModel,
  validateClassifications,
} from "@obsidion/front-core/invoice-evidence"
import {
  partitionModelDataset,
  semanticMetrics,
  validateModelDataset,
} from "./invoice-model-dataset.mjs"
import { syntheticModelDataset } from "./invoice-model-fixtures.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const PAYABLE = new Set(["AMOUNT_DUE", "BALANCE_DUE", "INVOICE_TOTAL"])
const freeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

export async function evaluateModelDocuments(documents, classifier) {
  const gold = []
  const predictions = []
  let falsePayable = 0
  let annotatedPayable = 0
  let correct = 0
  let wrong = 0
  for (const document of documents) {
    const input = freeze(
      structuredClone({ candidates: document.candidates, contexts: document.contexts }),
    )
    const output = validateClassifications(
      { candidates: document.candidates },
      await classifier.classify(input),
    )
    const byId = new Map(output.map((item) => [item.candidateId, item]))
    const candidates = new Map(document.candidates.map((item) => [item.id, item]))
    for (const annotation of document.labels) {
      const predicted = byId.get(annotation.candidateId)
      gold.push({
        documentId: document.id,
        type: candidates.get(annotation.candidateId).type,
        ...annotation,
      })
      predictions.push({ documentId: document.id, ...predicted })
      if (PAYABLE.has(annotation.label)) annotatedPayable++
      if (!predicted.abstained) {
        if (predicted.label === annotation.label) correct++
        else wrong++
        if (PAYABLE.has(predicted.label) && !PAYABLE.has(annotation.label)) falsePayable++
      }
    }
  }
  return {
    documents: documents.length,
    groups: new Set(documents.map((document) => document.groupId)).size,
    correct,
    wrong,
    falsePayable,
    annotatedPayable,
    semantics: semanticMetrics(gold, predictions),
  }
}

function samples(documents) {
  return documents.flatMap((document) => {
    const candidates = new Map(document.candidates.map((candidate) => [candidate.id, candidate]))
    const contexts = new Map(document.contexts.map((context) => [context.candidateId, context]))
    return document.labels.map(({ candidateId, label }) => ({
      candidate: candidates.get(candidateId),
      context: contexts.get(candidateId),
      label,
    }))
  })
}

/** Select thresholds using validation labels only. The test set is evaluated after selection. */
export async function fitAndEvaluateModel(input, trainingOptions = {}) {
  const dataset = validateModelDataset(input)
  const partitions = partitionModelDataset(dataset)
  const fitted = await trainLinearInvoiceModel(samples(partitions.train), {
    id: "invoice-semantic-trained-linear-v1",
    featureDimensions: 1024,
    epochs: 200,
    ...trainingOptions,
  })
  const baselineValidation = await evaluateModelDocuments(
    partitions.validation,
    localBaselineClassifier,
  )
  let selected = null
  for (const minimumProbability of [0.4, 0.55, 0.7, 0.8, 0.9, 0.95]) {
    for (const minimumMargin of [0, 0.1, 0.2]) {
      const policy = { minimumProbability, minimumMargin }
      const artifact = { ...fitted, policy }
      const result = await evaluateModelDocuments(
        partitions.validation,
        createLinearInvoiceClassifier(artifact),
      )
      const returned = result.correct + result.wrong
      // A development threshold rule, not a statistical production-precision guarantee.
      const passes =
        returned > 0 &&
        result.wrong / returned <= 0.01 &&
        result.falsePayable === 0 &&
        result.correct > baselineValidation.correct
      if (passes && (!selected || result.correct > selected.result.correct))
        selected = { artifact, result }
    }
  }
  const validationGatePassed = selected !== null
  const artifact = selected?.artifact ?? {
    ...fitted,
    policy: { minimumProbability: 1, minimumMargin: 1 },
  }
  const classifier = createLinearInvoiceClassifier(artifact)
  const validation =
    selected?.result ?? (await evaluateModelDocuments(partitions.validation, classifier))
  // Do not spend the locked test set on a model that did not improve validation.
  const test = validationGatePassed
    ? await evaluateModelDocuments(partitions.test, classifier)
    : null
  const baseline = {
    validation: baselineValidation,
    test: validationGatePassed
      ? await evaluateModelDocuments(partitions.test, localBaselineClassifier)
      : null,
  }
  const returned = test ? test.correct + test.wrong : 0
  return {
    artifact,
    report: {
      version: 1,
      model: artifact.id,
      trainingOptions: {
        featureDimensions: 1024,
        epochs: 200,
        learningRate: 1,
        l2: 0.001,
        ...trainingOptions,
      },
      measurement:
        "Annotated semantic classification only; no payment selection or circuit authorization",
      dataset: {
        documents: dataset.documents.length,
        provenance: Object.fromEntries(
          ["synthetic", "reviewed", "weak"].map((source) => [
            source,
            dataset.documents.filter((document) => document.provenance === source).length,
          ]),
        ),
        splits: Object.fromEntries(
          Object.entries(partitions).map(([split, documents]) => [
            split,
            {
              documents: documents.length,
              groups: new Set(documents.map((document) => document.groupId)).size,
              annotations: documents.reduce((total, document) => total + document.labels.length, 0),
            },
          ]),
        ),
      },
      validationGatePassed,
      testEvaluated: validationGatePassed,
      thresholdRule:
        "At most 1% wrong non-abstained validation labels, no false payable labels, improve baseline correct coverage, then maximize it",
      selectedPolicy: artifact.policy,
      baseline,
      trained: { validation, test },
      heldOutRegressionPassed:
        validationGatePassed &&
        returned > 0 &&
        test.wrong / returned <= 0.01 &&
        test.falsePayable === 0 &&
        test.correct > baseline.test.correct,
      productionReady: false,
      settlementAuthorized: false,
      limitations: [
        "Generated synthetic test families do not establish real-invoice accuracy.",
        "Group IDs prevent declared-group leakage; supplier/template annotation quality still requires review.",
        "Softmax outputs and validation thresholds do not establish calibrated probabilities.",
        "Final payment fields remain subject to the unchanged existing scorer and proof gates.",
      ],
    },
  }
}

async function syntheticDataset() {
  const { createServer } = await import("vite")
  const server = await createServer({
    root: resolve(HERE, ".."),
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  try {
    const fixturePath = resolve(HERE, "../../front-core/test/invoice-evidence/fixtures.ts")
    const { makeSyntheticPdf } = await server.ssrLoadModule(`/@fs/${fixturePath}`)
    return await syntheticModelDataset(makeSyntheticPdf)
  } finally {
    await server.close()
  }
}

async function writePrivateArtifact(path, artifact) {
  const output = resolve(path)
  const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: HERE,
    encoding: "utf8",
  }).trim()
  execFileSync("git", ["check-ignore", "-q", "--", output], { cwd: repo, stdio: "ignore" })
  await mkdir(dirname(output), { recursive: true, mode: 0o700 })
  const actual = join(await realpath(dirname(output)), basename(output))
  execFileSync("git", ["check-ignore", "-q", "--", actual], { cwd: repo, stdio: "ignore" })
  // Never follow a pre-existing output symlink or overwrite another experiment silently.
  await writeFile(actual, JSON.stringify(artifact), { mode: 0o600, flag: "wx" })
}

async function main() {
  let datasetPath = null
  let output = resolve(HERE, "../.cache-evidence/models/semantic-linear-v1.json")
  let synthetic = false
  const trainingOptions = {}
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === "--synthetic") synthetic = true
    else if (process.argv[i] === "--dataset" && process.argv[i + 1]) datasetPath = process.argv[++i]
    else if (process.argv[i] === "--out" && process.argv[i + 1]) output = process.argv[++i]
    else if (
      ["--epochs", "--learning-rate", "--l2"].includes(process.argv[i]) &&
      process.argv[i + 1]
    ) {
      const key = { "--epochs": "epochs", "--learning-rate": "learningRate", "--l2": "l2" }[
        process.argv[i]
      ]
      trainingOptions[key] = Number(process.argv[++i])
    } else throw new Error("Unsupported training argument")
  }
  if (Number(synthetic) + Number(Boolean(datasetPath)) !== 1)
    throw new Error("Choose one explicit dataset source")
  let dataset
  if (synthetic) dataset = await syntheticDataset()
  else {
    const info = await stat(datasetPath)
    const paths = info.isDirectory()
      ? (await readdir(datasetPath, { withFileTypes: true }))
          .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
          .map((entry) => join(datasetPath, entry.name))
          .sort()
      : [datasetPath]
    if (!paths.length || paths.length > 1024) throw new Error("Dataset file limit")
    let total = 0
    dataset = { version: 1, documents: [] }
    for (const path of paths) {
      total += (await stat(path)).size
      if (total > 256 * 1024 * 1024) throw new Error("Dataset size limit")
      const part = validateModelDataset(JSON.parse(await readFile(path, "utf8")))
      dataset.documents.push(...part.documents)
    }
  }
  const { artifact, report } = await fitAndEvaluateModel(dataset, trainingOptions)
  await writePrivateArtifact(output, artifact)
  const bytes = JSON.stringify(artifact)
  console.log(
    JSON.stringify(
      {
        ...report,
        artifactBytes: Buffer.byteLength(bytes),
        artifactSha256: createHash("sha256").update(bytes).digest("hex"),
      },
      null,
      2,
    ),
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error(
      "Local model training failed; check the dataset, compiled runtime, and unused Git-ignored output path",
    )
    process.exitCode = 1
  })
}

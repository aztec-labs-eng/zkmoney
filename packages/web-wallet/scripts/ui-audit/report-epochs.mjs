import { realpath } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { fileRecord, gitSource, isCommit, isHash, readJson, relativeFile, requireThat, writeNewJson } from "./io.mjs"

// This index links validator outputs. It does not combine or recalculate their verdicts.
export function describeEpoch(id, input, expectedCommit) {
  const value = input.value
  requireThat(isCommit(expectedCommit) && value.source?.commit === expectedCommit, `${id}: capture source differs from the requested epoch`)
  requireThat(value.schemaVersion === 1 && !value.outputSerialization && Array.isArray(value.runs), `${id}: use an original-schema compact CLI aggregate`)
  requireThat(typeof value.localEvidenceComplete === "boolean" && typeof value.finalAcceptance === "boolean" && Array.isArray(value.externalGates) && Array.isArray(value.errors), `${id}: missing aggregate decisions`)
  return {
    id, aggregate: { path: input.path, sha256: input.sha256 }, source: value.source,
    scope: value.scope, specification: value.specification,
    manifest: { path: value.manifest.path, sha256: value.manifest.sha256 },
    counts: value.counts, localEvidenceComplete: value.localEvidenceComplete,
    finalAcceptance: value.finalAcceptance, errors: value.errors, externalGates: value.externalGates,
    coverage: id === "historical" ? "Historical full audit at its original capture source" : "Current affected-flow coverage only; not a rerun of the full historical audit",
  }
}

export function linkStates(epoch, aggregate, states) {
  requireThat(Array.isArray(states), `${epoch}: state links must be an array`)
  return states.map(({ planId, file }) => {
    relativeFile(file)
    requireThat(typeof planId === "string" && planId.length > 0, "State link needs a plan ID")
    const matches = []
    for (const run of aggregate?.runs ?? []) {
      if (run.cell.planId !== planId) continue
      for (const media of run.media) {
        const relative = path.relative(path.dirname(run.report.path), media.path)
        if (media.kind !== "screenshot" || relative !== file) continue
        matches.push({
          cell: run.cell, root: run.root,
          receipt: { path: run.receipt.path, sha256: run.receipt.sha256 },
          report: { path: run.report.path, sha256: run.report.sha256 },
          media: { path: media.path, sha256: media.sha256, bytes: media.bytes, state: media.state, url: media.url },
          runtimeStatus: run.runtimeStatus, geometryStatus: run.geometryStatus,
          visualStatus: media.visualStatus, inspection: media.inspection,
        })
      }
    }
    return { epoch, planId, file, status: matches.length ? "linked; read each inspection and its limits" : `pending; no matching ${epoch} input`, matches }
  })
}

export async function prepareEpochIndex({ configFile, referenceRoot, historicalFile, currentFile, currentSource }) {
  requireThat(Boolean(currentFile) === Boolean(currentSource), "Supply --current and --current-source together")
  const config = await readJson(configFile)
  const definition = config.value
  requireThat(definition.schemaVersion === 1 && Array.isArray(definition.points) && Array.isArray(definition.references) && Array.isArray(definition.retainedPoints), "Invalid epoch report definition")
  const historical = await readJson(historicalFile)
  const historySummary = describeEpoch("historical", historical, definition.historicalCaptureSource)
  requireThat(!currentSource || currentSource !== definition.historicalCaptureSource, "Current affected epoch must have its own new capture source")
  const current = currentFile ? await readJson(currentFile) : null
  const currentSummary = current ? describeEpoch("current", current, currentSource) : null
  const referenceBase = await realpath(referenceRoot)
  const references = []
  for (const entry of definition.references) {
    relativeFile(entry.file)
    const input = await fileRecord(path.join(referenceBase, entry.file))
    requireThat(input.path.startsWith(`${referenceBase}${path.sep}`), `Reference escaped its root: ${entry.file}`)
    requireThat(isHash(entry.sha256) && entry.sha256 === input.sha256, `Reference changed: ${entry.file}`)
    references.push({ ...entry, input })
  }
  const ids = new Set(references.map((entry) => entry.id))
  requireThat(ids.size === references.length, "Duplicate reference ID")
  const points = definition.points.map((point) => {
    requireThat(Array.isArray(point.referenceIds) && point.referenceIds.every((id) => ids.has(id)), `Unknown reference in point ${point.id}`)
    return { ...point, status: "Evidence links only; no point verdict inferred", before: linkStates("historical", historical.value, point.before), after: linkStates("current", current?.value, point.after) }
  })
  const behaviorDefinitions = definition.upstreamBehavior ?? []
  const implementationAttribution = definition.implementationAttribution ?? []
  requireThat(Array.isArray(behaviorDefinitions), "Upstream behavior must be an array")
  requireThat(Array.isArray(implementationAttribution), "Implementation attribution must be an array")
  const upstreamBehavior = behaviorDefinitions.map((entry) => ({
    ...entry, status: "Behavior evidence links only; no behavior or design verdict inferred",
    before: linkStates("historical", historical.value, entry.before),
    after: linkStates("current", current?.value, entry.after),
  }))
  // Hash again after reading all inputs so the index never describes changing files.
  for (const input of [config, historical, current, ...references.map((r) => r.input)].filter(Boolean)) {
    requireThat((await fileRecord(input.path)).sha256 === input.sha256, `Input changed while preparing epochs: ${input.path}`)
  }
  return {
    schemaVersion: 1, kind: "separate-audit-epoch-index", generatedAt: new Date().toISOString(),
    title: definition.title, referencePolicy: definition.referencePolicy,
    definition: { path: config.path, sha256: config.sha256 },
    coverageNote: definition.coverageNote,
    epochs: { historical: historySummary, current: currentSummary },
    currentEvidenceStatus: current ? "Read the separate current aggregate decisions" : "Pending; no new-source aggregate supplied",
    references, points, retainedPoints: definition.retainedPoints, limitations: definition.limitations,
    implementationAttribution, upstreamBehavior,
  }
}

async function main() {
  const { values } = parseArgs({ options: Object.fromEntries(["config", "reference-root", "historical", "current", "current-source", "output"].map((key) => [key, { type: "string" }])) })
  for (const key of ["config", "reference-root", "historical", "output"]) requireThat(values[key], `Missing --${key}`)
  const root = await realpath(fileURLToPath(new URL("../../../../", import.meta.url)))
  const source = gitSource(root)
  const result = await prepareEpochIndex({ configFile: values.config, referenceRoot: values["reference-root"], historicalFile: values.historical, currentFile: values.current, currentSource: values["current-source"] })
  result.exportTool = { source, modules: await Promise.all([fileURLToPath(import.meta.url), fileURLToPath(new URL("./io.mjs", import.meta.url))].map(fileRecord)) }
  requireThat(isDeepStrictEqual(source, gitSource(root)), "Export-tool source changed while preparing epochs")
  await writeNewJson(values.output, result)
  process.stdout.write(`${values.output}\nHistorical capture: ${result.epochs.historical.source.commit}; current capture: ${result.epochs.current?.source.commit ?? "pending"}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1 })
}

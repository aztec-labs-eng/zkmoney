import path from "node:path"
import { realpath } from "node:fs/promises"
import { ERROR_ARRAYS, same, validateManifest } from "./catalog.mjs"
import { externalFileRecord, fileRecord, hash, jsonBytes, isHash, nonempty, readJson, requireThat, runtimeIdentities } from "./io.mjs"

export function validateReport(report, cell, plan, manifest, receipt) {
  requireThat(report.ok === true && !report.flowError && !report.videoError, "Runtime report failed")
  requireThat(report.commit === manifest.source.commit, "Report source differs from frozen source")
  requireThat(report.evidence === "demo rendering and navigation", "Unexpected capture evidence class")
  requireThat(isHash(report.cssHash) && nonempty(report.browser), "Missing CSS/browser identity")
  requireThat(report.plan === path.join(receipt.worktree.path, plan.path), "Report plan differs from recorded worktree plan")
  requireThat(report.scenario === plan.definition.scenario && report.fixtureTime === manifest.fixtureTime, "Report fixture differs from the catalog")
  requireThat(same(report.viewport, cell.viewport) && report.colorScheme === cell.colorScheme && same(report.safeArea, cell.safeArea), "Report environment differs from the cell")
  for (const key of ERROR_ARRAYS) requireThat(Array.isArray(report[key]) && report[key].length === 0, `Failed or missing isolation/error record: ${key}`)
  const expectedSteps = plan.definition.steps ?? []
  requireThat(Array.isArray(report.steps) && report.steps.length === expectedSteps.length, "Missing or extra plan steps")
  for (const [index, step] of report.steps.entries()) {
    requireThat(step.index === index && step.ok === true, `Plan step failed: ${index}`)
    for (const [key, value] of Object.entries(expectedSteps[index])) requireThat(same(step[key], value), `Report step differs from plan: ${index}.${key}`)
  }
  requireThat(Array.isArray(report.screenshots) && report.screenshots.length === plan.screenshots.length, "Missing or extra screenshot states")
  const screenshotRoot = path.dirname(receipt.report.path)
  for (const [index, shot] of report.screenshots.entries()) {
    const expected = plan.screenshots[index]
    requireThat(shot.file === path.join(screenshotRoot, expected.file) && shot.state === expected.state && shot.fullPage === expected.fullPage, `Screenshot differs from required state: ${expected.file}`)
    requireThat(same(shot.viewport, cell.viewport), `Screenshot viewport differs: ${expected.file}`)
    requireThat(Number.isFinite(shot.geometry?.scrollWidth) && shot.geometry.scrollWidth > 0 && shot.geometry.viewportWidth === cell.viewport.width && shot.geometry.scrollWidth <= cell.viewport.width, `Missing geometry or horizontal overflow: ${expected.file}`)
    requireThat(Array.isArray(shot.geometry.sheets), `Missing sheet geometry: ${expected.file}`)
    for (const sheet of shot.geometry.sheets) {
      requireThat([sheet.top, sheet.bottom, sheet.height, sheet.clientHeight, sheet.scrollHeight].every(Number.isFinite), `Incomplete sheet geometry: ${expected.file}`)
      requireThat(sheet.height >= 0 && sheet.clientHeight >= 0 && sheet.scrollHeight >= 0 && sheet.top >= -1 && sheet.bottom <= cell.viewport.height + 1, `Sheet outside viewport: ${expected.file}`)
    }
    requireThat(nonempty(shot.url) && Number.isFinite(shot.at), `Missing screenshot route/timing: ${expected.file}`)
  }
  requireThat(Array.isArray(report.videos) && (cell.record ? report.videos.length === 1 : report.videos.length === 0), "Recording coverage differs from cell")
  for (const video of report.videos) {
    requireThat(same(video.size, cell.viewport) && video.durationSeconds > 0 && video.frames > 0, "Invalid recording dimensions/duration")
  }
}

function validateReceipt(receipt, catalog, cell) {
  const manifest = catalog.value
  requireThat(receipt.schemaVersion === 1 && receipt.manifestSha256 === catalog.sha256 && receipt.scope === manifest.scope, "Receipt belongs to a different manifest/scope")
  requireThat(receipt.cellId === cell.id && receipt.exitCode === 0 && !receipt.error, "Capture receipt failed")
  const plan = manifest.plans.find((entry) => entry.id === cell.planId)
  requireThat(same(receipt.plan, { path: plan.path, sha256: plan.sha256 }) && same(receipt.sourceInputs, manifest.inputs), "Receipt plan/fixture input hashes differ from the catalog")
  requireThat(path.isAbsolute(receipt.worktree?.path ?? ""), "Missing source worktree")
  for (const stage of ["sourceBefore", "sourceAfter"]) {
    const source = receipt.worktree[stage]
    requireThat(source?.commit === manifest.source.commit && source.tree === manifest.source.tree, `Capture ${stage} differs from frozen source`)
  }
  const start = Date.parse(receipt.startedAt)
  const end = Date.parse(receipt.finishedAt)
  requireThat(Number.isFinite(start) && Number.isFinite(end) && start >= Date.parse(manifest.createdAt) && end >= start, "Capture timing is missing or predates the frozen catalog")
  const inputs = receipt.runtimeInputs
  requireThat(Array.isArray(inputs?.before) && inputs.before.length > 0 && same(inputs.before, inputs.after), "Runtime inputs missing or changed during capture")
  requireThat(same(runtimeIdentities(inputs.before), runtimeIdentities(manifest.runtimeInputs)), "Compiled runtime inputs differ from the frozen manifest")
  const paths = new Set()
  for (const input of inputs.before) {
    requireThat(nonempty(input.path) && isHash(input.sha256) && isHash(input.identitySha256) && !paths.has(input.path), "Missing or duplicate runtime input hash")
    requireThat(input.normalization !== "none" || input.identitySha256 === input.sha256, "Raw runtime identity does not match its file hash")
    paths.add(input.path)
  }
  for (const root of manifest.runtimeInputRoots) requireThat(inputs.before.some((input) => input.path === root || input.path.startsWith(`${root}/`)), `Missing runtime input root: ${root}`)
  requireThat(isHash(receipt.report?.sha256) && Array.isArray(receipt.media), "Missing report/media hashes")
}

// Counts only accepted, hash-bound screenshot inspections. It never converts focused test
// references, nearby images or external checks into behavioral acceptance.
export function projectAssertionCoverage(manifest, runs) {
  const data = manifest.reconciliation?.data
  if (!data) return []
  const byCell = new Map(runs.map((run) => [run.cell.id, run]))
  return [...data.assertions, ...data.phase0Regressions].map((assertion) => {
    const cells = new Set()
    let mediaRequired = 0
    let mediaPassed = 0
    const missingMedia = []
    for (const reference of assertion.captureStates) {
      for (const cell of manifest.cells.filter((entry) => entry.planId === reference.planId)) {
        cells.add(cell.id)
        const run = byCell.get(cell.id)
        for (const file of reference.files) {
          mediaRequired++
          const expected = run && path.join(path.dirname(run.report.path), file)
          const inspected = run?.media.some((item) => item.kind === "screenshot" && item.file === expected && item.visualStatus === "pass")
          if (inspected) mediaPassed++
          else missingMedia.push({ cellId: cell.id, file })
        }
      }
    }
    const focusedTests = assertion.focusedTests ?? []
    return {
      id: assertion.id, description: assertion.description, cells: [...cells], mediaRequired, mediaPassed, missingMedia,
      focusedTests, externalGateIds: assertion.externalGateIds ?? [], limits: assertion.limits,
      status: mediaRequired > 0 ? (mediaPassed === mediaRequired ? "complete" : "pending") : focusedTests.length > 0 ? "test-only" : "limits-only",
      scope: "Referenced screenshot inspection coverage only; this is not a behavioral, live-operation or external acceptance verdict.",
    }
  })
}

export async function aggregate({ manifestFile, runRoots, inspectionsFile }) {
  const catalog = await readJson(manifestFile)
  const manifest = validateManifest(catalog.value)
  const inspectionInput = inspectionsFile ? await readJson(inspectionsFile) : null
  if (inspectionInput) requireThat(inspectionInput.value.schemaVersion === 1 && inspectionInput.value.manifestSha256 === catalog.sha256 && Array.isArray(inspectionInput.value.media) && Array.isArray(inspectionInput.value.externalGates), "Inspection input belongs to another manifest or has an invalid schema")
  const errors = []
  const problem = (kind, cellId, message) => errors.push({ kind, cellId, message })
  const runs = []
  const seenCells = new Set()
  const seenReports = new Set()
  const seenMedia = new Set()
  const inspections = inspectionInput?.value.media ?? []
  const inspectionKeys = new Set()
  for (const item of inspections) {
    const key = `${item.cellId}/${item.file}`
    if (inspectionKeys.has(key)) problem("visual", item.cellId, `Duplicate inspection: ${item.file}`)
    inspectionKeys.add(key)
  }
  const usedInspections = new Set()
  const inspectionTemplate = { schemaVersion: 1, manifestSha256: catalog.sha256, media: [], externalGates: manifest.externalGates.map((gate) => ({ ...gate, verdict: "pending", evidence: [] })) }
  for (const suppliedRoot of runRoots) {
    let cellId = null
    try {
      const root = await realpath(suppliedRoot)
      const receiptInput = await readJson(path.join(root, "audit-run.json"))
      const receipt = receiptInput.value
      cellId = receipt.cellId
      const cell = manifest.cells.find((entry) => entry.id === cellId)
      requireThat(cell, `Unexpected cell: ${cellId}`)
      requireThat(!seenCells.has(cellId), `Duplicate cell: ${cellId}`)
      seenCells.add(cellId)
      validateReceipt(receipt, catalog, cell)
      const reportInput = await readJson(receipt.report.path)
      requireThat(reportInput.path.startsWith(`${root}${path.sep}`), "Report escaped the supplied run root")
      requireThat(reportInput.sha256 === receipt.report.sha256, "Report hash changed")
      requireThat(!seenReports.has(reportInput.path), "Duplicate report path")
      seenReports.add(reportInput.path)
      const report = reportInput.value
      const plan = manifest.plans.find((entry) => entry.id === cell.planId)
      validateReport(report, cell, plan, manifest, receipt)
      const expectedMedia = [...report.screenshots.map((item) => ({ ...item, kind: "screenshot" })), ...report.videos.map((item) => ({ ...item, kind: "recording" }))]
      requireThat(receipt.media.length === expectedMedia.length, "Missing or extra media hashes")
      const media = []
      for (const item of expectedMedia) {
        const actual = await fileRecord(item.file)
        requireThat(actual.path.startsWith(`${root}${path.sep}`) && !seenMedia.has(actual.path), "Duplicate media or media outside supplied run root")
        seenMedia.add(actual.path)
        const declared = receipt.media.filter((record) => record.path === actual.path)
        requireThat(declared.length === 1 && declared[0].sha256 === actual.sha256 && declared[0].bytes === actual.bytes, `Media hash/size changed: ${item.file}`)
        const file = path.relative(path.dirname(receipt.report.path), actual.path)
        const template = { cellId, file, kind: item.kind, reportSha256: reportInput.sha256, receiptSha256: receiptInput.sha256, mediaSha256: actual.sha256, verdict: "pending", reviewer: "", inspectedAt: null, notes: "" }
        inspectionTemplate.media.push(template)
        const inspection = inspections.find((entry) => entry.cellId === cellId && entry.file === file)
        if (inspection) usedInspections.add(`${cellId}/${file}`)
        const inspected = inspection && inspection.kind === item.kind && inspection.reportSha256 === reportInput.sha256 && inspection.receiptSha256 === receiptInput.sha256 && inspection.mediaSha256 === actual.sha256 && inspection.verdict === "pass" && nonempty(inspection.reviewer) && nonempty(inspection.notes) && Date.parse(inspection.inspectedAt) >= Date.parse(receipt.finishedAt)
        if (!inspected) problem("visual", cellId, `Uninspected, failed, or stale inspection: ${file}`)
        media.push({ ...item, ...actual, inspection: inspection ?? null, visualStatus: inspected ? "pass" : "pending_or_failed" })
      }
      runs.push({ cell, evidenceClass: plan.evidenceClass, limitations: plan.limitations, root, runtimeIdentitySha256: hash(jsonBytes(runtimeIdentities(receipt.runtimeInputs.before))), receipt: { ...receipt, path: receiptInput.path, sha256: receiptInput.sha256 }, report: { path: reportInput.path, sha256: reportInput.sha256, data: report }, media, runtimeStatus: "pass", geometryStatus: "pass" })
    } catch (error) { problem("capture", cellId, String(error)) }
  }
  for (const cell of manifest.cells) if (!seenCells.has(cell.id)) problem("coverage", cell.id, "Missing required cell")
  for (const key of inspectionKeys) if (!usedInspections.has(key)) problem("visual", null, `Inspection has no accepted media: ${key}`)
  const externalGates = []
  const externalInput = inspectionInput?.value.externalGates ?? []
  for (const entry of externalInput) if (!manifest.externalGates.some((gate) => gate.id === entry.id)) problem("external", null, `Unknown external gate: ${entry.id}`)
  for (const gate of manifest.externalGates) {
    const entries = externalInput.filter((entry) => entry.id === gate.id)
    let status = "pending"
    let records = []
    if (entries.length > 1) problem("external", null, `Duplicate external gate: ${gate.id}`)
    const entry = entries[0]
    if (entry?.verdict === "pass") {
      try {
        requireThat(entries.length === 1 && entry.sourceCommit === manifest.source.commit && nonempty(entry.owner) && entry.owner !== "TBD" && nonempty(entry.notes) && Number.isFinite(Date.parse(entry.checkedAt)) && Array.isArray(entry.evidence) && entry.evidence.length > 0, `Incomplete external acceptance: ${gate.id}`)
        records = await Promise.all(entry.evidence.map(async (record) => {
          const actual = await externalFileRecord(record.path)
          requireThat(actual.sha256 === record.sha256, `External evidence hash differs: ${gate.id}`)
          return actual
        }))
        status = "pass"
      } catch (error) { problem("external", null, String(error)) }
    } else if (entry?.verdict === "fail") status = "fail"
    externalGates.push({ ...gate, status, suppliedAcceptance: entry ?? null, evidence: records })
  }
  const assertionCoverage = projectAssertionCoverage(manifest, runs)
  const localEvidenceComplete = errors.length === 0 && runs.length === manifest.cells.length
  return {
    schemaVersion: 1, generatedAt: new Date().toISOString(), scope: manifest.scope,
    source: manifest.source, specification: manifest.specification,
    manifest: { path: catalog.path, sha256: catalog.sha256, data: manifest },
    inspectionInput: inspectionInput && { path: inspectionInput.path, sha256: inspectionInput.sha256 },
    localEvidenceComplete,
    finalAcceptance: manifest.scope === "final-integrated" && localEvidenceComplete && externalGates.every((gate) => gate.status === "pass"),
    counts: { expectedCells: manifest.cells.length, acceptedRuntimeCells: runs.length, screenshots: runs.reduce((sum, run) => sum + run.report.data.screenshots.length, 0), recordings: runs.reduce((sum, run) => sum + run.report.data.videos.length, 0) },
    errors, runs, externalGates, inspectionTemplate, assertionCoverage,
    limitsOnlyAssertions: assertionCoverage.filter((entry) => entry.status === "limits-only"),
    historicalEvidence: manifest.historicalEvidence ?? [],
    limitations: ["Capture evidence covers fixture rendering and navigation. It does not establish live transaction completion or physical device behavior.", "Geometry checks establish document width and recorded sheet bounds. Layout, content, focus, and interaction acceptance require separate inspection or focused tests.", "Visual passes are explicit reviewer records bound to these exact report and media bytes; the tool cannot independently establish that a reviewer viewed them."]
  }
}

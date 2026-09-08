import { hash, jsonBytes, isHash, nonempty, relativeFile, requireThat } from "./io.mjs"

/** Reconciliation records planned coverage, never a visual or behavioral pass. */
export function validateReconciliation(manifest) {
  const record = manifest.reconciliation
  if (record?.generated === true) {
    requireThat(manifest.reconciliationPath === undefined, "Generated reconciliation cannot name a legacy source path")
    requireThat(isHash(record.sha256) && record.sha256 === hash(jsonBytes(record.data)), "Generated reconciliation bytes differ")
    requireThat(Array.isArray(record.generatedFrom) && record.generatedFrom.length > 0, "Generated reconciliation requires its input identities")
    const sources = new Set()
    for (const input of record.generatedFrom) {
      relativeFile(input.path)
      requireThat(!sources.has(input.path) && isHash(input.sha256), "Duplicate or invalid generated reconciliation input")
      sources.add(input.path)
      requireThat(manifest.inputs.some((entry) => entry.path === input.path && entry.sha256 === input.sha256), `Generated reconciliation input differs: ${input.path}`)
    }
  } else {
    if (manifest.reconciliationPath === undefined) {
      requireThat(record === undefined, "Reconciliation requires its declared source path")
      return
    }
    relativeFile(manifest.reconciliationPath)
    requireThat(record?.path === manifest.reconciliationPath && isHash(record.sha256), "Reconciliation input identity is missing")
    requireThat(manifest.inputs.some((input) => input.path === record.path && input.sha256 === record.sha256), "Reconciliation differs from frozen inputs")
  }
  const data = record.data
  requireThat(data?.schemaVersion === 1 && Array.isArray(data.assertions) && Array.isArray(data.phase0Regressions) && Array.isArray(data.testFiles), "Invalid assertion reconciliation")
  requireThat(data.counts?.originalAssertions === data.assertions.length && data.counts?.phase0Regressions === data.phase0Regressions.length, "Reconciliation assertion count differs")
  const testPaths = new Set()
  for (const test of data.testFiles) {
    relativeFile(test.path)
    requireThat(isHash(test.sha256) && !testPaths.has(test.path), `Invalid or duplicate focused test input: ${test.path}`)
    requireThat(manifest.inputs.some((input) => input.path === test.path && input.sha256 === test.sha256), `Focused test differs from frozen inputs: ${test.path}`)
    testPaths.add(test.path)
  }
  const ids = new Set()
  for (const assertion of [...data.assertions, ...data.phase0Regressions]) {
    requireThat(nonempty(assertion.id) && !ids.has(assertion.id), `Duplicate reconciliation assertion: ${assertion.id}`)
    ids.add(assertion.id)
    requireThat(nonempty(assertion.description) && nonempty(assertion.limits) && assertion.status === "planned_not_verified", `Reconciliation cannot declare acceptance: ${assertion.id}`)
    requireThat(Array.isArray(assertion.captureStates), `Declare capture states: ${assertion.id}`)
    const states = new Set()
    for (const reference of assertion.captureStates) {
      const plan = manifest.plans.find((entry) => entry.id === reference.planId)
      requireThat(plan && Array.isArray(reference.files) && reference.files.length > 0, `Unknown capture plan: ${assertion.id}`)
      for (const file of reference.files) {
        const key = `${reference.planId}/${file}`
        requireThat(plan.screenshots.some((shot) => shot.file === file) && !states.has(key), `Missing or duplicate capture state: ${assertion.id}/${key}`)
        states.add(key)
      }
      const required = manifest.cells.filter((cell) => cell.planId === reference.planId)
      const mapped = manifest.assertions.find((entry) => entry.id === assertion.id)
      requireThat(mapped && required.every((cell) => mapped.cellIds.includes(cell.id)), `Missing assertion cells: ${assertion.id}`)
    }
    for (const test of assertion.focusedTests ?? []) requireThat(testPaths.has(test.path), `Unpinned focused test: ${test.path}`)
    for (const gate of assertion.externalGateIds ?? []) requireThat(manifest.externalGates.some((entry) => entry.id === gate), `Unknown assertion external gate: ${gate}`)
  }
  requireThat(data.counts.withCaptureStates === data.assertions.filter((entry) => entry.captureStates.length > 0).length && data.counts.withFocusedTests === data.assertions.filter((entry) => (entry.focusedTests ?? []).length > 0).length, "Reconciliation coverage counts differ")
}

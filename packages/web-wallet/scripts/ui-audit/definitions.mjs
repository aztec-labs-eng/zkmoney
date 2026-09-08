import { relativeFile, requireThat, nonempty } from "./io.mjs"

export function expectedShots(plan) {
  const shots = (plan.steps ?? []).filter((step) => step.action === "screenshot").map((step) => ({ file: step.file, state: step.state ?? step.file, fullPage: step.fullPage ?? plan.fullPage ?? false }))
  if (plan.finalScreenshot !== false) {
    const bootstrap = plan.bootstrap ?? (plan.scenario === "onboarding" ? "/claim?demo=onboarding&mock=create&handle=demo" : `/?demo=${plan.scenario ?? "activity"}`)
    shots.push({ file: "final.png", state: plan.state ?? plan.path ?? bootstrap, fullPage: plan.fullPage ?? false })
  }
  const names = new Set()
  for (const shot of shots) {
    relativeFile(shot.file)
    requireThat(!names.has(shot.file), `Duplicate screenshot filename: ${shot.file}`)
    requireThat(nonempty(shot.state) && typeof shot.fullPage === "boolean", `Invalid screenshot: ${shot.file}`)
    names.add(shot.file)
  }
  requireThat(shots.length > 0, "A capture plan must name at least one screenshot")
  return shots
}

export function expandCells(spec) {
  const cells = [...(spec.cells ?? [])]
  for (const matrix of spec.matrices ?? []) {
    requireThat(Array.isArray(matrix.planIds) && Array.isArray(matrix.environments), "Matrix requires plan IDs and environments")
    for (const planId of matrix.planIds) {
      for (const environment of matrix.environments) {
        requireThat(nonempty(environment.id), "Matrix environment requires an ID")
        const { id, ...settings } = environment
        cells.push({ id: `${planId}/${id}`, planId, ...settings })
      }
    }
  }
  return cells
}


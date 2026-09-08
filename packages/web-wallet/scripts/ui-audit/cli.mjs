#!/usr/bin/env node
import path from "node:path"
import { compileProfile, profileSummary } from "./profiles.mjs"
import { readJson } from "./io.mjs"
import { parseArgs } from "node:util"
import { freezeManifest } from "./catalog.mjs"
import { aggregate } from "./aggregate.mjs"
import { writeAggregateJson } from "./aggregate-output.mjs"
import { runCell } from "./run.mjs"
import { compareRuntime } from "./preflight.mjs"
import { requireThat, writeNewJson } from "./io.mjs"

const HELP = `Local wallet audit inputs (no publishing).

  node scripts/ui-audit/cli.mjs catalog --profile smoke|full|design-corrections --worktree ROOT --output /tmp/.../catalog.json
  node scripts/ui-audit/cli.mjs preflight --profile NAME --worktree ROOT --compare-worktree ROOT2 --output /tmp/.../runtime-comparison.json
  node scripts/ui-audit/cli.mjs freeze --profile NAME --worktree ROOT --output /tmp/.../manifest.json [--approval /tmp/.../source-approval.json]
  node scripts/ui-audit/cli.mjs run --manifest FILE --cell ID --worktree ROOT --port 5786 --output /tmp/.../CELL [--browser-cache DIR]
  node scripts/ui-audit/cli.mjs aggregate --manifest FILE --run-root /tmp/.../CELL [--run-root /tmp/.../CELL2] --output /tmp/.../report-inputs.json [--template /tmp/.../inspections.json] [--inspections FILE]

Use --spec FILE instead of --profile NAME only for existing standalone specifications.
Catalog expands current flow metadata without running a capture or approving a source.
Preflight, freeze and run require clean worktrees. Run records source and generated inputs before
and after the existing ui:capture command. Aggregate accepts explicit roots from any
worktree at the same frozen source. Outputs must be new files outside a repo under /tmp.
Aggregate exits 1 for incomplete/invalid capture or visual evidence. External gates stay
separate; localEvidenceComplete never implies finalAcceptance. See ui-audit/README.md.
`

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    ...Object.fromEntries(["spec", "profile", "worktree", "compare-worktree", "output", "manifest", "cell", "port", "browser-cache", "template", "inspections", "approval"].map((name) => [name, { type: "string" }])),
    "run-root": { type: "string", multiple: true }, help: { type: "boolean" },
  } })
  if (values.help) { process.stdout.write(HELP); return }
  const [command] = positionals
  requireThat(positionals.length === 1 && ["catalog", "preflight", "freeze", "run", "aggregate"].includes(command), HELP)
  const need = (...keys) => keys.forEach((key) => requireThat(values[key], `Missing --${key}`))
  need("output")
  if (command === "catalog") {
    need("profile", "worktree")
    requireThat(!values.spec, "Catalog preview accepts --profile, not --spec")
    const specification = await compileProfile(values.worktree, values.profile)
    const definitions = new Map(await Promise.all(specification.value.plans.map(async (plan) => [plan.path, (await readJson(path.join(values.worktree, plan.path))).value])))
    const counts = profileSummary(specification, definitions)
    await writeNewJson(values.output, { schemaVersion: 1, kind: "audit-catalog-preview", counts, specification: specification.value, requirements: specification.reconciliation.data, limitation: "Planned coverage only; not a frozen manifest or execution result." })
    process.stdout.write(`${counts.profile}: ${counts.cells} cells, ${counts.screenshots} screenshots, ${counts.recordings} recordings (planned only)\n${values.output}\n`)
  } else if (command === "preflight") {
    need("worktree", "compare-worktree")
    const result = await compareRuntime({ specFile: values.spec, profile: values.profile, worktree: values.worktree, compareWorktree: values["compare-worktree"] })
    await writeNewJson(values.output, result)
    process.stdout.write(`Runtime inputs match: ${result.ok}; differing files: ${result.differences.length}\n${values.output}\n`)
    if (!result.ok) process.exitCode = 1
  } else if (command === "freeze") {
    need("worktree")
    const manifest = await freezeManifest(values.spec, values.worktree, values.approval, { profile: values.profile })
    await writeNewJson(values.output, manifest)
    process.stdout.write(`${manifest.scope}: ${manifest.cells.length} required cells at ${manifest.source.commit}\n${values.output}\n`)
  } else if (command === "run") {
    need("manifest", "cell", "worktree", "port")
    const receipt = await runCell({ manifestFile: values.manifest, cellId: values.cell, worktree: values.worktree, output: values.output, port: Number(values.port), browserCache: values["browser-cache"] })
    const ok = receipt.exitCode === 0 && !receipt.error
    process.stdout.write(`${receipt.cellId}: ${ok ? "runtime capture recorded; inspection pending" : "capture failed"}\n${values.output}/audit-run.json\n`)
    if (!ok) process.exitCode = 1
  } else {
    need("manifest")
    const result = await aggregate({ manifestFile: values.manifest, runRoots: values["run-root"] ?? [], inspectionsFile: values.inspections })
    await writeAggregateJson(values.output, result)
    if (values.template) await writeNewJson(values.template, result.inspectionTemplate)
    process.stdout.write(`Runtime cells: ${result.counts.acceptedRuntimeCells}/${result.counts.expectedCells}; local evidence complete: ${result.localEvidenceComplete}; final acceptance: ${result.finalAcceptance}\n${values.output}\n`)
    if (!result.localEvidenceComplete) process.exitCode = 1
  }
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1 })

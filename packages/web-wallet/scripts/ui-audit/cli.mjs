#!/usr/bin/env node
import { parseArgs } from "node:util"
import { freezeManifest } from "./catalog.mjs"
import { aggregate } from "./aggregate.mjs"
import { runCell } from "./run.mjs"
import { requireThat, writeNewJson } from "./io.mjs"

const HELP = `Local wallet audit inputs (no publishing).

  node scripts/ui-audit/cli.mjs freeze --spec FILE --worktree ROOT --output /tmp/.../manifest.json
  node scripts/ui-audit/cli.mjs run --manifest FILE --cell ID --worktree ROOT --port 5786 --output /tmp/.../CELL [--browser-cache DIR]
  node scripts/ui-audit/cli.mjs aggregate --manifest FILE --run-root /tmp/.../CELL [--run-root /tmp/.../CELL2] --output /tmp/.../report-inputs.json [--template /tmp/.../inspections.json] [--inspections FILE]

Freeze and run require a clean worktree. Run records source and generated inputs before
and after the existing ui:capture command. Aggregate accepts explicit roots from any
worktree at the same frozen source. Outputs must be new files outside a repo under /tmp.
Aggregate exits 1 for incomplete/invalid capture or visual evidence. External gates stay
separate; localEvidenceComplete never implies finalAcceptance. See ui-audit/README.md.
`

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    ...Object.fromEntries(["spec", "worktree", "output", "manifest", "cell", "port", "browser-cache", "template", "inspections"].map((name) => [name, { type: "string" }])),
    "run-root": { type: "string", multiple: true }, help: { type: "boolean" },
  } })
  if (values.help) { process.stdout.write(HELP); return }
  const [command] = positionals
  requireThat(positionals.length === 1 && ["freeze", "run", "aggregate"].includes(command), HELP)
  const need = (...keys) => keys.forEach((key) => requireThat(values[key], `Missing --${key}`))
  need("output")
  if (command === "freeze") {
    need("spec", "worktree")
    const manifest = await freezeManifest(values.spec, values.worktree)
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
    await writeNewJson(values.output, result)
    if (values.template) await writeNewJson(values.template, result.inspectionTemplate)
    process.stdout.write(`Runtime cells: ${result.counts.acceptedRuntimeCells}/${result.counts.expectedCells}; local evidence complete: ${result.localEvidenceComplete}; final acceptance: ${result.finalAcceptance}\n${values.output}\n`)
    if (!result.localEvidenceComplete) process.exitCode = 1
  }
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1 })

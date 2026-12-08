import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { resolvePlaygroundBridgeTarget, resolveTarget } from "./resolve_target.ts"

function writeAtomic(output: string, content: string | Buffer) {
  mkdirSync(dirname(output), { recursive: true })
  // Concurrent deploy tracks resolve the same target; a reader must never see a half-written file.
  writeFileSync(`${output}.${process.pid}`, content)
  renameSync(`${output}.${process.pid}`, output)
}

const root = resolve(import.meta.dirname, "../../../../..")
const {
  values,
  positionals: [selection, output],
} = parseArgs({
  allowPositionals: true,
  options: {
    "bridge-manifest-url": { type: "string" },
    "deployment-id": { type: "string" },
    "primary-portal": { type: "string" },
    "relayer": { type: "string" },
  },
})
if (!selection) throw new Error("Usage: write_resolved_target.ts <target> [output.json]")
if (values["bridge-manifest-url"] !== undefined) {
  if (!output || basename(output) !== `${selection.replace(/^playground\//, "plyg-")}.json`)
    throw new Error("Bridge input requires an explicit run-scoped plyg-<name>.json output")
  const file = resolve(output)
  const legacyDirectory = join(root, ".deploy-state/targets")
  if (
    dirname(file) === legacyDirectory ||
    dirname(file) === resolve(process.env.DEPLOY_TARGETS_DIR || legacyDirectory)
  )
    throw new Error("Bridge input output must be outside the legacy targets directory")
  const { target, bytes } = await resolvePlaygroundBridgeTarget(root, selection, {
    bridgeManifestUrl: values["bridge-manifest-url"],
    deploymentId: values["deployment-id"],
    primaryPortal: values["primary-portal"],
    relayer: values.relayer,
  })
  writeAtomic(join(dirname(file), target.source.snapshot.file), bytes)
  writeAtomic(file, JSON.stringify(target, null, 2) + "\n")
} else {
  if (Object.keys(values).length > 0)
    throw new Error("Bridge selectors require --bridge-manifest-url")
  const json = JSON.stringify(resolveTarget(root, selection), null, 2) + "\n"
  if (output) writeAtomic(output, json)
  else process.stdout.write(json)
}

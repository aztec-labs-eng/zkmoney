#!/usr/bin/env node
// Adds a retired contract version to src/artifacts/vendored/versions.json.
//
//   node scripts/vendor-artifact.mjs --sha <commit> --package noir-projects/oxide_token_contract \
//     --artifact oxide_token_contract-OxideToken.json --family oxideToken --interface oxide-token-v1 \
//     [--submodule vendor/oxide] [--aztec-version 5.2.0] [--flags "--inliner-aggressiveness 0"] [--note "staging v6"]
//
// Compiles the package at that commit exactly as the build does, records the class id it
// produced (never typed by hand), and regenerates the wrapper modules and index table.
import { writeFileSync } from "node:fs"
import { parseArgs } from "node:util"
import {
  compileEntry,
  generateModules,
  readVersions,
  VERSIONS_PATH,
} from "../../../scripts/build_vendored_artifacts.mjs"

const { values } = parseArgs({
  options: {
    "sha": { type: "string" },
    "package": { type: "string" },
    "artifact": { type: "string" },
    "family": { type: "string" },
    "interface": { type: "string" },
    "submodule": { type: "string", default: "vendor/oxide" },
    "aztec-version": { type: "string", default: "5.2.0" },
    "flags": { type: "string", default: "--inliner-aggressiveness 0" },
    "note": { type: "string" },
  },
})
for (const k of ["sha", "package", "artifact", "family", "interface"]) {
  if (!values[k]) {
    console.error(`--${k} is required`)
    process.exit(2)
  }
}

const entry = {
  classId: "",
  family: values.family,
  interfaceId: values.interface,
  source: {
    submodule: values.submodule,
    sha: values.sha,
    package: values.package,
    artifact: values.artifact,
  },
  aztecVersion: values["aztec-version"],
  compileFlags: values.flags.split(/\s+/).filter(Boolean),
  ...(values.note ? { note: values.note } : {}),
}
entry.classId = await compileEntry(entry)

const versions = readVersions()
if (versions.some((e) => e.classId === entry.classId)) {
  console.error(`class ${entry.classId} is already vendored`)
  process.exit(1)
}
versions.push(entry)
writeFileSync(VERSIONS_PATH, `${JSON.stringify(versions, null, 2)}\n`)
generateModules(versions)
console.log(`vendored ${values.package} @ ${values.sha.slice(0, 8)} as class ${entry.classId}`)
console.log(
  `add "${entry.interfaceId}" to SUPPORTED_INTERFACE_IDS.${entry.family} if it is new, and an adapter entry when the call shape differs`,
)

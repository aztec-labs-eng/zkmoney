#!/usr/bin/env node
// Vendors one compiled Noir contract JSON under its computed class id.
//
//   node scripts/vendor-artifact.mjs <compiled.json> --family <ContractFamily> --interface <id> [--name <short>]
//
// Copies the JSON and writes its wrapper into src/artifacts/vendored/, then prints the table entry
// to add to src/artifacts/vendored/index.ts. The key is computed, never typed: the parity test
// recomputes it from the vendored file.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"
import { parseArgs } from "node:util"
import { fileURLToPath } from "node:url"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    family: { type: "string" },
    interface: { type: "string" },
    name: { type: "string" },
    note: { type: "string", default: "" },
  },
})
const [source] = positionals
if (!source || !values.family || !values.interface) {
  console.error(
    "usage: vendor-artifact.mjs <compiled.json> --family <family> --interface <id> [--name <short>] [--note <text>]",
  )
  process.exit(2)
}

const raw = JSON.parse(readFileSync(source, "utf8"))
const artifact = loadContractArtifact(raw)
const classId = (await getContractClassFromArtifact(artifact)).id.toString().toLowerCase()
const short = classId.slice(2, 10)
const name =
  values.name ??
  basename(source)
    .replace(/[-_]?[A-Z]\w*\.json$|\.json$/, "")
    .replace(/_contract$/, "")
const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../src/artifacts/vendored")
const stem = `${name}-${short}`
const json = resolve(dir, `${stem}.json`)
const wrapper = resolve(dir, `${stem}.ts`)
if (existsSync(json)) {
  console.error(`${json} already exists — class ${classId} is already vendored`)
  process.exit(1)
}
copyFileSync(source, json)
writeFileSync(
  wrapper,
  `${
    values.note ? `// ${values.note}\n` : ""
  }import artifact from "./${stem}.json" with { type: "json" }\nexport default artifact\n`,
)
console.log(
  `vendored ${basename(source)} as ${stem}.{json,ts}\n\nadd to src/artifacts/vendored/index.ts:\n`,
)
console.log(`  "${classId}": {
    family: "${values.family}",
    interfaceId: "${values.interface}",
    load: () => import("./${stem}.js"),
  },`)

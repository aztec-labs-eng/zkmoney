#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const vendor = join(root, "vendor/oxide")
const project = join(vendor, "yarn-project")
const tsc = join(root, "node_modules/.bin/tsc")

function run(command, args, cwd = root, env = process.env) {
  console.log(`> ${command} ${args.join(" ")}`)
  execFileSync(command, args, { cwd, env, stdio: "inherit" })
}

if (!existsSync(tsc)) throw new Error("Run pnpm install before building the relayer")
const builder = join(root, "node_modules/@aztec-labs/builder")
if (!existsSync(builder)) throw new Error("The @aztec-labs/builder dependency is missing")
const builderLink = join(project, "node_modules/@aztec-labs/builder")
mkdirSync(dirname(builderLink), { recursive: true })
if (!existsSync(builderLink)) symlinkSync(relative(dirname(builderLink), builder), builderLink)
const pin = JSON.parse(readFileSync(join(root, "EXPORT-MANIFEST.json"), "utf8")).oxidePin
run("node", ["packages/oxide-build/scripts/build-oxide-tee.mjs"], root, { ...process.env, OXIDE_VENDOR_SHA: pin })

for (const name of [
  "broadcaster_contract",
  "name_notification_test_contract",
  "oxide_token_contract",
  "passkey_test_account_contract",
]) {
  run("bash", ["bootstrap.sh", name], join(vendor, "noir-projects"))
}
run("bash", ["scripts/generate-types.sh"], join(project, "noir-contracts.js"))

for (const name of [
  "noir-contracts.js",
  "oxide-client",
  "telemetry",
  "watcher-lib",
  "oxide-relayer",
]) {
  const dir = join(project, name)
  const config = join(dir, "tsconfig.export.json")
  writeFileSync(config, `${JSON.stringify({ extends: "./tsconfig.json", exclude: ["**/*.test.ts"] }, null, 2)}\n`)
  run(tsc, ["-p", config], dir)
}
